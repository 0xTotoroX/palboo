"""Regression checks for chat ownership, ACP permissions, restart, and process reclamation."""

import importlib.util
import json
import os
import signal
import subprocess
import sys
import tempfile
import time
import types
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

CLI = Path(__file__).resolve().parents[1] / "src/agent_runtime/scripts/delegate.py"
PACKAGED_CLI = os.environ.get("PALBOO_AGENT_TEST_CLI")
COMMAND = [PACKAGED_CLI, "agent"] if PACKAGED_CLI else [sys.executable, "-B", str(CLI)]
FAKE = r'''
import json, os, subprocess, sys, time
from pathlib import Path

def send(**data):
    print(json.dumps({"jsonrpc":"2.0", **data}), flush=True)

session = "fixture-session"
model, level = "native", "high"
def choices():
    return [
        {"id":"model","currentValue":model,"options":[{"group":"test","options":[{"value":"native"},{"value":"neon"}]}]},
        {"id":"thought_level","currentValue":level,"options":[{"value":"high"},{"value":"xhigh"}]},
    ]

for line in sys.stdin:
    msg = json.loads(line)
    method, params = msg.get("method"), msg.get("params", {})
    if method == "initialize":
        assert params["clientCapabilities"] == {} and "CODEXHOST_RUNTIME_TOKEN" not in os.environ
        assert "ANTIGRAVITY_CONVERSATION_ID" not in os.environ and "ANTIGRAVITY_CSRF_TOKEN" not in os.environ
        assert params["clientInfo"] == {"name":"palboo", "version":Path("client-version").read_text()}
        send(id=msg["id"], result={"protocolVersion":1, "agentCapabilities":{"loadSession":True}})
    elif method == "session/new":
        send(id=msg["id"], result={"sessionId":session,"configOptions":choices()})
        if Path("stop-reading").exists():
            Path("runtime-pids").write_text(f"{os.getppid()} {os.getpid()}")
            time.sleep(120)
    elif method == "session/load":
        assert params["sessionId"] == session
        send(method="session/update", params={"sessionId":session, "update":{
            "sessionUpdate":"agent_message_chunk", "content":{"type":"text","text":"replayed old answer"}}})
        send(id=msg["id"], result={})
    elif method == "session/set_config_option":
        assert params["sessionId"] == session
        if params["configId"] == "model":
            model = params["value"]
        elif params["configId"] == "thought_level":
            level = params["value"]
        send(id=msg["id"], result={"configOptions":choices()})
    elif method == "session/prompt":
        prompt_id = msg["id"]
        text = params["prompt"][0]["text"]
        if text == "selected":
            text = model + "/" + level
        elif text == "env-check":
            leaked = sorted(k for k in os.environ if k.startswith(("CODEX_", "CODEXHOST_", "CODEX_HOST_", "PALBOO_", "ANTIGRAVITY_", "GROK_")))
            text = json.dumps({"leaked": leaked, "agy": os.environ.get("AGY_ACCOUNT"), "custom": os.environ.get("CUSTOM_USER_VAR")})
        elif text == "provider error":
            text = "\n⚠ FAILED_PRECONDITION (code 400): User location is not supported for the API use.\n"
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


FAKE_CODEX = r'''
import json, os, subprocess, sys, time
from pathlib import Path

def send(**data):
    print(json.dumps(data), flush=True)

thread_id = "codex-thread-fixture"
turn_counter = 0
active_model = "gpt-test"
active_effort = "medium"
initialized = False
pending_turn = None
pending_prompt = None

