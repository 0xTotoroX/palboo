"""Regression checks for chat ownership, ACP permissions, restart, and process reclamation."""

import json
import os
import signal
import subprocess
import sys
import tempfile
import time
import unittest
import uuid
from pathlib import Path

CLI = Path(__file__).resolve().parents[1] / "plugins/agent-delegation/scripts/delegate.py"
FAKE = r'''
import json, os, subprocess, sys, time
from pathlib import Path

def send(**data):
    print(json.dumps({"jsonrpc":"2.0", **data}), flush=True)

session = "fixture-session"
for line in sys.stdin:
    msg = json.loads(line)
    method, params = msg.get("method"), msg.get("params", {})
    if method == "initialize":
        assert params["clientCapabilities"] == {} and "CODEXHOST_RUNTIME_TOKEN" not in os.environ
        assert params["clientInfo"] == {"name":"palboo", "version":Path("plugin-version").read_text()}
        send(id=msg["id"], result={"protocolVersion":1, "agentCapabilities":{"loadSession":True}})
    elif method == "session/new":
        send(id=msg["id"], result={"sessionId":session})
        if Path("stop-reading").exists():
            Path("runtime-pids").write_text(f"{os.getppid()} {os.getpid()}")
            time.sleep(120)
    elif method == "session/load":
        assert params["sessionId"] == session
        send(method="session/update", params={"sessionId":session, "update":{
            "sessionUpdate":"agent_message_chunk", "content":{"type":"text","text":"replayed old answer"}}})
        send(id=msg["id"], result={})
    elif method == "session/prompt":
        prompt_id = msg["id"]
        text = params["prompt"][0]["text"]
        Path("runtime-pids").write_text(f"{os.getppid()} {os.getpid()}")
        if text == "slow tool":
            subprocess.run([sys.executable, "-c",
                            "import time; from pathlib import Path; Path('tool-started').touch(); "
                            "time.sleep(11); Path('tool-finished').touch()"], check=True)
        if text == "crash":
            sys.exit(3)
        if text == "hold":
            sub = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(120)"])
            with Path("runtime-pids").open("a") as f: f.write(f" {sub.pid}")
            continue
        if text == "permission":
            send(id="permission", method="session/request_permission", params={"sessionId":session,
                "toolCall":{"toolCallId":"T", "title":"Read fixture", "rawInput":{"path":"test.txt"}},
                "options":[{"kind":k,"optionId":k,"name":k} for k in ("allow_once","allow_always","reject_once")]})
            if Path("exit-at-permission").exists():
                sys.exit(0)
            continue
    elif msg.get("id") == "permission":
        text = msg["result"]["outcome"]["optionId"]
    else:
        continue
    if method == "session/prompt" or msg.get("id") == "permission":
        send(method="session/update", params={"sessionId":session, "update":{
            "sessionUpdate":"agent_message_chunk", "content":{"type":"text","text":text}}})
        send(id=prompt_id, result={"stopReason":"end_turn"})
        if text == "buffered":
            sys.exit(0)
        if text == "slow-close":
            sys.stdin.read()
            Path("closing").touch()
            time.sleep(0.7)
'''


class DelegationTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.dir = Path(self.temp.name)
        adapter = self.dir / ".config/palboo/agent-adapters/test.json"
        adapter.parent.mkdir(parents=True)
        fake = self.dir / "fake.py"
        fake.write_text(FAKE)
        plugin = CLI.parent.parent
        version = json.loads((plugin / "plugin.json").read_text())["version"]
        self.assertEqual(version, json.loads((plugin / ".codex-plugin/plugin.json").read_text())["version"])
        (self.dir / "plugin-version").write_text(version)
        adapter.write_text(json.dumps({"command": [sys.executable, str(fake)]}))
        self.env = {**os.environ, "HOME": str(self.dir), "CODEX_THREAD_ID": str(uuid.uuid4()),
                    "PALBOO_AGENT_DATA": str(self.dir / "state"), "CODEXHOST_RUNTIME_TOKEN": "fixture"}

    def call(self, *args, prompt="", error=False, env=None):
        p = subprocess.run([sys.executable, "-B", str(CLI), *args], input=prompt, text=True,
                           capture_output=True, env=env or self.env, cwd=self.dir, timeout=15)
        if error:
            self.assertNotEqual(p.returncode, 0)
            return p.stderr
        self.assertEqual(p.returncode, 0, p.stderr)
        return json.loads(p.stdout)

    def start(self, prompt, timeout=20):
        return self.call("start", "test", "--request-id", str(uuid.uuid4()),
                         "--timeout", str(timeout), prompt=prompt)["job"]

    def test_startup_disconnect_reports_only_explicit_auth_diagnostic(self):
        fake = self.dir / "fake.py"
        original = fake.read_text()
        for reason, auth_error in [(b"could not provide a token for the selected account", True),
                                   (b"CLI unavailable", False)]:
            with self.subTest(reason=reason):
                # No newline, a split phrase, and more data than an OS pipe can hold.
                fake.write_text(f"""import os, sys, time
sys.stdin.readline()
os.write(2, b'x' * 200000 + b'private-stderr ' + {reason[:10]!r})
time.sleep(.02)
os.write(2, {reason[10:]!r})
""")
                job = self.start("hello")
                rec = self.call("wait", job)
                self.assertEqual(rec["status"], "failed")
                self.assertEqual("sign-in" in rec["error"], auth_error, rec["error"])
                self.assertNotIn("private-stderr", json.dumps(rec))
                self.assertIsNone(rec["session"])
                job_dir = Path(self.env["PALBOO_AGENT_DATA"]) / self.env["CODEX_THREAD_ID"] / job
                for item in job_dir.iterdir():
                    if item.is_file():
                        self.assertNotIn(b"private-stderr", item.read_bytes())

        # A warning at startup must not turn a later transport error into an authentication failure.
        fake.write_text("import sys\nprint('authentication required', file=sys.stderr, flush=True)\n" +
                        original.replace('prompt_id = msg["id"]', 'sys.exit(1)'))
        rec = self.call("wait", self.start("hello"))
        self.assertEqual((rec["status"], rec["session"]), ("failed", "fixture-session"))
        self.assertNotIn("sign-in", rec["error"])

    def test_permission_retry_follow_and_chat_isolation(self):
        job = self.start("permission")
        perm = self.call("wait", job)["permission"]
        self.assertEqual(perm["tool"]["rawInput"]["path"], "test.txt")
        self.assertNotIn("allow_always", [o["optionId"] for o in perm["options"]])
        self.call("decide", job, str(uuid.uuid4()), "allow_once", error=True)
        self.call("decide", job, perm["token"], "allow_always", error=True)
        self.call("follow", job, "--request-id", str(uuid.uuid4()), prompt="overlap", error=True)
        other = {**self.env, "CODEX_THREAD_ID": str(uuid.uuid4())}
        self.assertEqual(self.call("list", env=other), [])
        self.call("status", job, env=other, error=True)
        self.call("decide", job, perm["token"], "reject_once")
        self.assertEqual(self.call("wait", job)["answer"], "reject_once")
        replay = self.call("start", "test", "--request-id", job, prompt="permission")
        self.assertEqual(replay["status"], "completed")
        self.call("start", "test", "--request-id", job, prompt="different", error=True)
        follow = self.call("follow", job, "--request-id", str(uuid.uuid4()), prompt="new")
        result = self.call("wait", follow["job"])
        self.assertEqual((result["answer"], result["session"]), ("new", "fixture-session"))

    def test_slow_tool_survives_origin_waiter_exit_and_delivers_to_same_chat(self):
        job = self.start("slow tool", timeout=40)
        waiter = subprocess.Popen([sys.executable, "-B", str(CLI), "wait", job, "--seconds", "30"],
                                  cwd=self.dir, env=self.env, stdout=subprocess.PIPE)
        try:
            deadline = time.monotonic() + 8
            while not (self.dir / "tool-started").exists():
                self.assertLess(time.monotonic(), deadline)
                time.sleep(.02)
            self.assertIsNone(waiter.poll())
        finally:
            waiter.terminate()
            waiter.communicate(timeout=5)
        self.assertEqual(self.call("wait", job, "--seconds", "1")["status"], "running")
        other = {**self.env, "CODEX_THREAD_ID": str(uuid.uuid4())}
        self.call("status", job, env=other, error=True)
        result = self.call("wait", job)
        self.assertTrue((self.dir / "tool-finished").is_file())
        self.assertEqual((result["status"], result["answer"]), ("completed", "slow tool"))

    def test_buffered_result_and_cancel_during_teardown(self):
        job = self.start("buffered")
        result = self.call("wait", job)
        self.assertEqual((result["status"], result["answer"]), ("completed", "buffered"))
        job = self.start("slow-close")
        deadline = time.monotonic() + 6
        while not (self.dir / "closing").exists():
            self.assertLess(time.monotonic(), deadline)
            time.sleep(.02)
        self.call("cancel", job)
        result = self.call("wait", job)
        self.assertEqual((result["status"], result["answer"]), ("cancelled", "slow-close"))

    def test_worker_crash_cannot_leave_a_live_adapter_or_replay(self):
        for prompt, expected_pids in [("permission", 2), ("hold", 3)]:
            with self.subTest(prompt=prompt):
                pidfile = self.dir / "runtime-pids"
                pidfile.unlink(missing_ok=True)
                job = self.start(prompt)
                deadline = time.monotonic() + 6
                while not pidfile.exists() or len(pidfile.read_text().split()) < expected_pids:
                    self.assertLess(time.monotonic(), deadline)
                    time.sleep(.02)
                if prompt == "permission":
                    self.assertIn("permission", self.call("wait", job))
                pids = list(map(int, pidfile.read_text().split()))
                worker = int(subprocess.check_output(["ps", "-p", str(pids[0]), "-o", "ppid="]))
                self.assertGreater(worker, 1)
                os.kill(worker, signal.SIGKILL)
                deadline = time.monotonic() + 6
                while self.call("status", job)["status"] != "interrupted":
                    self.assertLess(time.monotonic(), deadline)
                    time.sleep(.05)
                self.assert_processes_gone(pids, "worker crash")
                self.call("_worker", job, "0", "1", error=True)
                self.assertEqual(self.call("status", job)["status"], "interrupted")

    def assert_processes_gone(self, pids, reason):
        deadline = time.monotonic() + 3
        for pid in pids:
            while True:
                try:
                    os.kill(pid, 0)
                except ProcessLookupError:
                    break
                self.assertLess(time.monotonic(), deadline, f"Fixture process {pid} survived {reason}")
                time.sleep(.05)

    def test_cancel_preempts_a_pending_decision(self):
        job = self.start("permission")
        permission = self.call("wait", job)["permission"]
        self.call("cancel", job)
        self.call("decide", job, permission["token"], "allow_once", error=True)
        self.assertEqual(self.call("wait", job)["status"], "cancelled")

    def test_unread_prompt_and_disconnected_permission_do_not_hold_leases(self):
        (self.dir / "stop-reading").touch()
        job = self.start("a" * (2 * 1024 * 1024), timeout=2)
        result = self.call("wait", job)
        self.assertEqual(result["status"], "failed")
        self.assertIn("time limit", result["error"])
        (self.dir / "stop-reading").unlink()
        (self.dir / "exit-at-permission").touch()
        job = self.start("permission")
        deadline = time.monotonic() + 6
        while self.call("status", job)["status"] != "failed":
            self.assertLess(time.monotonic(), deadline)
            time.sleep(.05)

    def test_cancel_timeout_and_crash(self):
        for expected, prompt, timeout in [("cancelled", "hold", 20), ("failed", "hold", 2), ("failed", "crash", 20)]:
            pidfile = self.dir / "runtime-pids"
            pidfile.unlink(missing_ok=True)
            job = self.start(prompt, timeout)
            if expected == "cancelled":
                end = time.monotonic() + 6
                while (not pidfile.exists() or len(pidfile.read_text().split()) < 3) and time.monotonic() < end:
                    time.sleep(.05)
                self.call("cancel", job)
            self.assertEqual(self.call("wait", job)["status"], expected)
            self.assert_processes_gone(map(int, pidfile.read_text().split()), expected)