for line in sys.stdin:
    msg = json.loads(line)
    method, params = msg.get("method"), msg.get("params") or {}
    if method == "initialize":
        leaked = [k for k in os.environ if k.startswith(("CODEX_", "CODEXHOST_", "CODEX_HOST_", "PALBOO_", "ANTIGRAVITY_", "GROK_"))]
        assert not leaked, f"leaked env: {leaked}"
        assert params["clientInfo"]["name"] == "palboo"
        send(id=msg["id"], result={"userAgent": "palboo/fixture", "codexHome": str(Path.home() / ".codex"),
                                   "platformFamily": "unix", "platformOs": "macos"})
    elif method == "initialized":
        initialized = True
    elif method == "model/list":
        assert initialized
        send(id=msg["id"], result={"data": [
            {"id": "gpt-test", "model": "gpt-test", "isDefault": True, "defaultReasoningEffort": "medium",
             "supportedReasoningEfforts": [{"reasoningEffort": e, "description": e} for e in ("low", "medium", "xhigh")]},
            {"id": "gpt-alt", "model": "gpt-alt", "isDefault": False, "defaultReasoningEffort": "high",
             "supportedReasoningEfforts": [{"reasoningEffort": "high", "description": "high"}]},
        ], "nextCursor": None})
    elif method == "thread/start":
        assert initialized
        if params.get("model"):
            active_model = params["model"]
        send(id=msg["id"], result={"thread": {"id": thread_id}, "model": active_model,
                                   "modelProvider": "openai", "cwd": params["cwd"],
                                   "approvalPolicy": "on-request", "approvalsReviewer": "user",
                                   "sandbox": {"type": "workspaceWrite"}, "reasoningEffort": active_effort})
    elif method == "thread/resume":
        assert initialized and params["threadId"] == thread_id
        if params.get("model"):
            active_model = params["model"]
        send(id=msg["id"], result={"thread": {"id": thread_id}, "model": active_model,
                                   "modelProvider": "openai", "cwd": params["cwd"],
                                   "approvalPolicy": "on-request", "approvalsReviewer": "user",
                                   "sandbox": {"type": "workspaceWrite"}, "reasoningEffort": active_effort})
    elif method == "turn/start":
        assert initialized and params["threadId"] == thread_id
        turn_counter += 1
        tid = f"turn-{turn_counter}"
        if params.get("model"):
            active_model = params["model"]
        if params.get("effort"):
            active_effort = params["effort"]
        text = params["input"][0]["text"]
        send(id=msg["id"], result={"turn": {"id": tid, "status": "inProgress", "items": []}})
        send(method="turn/started", params={"threadId": thread_id, "turn": {"id": tid, "status": "inProgress", "items": []}})
        if text == "selected":
            reply = f"{active_model}/{active_effort}"
            send(method="item/agentMessage/delta", params={"threadId": thread_id, "turnId": tid, "itemId": "m1", "delta": reply[:4]})
            send(method="item/agentMessage/delta", params={"threadId": thread_id, "turnId": tid, "itemId": "m1", "delta": reply[4:]})
            send(method="turn/completed", params={"threadId": thread_id, "turn": {"id": tid, "status": "completed", "items": []}})
        elif text == "item-only":
            send(method="item/completed", params={"threadId": thread_id, "turnId": tid, "completedAtMs": 1,
                                                  "item": {"id": "m2", "type": "agentMessage", "text": "completed-fallback"}})
            send(method="turn/completed", params={"threadId": thread_id, "turn": {"id": tid, "status": "completed", "items": []}})
        elif text == "approve-cmd":
            pending_turn, pending_prompt = tid, text
            send(id="req-cmd", method="item/commandExecution/requestApproval", params={
                "threadId": thread_id, "turnId": tid, "itemId": "cmd-1", "startedAtMs": 1,
                "command": "echo hi", "cwd": params["cwd"], "reason": "check fixture"})
        elif text == "approve-perms":
            pending_turn, pending_prompt = tid, text
            send(id="req-perms", method="item/permissions/requestApproval", params={
                "threadId": thread_id, "turnId": tid, "itemId": "perm-1", "startedAtMs": 1,
                "cwd": params["cwd"], "permissions": {"network": {"enabled": True}}, "reason": "need net"})
        elif text == "hold":
            sub = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(120)"])
            Path("codex-pids").write_text(f"{os.getppid()} {os.getpid()} {sub.pid}")
            pending_turn = tid
        else:
            send(method="item/agentMessage/delta", params={"threadId": thread_id, "turnId": tid, "itemId": "m1", "delta": text})
            send(method="turn/completed", params={"threadId": thread_id, "turn": {"id": tid, "status": "completed", "items": []}})
    elif method == "turn/interrupt":
        send(id=msg["id"], result={})
        if pending_turn:
            send(method="turn/completed", params={"threadId": thread_id, "turn": {"id": pending_turn, "status": "interrupted", "items": []}})
            pending_turn = None
    elif msg.get("id") == "req-cmd":
        dec = msg["result"]["decision"]
        send(method="item/agentMessage/delta", params={"threadId": thread_id, "turnId": pending_turn, "itemId": "m1", "delta": f"cmd:{dec}"})
        send(method="turn/completed", params={"threadId": thread_id, "turn": {"id": pending_turn, "status": "completed", "items": []}})
        pending_turn = None
    elif msg.get("id") == "req-perms":
        perms = msg["result"]["permissions"]
        send(method="item/agentMessage/delta", params={"threadId": thread_id, "turnId": pending_turn, "itemId": "m1", "delta": f"perms:{bool(perms)}"})
        send(method="turn/completed", params={"threadId": thread_id, "turn": {"id": pending_turn, "status": "completed", "items": []}})
        pending_turn = None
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
        adapter.write_text(json.dumps({"command": [sys.executable, str(fake)]}))
        self.env = {**os.environ, "HOME": str(self.dir), "CODEX_THREAD_ID": str(uuid.uuid4()),
                    "PALBOO_AGENT_DATA": str(self.dir / "state"), "CODEXHOST_RUNTIME_TOKEN": "fixture",
                    "ANTIGRAVITY_CSRF_TOKEN": "fixture-secret", "PALBOO_AGENT_CLIENT_VERSION": "1.2.3"}
        version = (subprocess.check_output([PACKAGED_CLI, "--version"], text=True).strip().split()[-1]
                   if PACKAGED_CLI else self.env["PALBOO_AGENT_CLIENT_VERSION"])
        (self.dir / "client-version").write_text(version)

    def call(self, *args, prompt="", error=False, env=None):
        p = subprocess.run([*COMMAND, *args], input=prompt, text=True,
                           capture_output=True, env=env or self.env, cwd=self.dir, timeout=15)
        if error:
            self.assertNotEqual(p.returncode, 0)
            return p.stderr
        self.assertEqual(p.returncode, 0, p.stderr)
        return json.loads(p.stdout)

    def antigravity_env(self, conversation_id=None, **extra):
        env = {k: v for k, v in self.env.items() if k not in ("CODEX_THREAD_ID", "CODEX_PERMISSION_PROFILE")}
        env["ANTIGRAVITY_CONVERSATION_ID"] = conversation_id or str(uuid.uuid4())
        env.update(extra)
        return env

    def start(self, prompt, timeout=20, env=None):
        return self.call("start", "test", "--request-id", str(uuid.uuid4()),
                         "--timeout", str(timeout), prompt=prompt, env=env)["job"]

    def test_session_options_are_verified_and_inherited_on_follow(self):
        ident = str(uuid.uuid4())
        first = self.call("start", "test", "--request-id", ident, "--model", "neon", "--effort", "xhigh", prompt="selected")
        result = self.call("wait", first["job"])
        self.assertEqual(result["answer"], "neon/xhigh")
        self.assertEqual(result["sessionOptions"], {"model": "neon", "thought_level": "xhigh"})
        second = self.call("follow", first["job"], "--request-id", str(uuid.uuid4()), prompt="selected")
        result = self.call("wait", second["job"])
        self.assertEqual(result["answer"], "neon/xhigh")
        self.assertEqual(result["session"], first.get("session") or "fixture-session")
        self.assertIn("different task", self.call("start", "test", "--request-id", ident,
                                                  "--effort", "high", prompt="selected", error=True))
        refused = self.call("start", "test", "--request-id", str(uuid.uuid4()), "--model", "missing", prompt="selected")
        result = self.call("wait", refused["job"])
        self.assertEqual(result["status"], "failed")
        self.assertIn("Available: native, neon", result["error"])
        self.assertNotIn("answer", result)

    def test_targets_use_same_adapter_resolution_without_starting_jobs_or_vendors(self):
        bin_dir = self.dir / ".local/bin"
        bin_dir.mkdir(parents=True)
        marker = self.dir / "vendor-started"
        for tool in ("grok", "agy", "codex", "custom"):
            binary = bin_dir / tool
            binary.write_text(f"#!/bin/sh\ntouch '{marker}'\n")
            binary.chmod(0o700)
        custom = self.dir / ".config/palboo/agent-adapters"
        (custom / "mine.json").write_text('{"command":["custom","stdio"]}')
        (custom / "bad.json").write_text('{"command":["./relative"]}')
        (custom / "bad-name!.json").write_text('{"command":["custom"]}')
        (custom / "invalid.json").write_text('{')
        (custom / "wrong.json").write_text('[]')
        env = {**self.env, "PATH": "/usr/bin:/bin"}
        env.pop("CODEX_THREAD_ID", None)
        env.pop("ANTIGRAVITY_CONVERSATION_ID", None)
        env.pop("GROK_SESSION_ID", None)
        def rows():
            return {r["id"]: r for r in self.call("targets", env=env)}
        self.assertEqual(rows(), {key: {"id": key, "name": name, "available": True}
                                  for key, name in (("antigravity", "Antigravity"), ("codex", "Codex"),
                                                    ("grok", "Grok"), ("mine", "mine"), ("test", "test"))})
        (custom / "grok.json").write_text('{"command":["/missing/override"]}')
        self.assertFalse(rows()["grok"]["available"])
        (custom / "grok.json").write_text('{"command":[]}')
        self.assertNotIn("grok", rows())
        (custom / "grok.json").unlink()
        self.assertTrue(rows()["grok"]["available"])
        (bin_dir / "custom").chmod(0o600)
        self.assertFalse(rows()["mine"]["available"])
        self.assertFalse(marker.exists())
        self.assertFalse(Path(env["PALBOO_AGENT_DATA"]).exists())

    def test_bundled_grok_and_custom_replacement_launch_the_registered_argv(self):
        for program, arguments in (("grok", ["agent", "--no-leader", "stdio"]), ("my-grok", ["custom"])):
            binary = self.dir / program
            binary.write_text(f"#!{sys.executable}\nimport sys\nassert sys.argv[1:] == {arguments!r}\n" + FAKE)
            binary.chmod(0o700)
            if program != "grok":
                (self.dir / ".config/palboo/agent-adapters/grok.json").write_text(
                    json.dumps({"command": [str(binary), *arguments]}))
            env = {**self.env, "PATH": str(self.dir) + os.pathsep + os.environ["PATH"]}
            job = self.call("start", "grok", "--request-id", str(uuid.uuid4()), prompt="selected", env=env)
            result = self.call("wait", job["job"])
            self.assertEqual((result["status"], result["answer"]), ("completed", "native/high"))

    def test_antigravity_provider_error_is_failed_with_original_output(self):
        agy = self.dir / "agy"
        agy.write_text(f"#!{sys.executable}\n" + FAKE)
        agy.chmod(0o700)
        env = {**self.env, "PATH": str(self.dir) + os.pathsep + os.environ["PATH"]}
        job = self.call("start", "antigravity", "--request-id", str(uuid.uuid4()), prompt="provider error", env=env)
        result = self.call("wait", job["job"])
        self.assertEqual(result["status"], "failed")
        self.assertIn("FAILED_PRECONDITION (HTTP 400)", result["error"])
        self.assertIn("User location is not supported", result["answer"])

    def test_system_proxy_defaults_preserve_explicit_proxy_and_local_bypass(self):
        spec = importlib.util.spec_from_file_location("delegation_acp", CLI.with_name("acp.py"))
        acp = importlib.util.module_from_spec(spec)
        with patch.object(sys, "path", [str(CLI.parent), *sys.path]):
            spec.loader.exec_module(acp)
        preferences = types.SimpleNamespace(_get_proxy_settings=lambda: {"exceptions": ["*.local"]})
        with patch.object(acp.sys, "platform", "darwin"), patch.dict(sys.modules, {"_scproxy": preferences}), \
             patch.object(acp.urllib.request, "getproxies_macosx_sysconf",
                          return_value={"https": "http://127.0.0.1:1234"}, create=True):
            explicit = {"https_proxy": "http://proxy.example:4321"}
            acp.use_system_proxy(explicit)
            self.assertEqual(explicit, {"https_proxy": "http://proxy.example:4321"})
            env = {}
            acp.use_system_proxy(env)
            self.assertEqual(env["HTTPS_PROXY"], "http://127.0.0.1:1234")
            self.assertEqual(env["NO_PROXY"], "localhost,127.0.0.0/8,::1,*.local")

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

    def test_chat_review_uses_current_origin_profile_and_one_pending_request(self):
        job = self.start("permission")
        full = {**self.env, "CODEX_PERMISSION_PROFILE": ":danger-full-access"}
        request = self.call("wait", job, env=full)["permission"]
        self.assertEqual(request["reviewBy"], "origin-chat")
        decision = ("decide", job, request["token"], "allow_once", "--from-chat")
        for profile in (None, ":workspace-write", ":read-only", "unknown"):
            with self.subTest(profile=profile):
                limited = full.copy()
                if profile is None:
                    limited.pop("CODEX_PERMISSION_PROFILE")
                else:
                    limited["CODEX_PERMISSION_PROFILE"] = profile
                pending = self.call("status", job, env=limited)["permission"]
                self.assertEqual((pending["reviewBy"], pending["token"]), ("user", request["token"]))
                self.assertIn("cannot approve", self.call(*decision, env=limited, error=True))
        self.call(*decision, env={**full, "CODEX_THREAD_ID": str(uuid.uuid4())}, error=True)
        self.call("decide", job, request["token"], "allow_always", "--from-chat", env=full, error=True)
        self.call(*decision, env=full)
        self.assertEqual(self.call("wait", job)["answer"], "allow_once")
        self.call(*decision, env=full, error=True)

    def test_slow_tool_survives_origin_waiter_exit_and_delivers_to_same_chat(self):
        job = self.start("slow tool", timeout=40)
        waiter = subprocess.Popen([*COMMAND, "wait", job, "--seconds", "30"],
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

    def test_antigravity_origin_chat_lifecycle_and_codex_isolation(self):
        shared_id = str(uuid.uuid4())
        agy = self.antigravity_env(shared_id)
        codex = {**self.env, "CODEX_THREAD_ID": shared_id}
        codex.pop("ANTIGRAVITY_CONVERSATION_ID", None)
        other_agy = self.antigravity_env(str(uuid.uuid4()))

        first = self.call("start", "test", "--request-id", str(uuid.uuid4()), prompt="hello agy", env=agy)
        result = self.call("wait", first["job"], env=agy)
        self.assertEqual((result["status"], result["answer"]), ("completed", "hello agy"))

        # Antigravity records live under <data>/antigravity/<UUID>, isolated from legacy Codex <data>/<UUID>.
        data_root = Path(self.env["PALBOO_AGENT_DATA"])
        self.assertTrue((data_root / "antigravity" / shared_id / first["job"] / "state.json").is_file())
        self.assertFalse((data_root / shared_id).exists())

        self.assertEqual([row["job"] for row in self.call("list", env=agy)], [first["job"]])
        self.assertEqual(self.call("list", env=other_agy), [])
        self.assertEqual(self.call("list", env=codex), [])
        self.call("status", first["job"], env=codex, error=True)
        self.call("status", first["job"], env=other_agy, error=True)

        follow = self.call("follow", first["job"], "--request-id", str(uuid.uuid4()), prompt="follow agy", env=agy)
        followed = self.call("wait", follow["job"], env=agy)
        self.assertEqual((followed["status"], followed["answer"], followed["session"]),
                         ("completed", "follow agy", "fixture-session"))
        self.assertEqual(len(self.call("list", env=agy)), 2)

        # Cancel works cleanly under Antigravity origin identity.
        held = self.start("hold", env=agy)
        self.call("cancel", held, env=agy)
        self.assertEqual(self.call("wait", held, env=agy)["status"], "cancelled")

        # Legacy Codex thread directory stays at <data>/<CODEX_THREAD_ID> and takes precedence when both are set.
        both = {**codex, "ANTIGRAVITY_CONVERSATION_ID": shared_id}
        codex_job = self.call("start", "test", "--request-id", str(uuid.uuid4()), prompt="hello codex", env=both)
        self.assertEqual(self.call("wait", codex_job["job"], env=codex)["answer"], "hello codex")
        self.assertTrue((data_root / shared_id / codex_job["job"] / "state.json").is_file())
        self.assertEqual([row["job"] for row in self.call("list", env=codex)], [codex_job["job"]])
        self.assertNotIn(codex_job["job"], [row["job"] for row in self.call("list", env=agy)])

        # Missing both env vars fails cleanly; invalid CODEX_THREAD_ID never silently falls back.
        neither = {k: v for k, v in self.env.items() if k not in ("CODEX_THREAD_ID", "ANTIGRAVITY_CONVERSATION_ID")}
        err = self.call("list", env=neither, error=True)
        self.assertIn("CODEX_THREAD_ID", err)
        self.assertIn("ANTIGRAVITY_CONVERSATION_ID", err)
        self.call("list", env={**agy, "CODEX_THREAD_ID": "not-a-uuid"}, error=True)

    def test_antigravity_origin_defaults_permission_review_to_user_and_rejects_from_chat(self):
        agy_full = self.antigravity_env(CODEX_PERMISSION_PROFILE=":danger-full-access")
        job = self.start("permission", env=agy_full)
        request = self.call("wait", job, env=agy_full)["permission"]
        self.assertEqual(request["reviewBy"], "user")
        self.assertIn("cannot approve", self.call(
            "decide", job, request["token"], "allow_once", "--from-chat", env=agy_full, error=True))
        self.call("decide", job, request["token"], "allow_once", env=agy_full)
        self.assertEqual(self.call("wait", job, env=agy_full)["answer"], "allow_once")

    def test_vendor_env_sanitizes_antigravity_and_codex_vars_while_preserving_agy_and_user_vars(self):
        spec = importlib.util.spec_from_file_location("delegation_acp_env", CLI.with_name("acp.py"))
        acp = importlib.util.module_from_spec(spec)
        with patch.object(sys, "path", [str(CLI.parent), *sys.path]):
            spec.loader.exec_module(acp)
        cleaned = acp.vendor_env({
            "CODEX_THREAD_ID": "t", "CODEXHOST_RUNTIME_TOKEN": "h", "CODEX_HOST_X": "x",
            "PALBOO_AGENT_DATA": "/tmp", "ANTIGRAVITY_CONVERSATION_ID": "c",
            "ANTIGRAVITY_CSRF_TOKEN": "secret", "ANTIGRAVITY_LS_ADDRESS": "127.0.0.1:9",
            "GROK_SESSION_ID": "g", "AGY_ACCOUNT": "work", "CUSTOM_USER_VAR": "keep",
        })
        self.assertEqual(cleaned, {"AGY_ACCOUNT": "work", "CUSTOM_USER_VAR": "keep"})

        agy = self.antigravity_env(
            ANTIGRAVITY_AGENT="1", ANTIGRAVITY_LS_ADDRESS="127.0.0.1:9999",
            GROK_SESSION_ID="g-session", AGY_ACCOUNT="work", CUSTOM_USER_VAR="keep",
        )
        job = self.start("env-check", env=agy)
        result = self.call("wait", job, env=agy)
        self.assertEqual(result["status"], "completed")
        self.assertEqual(json.loads(result["answer"]), {"leaked": [], "agy": "work", "custom": "keep"})

    def test_codex_app_server_start_follow_options_approval_and_cancel(self):
        codex_bin = self.dir / "codex"
        codex_bin.write_text(
            f"#!{sys.executable}\nimport sys\nassert sys.argv[1:] == ['app-server', '--listen', 'stdio://']\n" + FAKE_CODEX
        )
        codex_bin.chmod(0o700)
        agy = self.antigravity_env(PATH=str(self.dir) + os.pathsep + os.environ["PATH"])

        # Start with explicit model + effort -> validated via model/list and echoed back.
        first = self.call("start", "codex", "--request-id", str(uuid.uuid4()),
                          "--model", "gpt-test", "--effort", "xhigh", prompt="selected", env=agy)
        res = self.call("wait", first["job"], env=agy)
        self.assertEqual((res["status"], res["answer"], res["session"]),
                         ("completed", "gpt-test/xhigh", "codex-thread-fixture"))
        self.assertEqual(res["sessionOptions"], {"model": "gpt-test", "thought_level": "xhigh"})

        # Follow resumes the same thread and inherits model/effort.
        second = self.call("follow", first["job"], "--request-id", str(uuid.uuid4()), prompt="selected", env=agy)
        res2 = self.call("wait", second["job"], env=agy)
        self.assertEqual((res2["status"], res2["answer"], res2["session"]),
                         ("completed", "gpt-test/xhigh", "codex-thread-fixture"))

        # Fallback to item/completed text when no delta was streamed.
        fb = self.call("follow", second["job"], "--request-id", str(uuid.uuid4()), prompt="item-only", env=agy)
        self.assertEqual(self.call("wait", fb["job"], env=agy)["answer"], "completed-fallback")

        # Invalid model and invalid effort are rejected with available choices.
        bad_m = self.call("start", "codex", "--request-id", str(uuid.uuid4()), "--model", "no-such", prompt="selected", env=agy)
        bad_m_res = self.call("wait", bad_m["job"], env=agy)
        self.assertEqual(bad_m_res["status"], "failed")
        self.assertIn("Available: gpt-test, gpt-alt", bad_m_res["error"])

        bad_e = self.call("start", "codex", "--request-id", str(uuid.uuid4()), "--model", "gpt-alt", "--effort", "xhigh", prompt="selected", env=agy)
        bad_e_res = self.call("wait", bad_e["job"], env=agy)
        self.assertEqual(bad_e_res["status"], "failed")
        self.assertIn("Available: high", bad_e_res["error"])

        # Command approval & permissions approval forward one-time choices only (never acceptForSession).
        cmd_job = self.call("start", "codex", "--request-id", str(uuid.uuid4()), prompt="approve-cmd", env=agy)["job"]
        perm = self.call("wait", cmd_job, env=agy)["permission"]
        self.assertEqual(perm["reviewBy"], "user")
        self.assertEqual([o["optionId"] for o in perm["options"]], ["accept", "decline"])
        self.call("decide", cmd_job, perm["token"], "accept", env=agy)
        self.assertEqual(self.call("wait", cmd_job, env=agy)["answer"], "cmd:accept")

        p_job = self.call("start", "codex", "--request-id", str(uuid.uuid4()), prompt="approve-perms", env=agy)["job"]
        perm2 = self.call("wait", p_job, env=agy)["permission"]
        self.call("decide", p_job, perm2["token"], "allow_once", env=agy)
        self.assertEqual(self.call("wait", p_job, env=agy)["answer"], "perms:True")

        # Cancel sends turn/interrupt and reaps the child process group.
        hold_job = self.call("start", "codex", "--request-id", str(uuid.uuid4()), prompt="hold", env=agy)["job"]
        pidfile = self.dir / "codex-pids"
        deadline = time.monotonic() + 6
        while not pidfile.exists() or len(pidfile.read_text().split()) < 3:
            self.assertLess(time.monotonic(), deadline)
            time.sleep(0.05)
        self.call("cancel", hold_job, env=agy)
        self.assertEqual(self.call("wait", hold_job, env=agy)["status"], "cancelled")
        self.assert_processes_gone(map(int, pidfile.read_text().split()), "codex cancel")

    def test_grok_origin_via_env_and_explicit_flag_isolation_and_user_review(self):
        base = {k: v for k, v in self.env.items()
                if k not in ("CODEX_THREAD_ID", "ANTIGRAVITY_CONVERSATION_ID", "GROK_SESSION_ID", "CODEX_PERMISSION_PROFILE")}
        grok_env = {**base, "GROK_SESSION_ID": "01a0fc40-ee83-7252-bc35-d04ea92c64c1"}
        data_root = Path(self.env["PALBOO_AGENT_DATA"])

        # 1. GROK_SESSION_ID env var isolates under <data>/grok/<id>.
        job1 = self.call("start", "test", "--request-id", str(uuid.uuid4()), prompt="via grok env", env=grok_env)["job"]
        self.assertEqual(self.call("wait", job1, env=grok_env)["answer"], "via grok env")
        self.assertTrue((data_root / "grok" / "01a0fc40-ee83-7252-bc35-d04ea92c64c1" / job1 / "state.json").is_file())
        self.assertEqual([r["job"] for r in self.call("list", env=grok_env)], [job1])

        # 2. Explicit --origin grok:<id> works even with inherited CODEX_PERMISSION_PROFILE, enforces reviewBy="user".
        named = "grok:my-session.1"
        spoofed_env = {**self.env, "CODEX_PERMISSION_PROFILE": ":danger-full-access"}
        job2 = self.call("start", "test", "--origin", named, "--request-id", str(uuid.uuid4()),
                         prompt="permission", env=spoofed_env)["job"]
        perm = self.call("wait", job2, "--origin", named, env=spoofed_env)["permission"]
        self.assertEqual(perm["reviewBy"], "user")
        self.assertIn("cannot approve", self.call(
            "decide", job2, perm["token"], "allow_once", "--from-chat", "--origin", named, env=spoofed_env, error=True))
        self.call("decide", job2, perm["token"], "allow_once", "--origin", named, env=spoofed_env)
        self.assertEqual(self.call("wait", job2, "--origin", named, env=spoofed_env)["answer"], "allow_once")
        self.assertTrue((data_root / "grok" / "my-session.1" / job2 / "state.json").is_file())
        self.assertEqual([r["job"] for r in self.call("list", "--origin", named, env=spoofed_env)], [job2])
        self.assertEqual(self.call("list", env=spoofed_env), [])

        # Follow + cancel with --origin grok:<id>.
        f2 = self.call("follow", job2, "--origin", named, "--request-id", str(uuid.uuid4()),
                       prompt="follow grok", env=spoofed_env)["job"]
        self.assertEqual(self.call("wait", f2, "--origin", named, env=spoofed_env)["answer"], "follow grok")

        # 3. Reject forging codex/antigravity or unsafe session IDs via --origin.
        for bad in (f"codex:{uuid.uuid4()}", f"antigravity:{uuid.uuid4()}", "grok:../escape", "grok:.hidden", "grok:", "other:abc"):
            with self.subTest(bad=bad):
                self.call("list", "--origin", bad, env=base, error=True)
