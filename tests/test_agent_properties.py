"""Enumerate turn recovery and replay schedules against the plugin's actual readers."""

import asyncio
import fcntl
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack, contextmanager, nullcontext
import io
import itertools
import json
import os
import sys
import tempfile
import threading
import unittest
import uuid
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src/agent_runtime/scripts"))
import acp
import delegate
import history
import jobs


class RecoveryProperties(unittest.TestCase):
    def setUp(self):
        self.addCleanup(os.umask, os.umask(0o077))

    def test_cancel_crash_and_observers_preserve_final_status_and_partial_text(self):
        # Cover each transition out of every reachable state, including repeat calls.
        with tempfile.TemporaryDirectory() as folder, patch.dict(os.environ, {
            "PALBOO_AGENT_DATA": folder, "CODEX_THREAD_ID": str(uuid.uuid4())
        }):
            for initial in sorted(jobs.ACTIVE | jobs.TERMINAL):
                pending = deque([((initial, True, False), ())])
                visited = set()
                while pending:
                    current, prefix = pending.popleft()
                    if current in visited:
                        continue
                    visited.add(current)
                    for event in ("cancel", "exit", "read"):
                        status, live, marker = current
                        if event == "exit":
                            live = False
                        elif status in jobs.ACTIVE:
                            if not live:
                                status = "cancelled" if marker else "interrupted"
                            elif event == "cancel":
                                marker = True
                        schedule = prefix + (event,)
                        with self.subTest(initial=initial, schedule=schedule):
                            self.check_schedule(initial, schedule, status, marker)
                        pending.append(((status, live, marker), schedule))

    def check_schedule(self, initial, schedule, expected_status, expected_marker):
        job = jobs.thread_root() / str(uuid.uuid4())
        job.mkdir()
        original = {"job": job.name, "status": initial}
        if initial == "permission":
            original["permission"] = {"token": "choice"}
        jobs.save(job / "state.json", original)
        (job / "answer.txt").write_text("partial 中", encoding="utf-8")
        with jobs.lease(job / "worker.lock") as worker:
            for event in schedule:
                if event == "cancel":
                    with patch.object(sys, "argv", ["delegate", "cancel", job.name]):
                        delegate.cli()
                elif event == "exit":
                    worker.close()
                else:
                    record = delegate.inspect(job, 0)
                    if record["status"] in jobs.TERMINAL:
                        self.assertEqual(record["answer"], "partial 中")
            record = jobs.load(job / "state.json")
            self.assertEqual(record["status"], expected_status)
            self.assertEqual((job / "cancel").exists(), expected_marker)
            if expected_status in jobs.TERMINAL:
                self.assertNotIn("permission", record)
            self.assertEqual((job / "answer.txt").read_text(encoding="utf-8"), "partial 中")

    def test_follow_retries_accept_equivalent_parent_identifiers_without_replaying_the_turn(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            parent = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"
            other = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeef"
            job = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeff"
            for key in (parent, other, job):
                (root / key).mkdir()
                jobs.save(root / key / "state.json", {"job": key, "agent": "test", "status": "completed",
                                                     "session": "resume", "cwd": folder, "conversation": parent})
            variants = (parent, parent.upper(), parent.replace("-", ""), "{" + parent + "}")
            for stored, incoming in itertools.product(variants, variants + (other,)):
                jobs.save(root / job / "request.json", {"prompt": "continue", "follow": stored})
                args = SimpleNamespace(request_id=job, follow=incoming, agent=None, timeout=5)
                with patch.object(sys, "stdin", io.StringIO("continue")), patch.object(
                    delegate.subprocess, "Popen", side_effect=AssertionError("replayed the turn")
                ):
                    if incoming == other:
                        with self.assertRaisesRegex(ValueError, "different task"):
                            delegate.submit(root, args)
                    else:
                        self.assertEqual(delegate.submit(root, args)["job"], job)

    def test_same_request_id_in_live_chats_isolates_retries_and_cancellation(self):
        chats = (str(uuid.UUID(int=1)), str(uuid.UUID(int=2)))
        with tempfile.TemporaryDirectory() as folder, patch.dict(os.environ, {"HOME": folder}, clear=True):
            adapter = Path(folder) / ".config/palboo/agent-adapters/fixture.json"
            adapter.parent.mkdir(parents=True)
            adapter.write_text(json.dumps({"command": [sys.executable]}))
            for order in itertools.permutations(chats):
                for cancelled in chats:
                    probes = [(cancelled, "cancel"), (chats[0], "retry"), (chats[1], "retry")]
                    for schedule in itertools.permutations(probes):
                        with self.subTest(order=order, schedule=schedule), tempfile.TemporaryDirectory(dir=folder) as data:
                            with patch.dict(os.environ, {"PALBOO_AGENT_DATA": data}):
                                self.check_live_chat_registration(Path(data), order, schedule)

    def test_concurrent_submissions_resolve_an_unpublished_request_id(self):
        # Hold the first caller between taking its conversation lease and publishing the job.
        # Release it when the contender waits for registration or returns a result/error.
        for follow, same_prompt in itertools.product((False, True), repeat=2):
            with self.subTest(follow=follow, same_prompt=same_prompt), tempfile.TemporaryDirectory() as folder:
                root = Path(folder)
                parent = str(uuid.uuid4()) if follow else None
                if parent:
                    (root / parent).mkdir()
                    jobs.save(root / parent / "state.json", dict(status="completed", session="resumable",
                              agent="fixture", cwd=folder, conversation=parent))
                args = SimpleNamespace(request_id=str(uuid.uuid4()), follow=parent, agent="fixture", timeout=5)
                preparing, contender_arrived = threading.Event(), threading.Event()
                caller = threading.local()
                flock = fcntl.flock

                def observe_wait(fd, operation):
                    if caller.contender and operation == fcntl.LOCK_EX:
                        contender_arrived.set()
                    return flock(fd, operation)

                def prepare_adapter(name):
                    preparing.set()
                    if not contender_arrived.wait(5):
                        raise AssertionError("concurrent retry did not reach registration")
                    return [sys.executable]

                def submit(contender):
                    caller.contender = contender
                    try:
                        return delegate.submit(root, args)
                    finally:
                        if contender:
                            contender_arrived.set()

                stdin = SimpleNamespace(read=lambda: "retry with other text" if caller.contender and not same_prompt else "task")
                with ExitStack() as workers, patch.object(sys, "stdin", stdin), patch.object(
                    fcntl, "flock", observe_wait
                ), patch.object(delegate, "adapter", prepare_adapter), patch.object(
                    delegate.subprocess, "Popen"
                ) as spawn, ThreadPoolExecutor(1) as pool:
                    def inherit(*args, pass_fds, **kwargs):
                        for fd in pass_fds:
                            workers.callback(os.close, os.dup(fd))
                    spawn.side_effect = inherit
                    first = pool.submit(submit, False)
                    self.assertTrue(preparing.wait(5))
                    if same_prompt:
                        self.assertEqual(submit(True), first.result())
                    else:
                        with self.assertRaisesRegex(ValueError, "different task"):
                            submit(True)
                        self.assertEqual(first.result()["status"], "starting")
                    self.assertEqual(spawn.call_count, 1)
                    self.assertEqual(jobs.load(root / args.request_id / "request.json")["prompt"], "task")

    def check_live_chat_registration(self, data, order, schedule):
        request_id = str(uuid.UUID(int=3))
        start = ("start", "fixture", "--request-id", request_id)
        prompts = dict(zip(order, ("检查草稿", "复核计划")))
        launches, records, cancelled = [], {}, set()

        def call(chat, *args, prompt=""):
            with patch.dict(os.environ, {"CODEX_THREAD_ID": chat}), patch.object(
                sys, "argv", ["delegate", *args]
            ), patch.object(sys, "stdin", io.StringIO(prompt)):
                return delegate.cli()

        with ExitStack() as workers:
            def hold_worker_leases(*args, pass_fds, **kwargs):
                # Keep the actual inherited locks alive, without running an agent.
                launches.append(os.environ["CODEX_THREAD_ID"])
                for fd in pass_fds:
                    workers.callback(os.close, os.dup(fd))

            with patch.object(delegate.subprocess, "Popen", side_effect=hold_worker_leases):
                for chat in order:
                    records[chat] = call(chat, *start, prompt=prompts[chat])
                    self.assertEqual((records[chat]["job"], records[chat]["status"]), (request_id, "starting"))
                for chat, event in schedule:
                    if event == "cancel":
                        call(chat, "cancel", request_id)
                        cancelled.add(chat)
                    else:
                        self.assertEqual(call(chat, *start, prompt=prompts[chat]), records[chat])
                        other = next(peer for peer in order if peer != chat)
                        with self.assertRaisesRegex(ValueError, "different task"):
                            call(chat, *start, prompt=prompts[other])
                    markers = {peer for peer in order if (data / peer / request_id / "cancel").exists()}
                    self.assertEqual(markers, cancelled)
                self.assertEqual(launches, list(order))

        # The worker leases have now exited without writing a final status.
        for chat in order:
            status = call(chat, "status", request_id)["status"]
            self.assertEqual(status, "cancelled" if chat in cancelled else "interrupted")
            saved = json.loads((data / chat / request_id / "request.json").read_text())
            self.assertEqual(saved["prompt"], prompts[chat])

    def test_same_uuid_and_request_id_stay_isolated_across_codex_antigravity_and_grok_hosts(self):
        shared_chat = str(uuid.UUID(int=10))
        request_id = str(uuid.UUID(int=11))
        hosts = (
            ("codex", "CODEX_THREAD_ID"),
            ("antigravity", "ANTIGRAVITY_CONVERSATION_ID"),
            ("grok", "GROK_SESSION_ID"),
        )
        prompts = {"codex": "来自 Codex", "antigravity": "来自 Antigravity", "grok": "来自 Grok"}
        with tempfile.TemporaryDirectory() as folder, patch.dict(os.environ, {"HOME": folder}, clear=True):
            adapter = Path(folder) / ".config/palboo/agent-adapters/fixture.json"
            adapter.parent.mkdir(parents=True)
            adapter.write_text(json.dumps({"command": [sys.executable]}))
            for cancelled_host in ("codex", "antigravity", "grok"):
                with self.subTest(cancelled_host=cancelled_host), tempfile.TemporaryDirectory(dir=folder) as data:
                    def call(env_key, *args, prompt=""):
                        env = {"HOME": folder, "PALBOO_AGENT_DATA": data, env_key: shared_chat}
                        with patch.dict(os.environ, env, clear=True), patch.object(
                            sys, "argv", ["delegate", *args]
                        ), patch.object(sys, "stdin", io.StringIO(prompt)):
                            return delegate.cli()

                    with ExitStack() as workers:
                        def hold_leases(*args, pass_fds, **kwargs):
                            for fd in pass_fds:
                                workers.callback(os.close, os.dup(fd))

                        with patch.object(delegate.subprocess, "Popen", side_effect=hold_leases) as spawn:
                            for host, env_key in hosts:
                                rec = call(env_key, "start", "fixture", "--request-id", request_id,
                                           prompt=prompts[host])
                                self.assertEqual((rec["job"], rec["status"]), (request_id, "starting"))
                            self.assertEqual(spawn.call_count, 3)
                            cancel_env = dict(hosts)[cancelled_host]
                            call(cancel_env, "cancel", request_id)
                            for host, env_key in hosts:
                                other_prompt = next(p for h, p in prompts.items() if h != host)
                                with self.assertRaisesRegex(ValueError, "different task"):
                                    call(env_key, "start", "fixture", "--request-id", request_id, prompt=other_prompt)

                    for host, env_key in hosts:
                        expected = "cancelled" if host == cancelled_host else "interrupted"
                        self.assertEqual(call(env_key, "status", request_id)["status"], expected)
                        expected_dir = (Path(data) / host / shared_chat if host != "codex"
                                        else Path(data) / shared_chat)
                        self.assertEqual(json.loads((expected_dir / request_id / "request.json").read_text())["prompt"],
                                         prompts[host])

    def test_spawn_error_and_retries_observe_accepted_cancellation(self):
        with tempfile.TemporaryDirectory() as folder, patch.dict(os.environ, {
            "PALBOO_AGENT_DATA": folder, "CODEX_THREAD_ID": str(uuid.uuid4())
        }):
            for cancel in (False, True):
                identifier = str(uuid.uuid4())

                def fail_spawn(*args, **kwargs):
                    if cancel:
                        with patch.object(sys, "argv", ["delegate", "cancel", identifier]):
                            self.assertEqual(delegate.cli()["status"], "starting")
                    raise OSError("synthetic spawn error")

                with patch.object(delegate, "adapter", return_value=["test"]), patch.object(
                    sys, "argv", ["delegate", "start", "test", "--request-id", identifier]
                ), patch.object(delegate.subprocess, "Popen", side_effect=fail_spawn) as spawn:
                    with patch.object(sys, "stdin", io.StringIO("task")):
                        result = delegate.cli()
                    with patch.object(sys, "stdin", io.StringIO("task")):
                        self.assertEqual(delegate.cli(), result)
                    self.assertEqual(spawn.call_count, 1)
                    self.assertEqual(result["status"], "cancelled" if cancel else "failed")
                    self.assertEqual("error" in result, not cancel)

    def test_every_terminal_reader_retains_original_line_endings(self):
        with tempfile.TemporaryDirectory() as folder:
            job = Path(folder)
            for status in sorted(jobs.TERMINAL):
                jobs.save(job / "state.json", {"status": status})
                for parts in itertools.product(("", "\r", "\n", "\r\n"), repeat=2):
                    answer = parts[0] + "中🌙" + parts[1]
                    (job / "answer.txt").write_bytes(answer.encode())
                    self.assertEqual(delegate.inspect(job, 0)["answer"], answer)

    def test_cancel_during_orphan_recovery_is_serialized(self):
        with tempfile.TemporaryDirectory() as folder, patch.dict(os.environ, {
            "PALBOO_AGENT_DATA": folder, "CODEX_THREAD_ID": str(uuid.uuid4())
        }):
            job = jobs.thread_root() / str(uuid.uuid4())
            job.mkdir()
            jobs.save(job / "state.json", {"job": job.name, "status": "running"})
            cancelling = threading.Event()
            inspecting = threading.Event()
            acquire = jobs.control

            @contextmanager
            def pause_after_lock(path):
                with acquire(path):
                    cancelling.set()
                    if not inspecting.wait(3):
                        raise TimeoutError("orphan inspection did not start")
                    yield

            @contextmanager
            def signal_before_lock(path):
                inspecting.set()
                with acquire(path):
                    yield

            with patch.object(jobs, "control", signal_before_lock), patch.object(
                delegate, "control", pause_after_lock
            ), patch.object(sys, "argv", ["delegate", "cancel", job.name]), ThreadPoolExecutor(max_workers=2) as pool:
                cancellation = pool.submit(delegate.cli)
                self.assertTrue(cancelling.wait(3))
                recovery = pool.submit(jobs.state, job)
                cancellation.result(timeout=4)
                self.assertTrue((job / "cancel").exists())
                self.assertEqual(recovery.result(timeout=4)["status"], "cancelled")


class StreamProperties(unittest.IsolatedAsyncioTestCase):
    async def test_backpressured_rpc_honors_cancel_before_and_during_the_write(self):
        for fallback, stop_at in itertools.product((False, True), ("before", "write", "drain", "never")):
            with self.subTest(fallback=fallback, stop_at=stop_at), tempfile.TemporaryDirectory() as folder:
                job = Path(folder)
                marker = job / "cancel"
                turn = acp.Turn(job, {}, {}, ())
                turn.deadline = asyncio.get_running_loop().time() + 5
                reader = asyncio.StreamReader()
                reader.feed_data(b'{"id":1,"result":{"ok":true}}\n')
                writes = []
                draining = asyncio.Event()
                release = asyncio.Event()

                def write(data):
                    writes.append(json.loads(data))
                    if stop_at == "write":
                        marker.touch()

                async def drain():
                    draining.set()
                    await release.wait()

                async def request():
                    with turn.watch_controls():
                        return await turn.request_rpc("session/prompt")

                turn.proc = SimpleNamespace(returncode=None, stdout=reader,
                                            stdin=SimpleNamespace(write=write, drain=drain))
                events = patch.object(acp, "directory_events", return_value=nullcontext(None))
                with events if fallback else nullcontext():
                    if stop_at == "before":
                        marker.touch()
                    task = asyncio.create_task(request())
                    try:
                        if stop_at in ("drain", "never"):
                            await asyncio.wait_for(draining.wait(), 2)
                            if stop_at == "drain":
                                marker.touch()
                            else:
                                release.set()
                        if stop_at == "never":
                            self.assertEqual(await asyncio.wait_for(task, 2), {"ok": True})
                        else:
                            with self.assertRaises(acp.Cancelled):
                                await asyncio.wait_for(task, 2)
                    finally:
                        release.set()
                        task.cancel()
                        await asyncio.gather(task, return_exceptions=True)
                self.assertEqual([msg["method"] for msg in writes],
                                 [] if stop_at == "before" else ["session/prompt"])

    async def test_buffered_frames_follow_session_role_and_prompt_boundaries(self):
        samples = [("mine", "agent_message_chunk", "text", "一"),
                   ("mine", "agent_message_chunk", "text", "🌙\n"),
                   ("other", "agent_message_chunk", "text", "foreign"),
                   ("mine", "user_message_chunk", "text", "replay"),
                   ("mine", "agent_message_chunk", "image", "image")]
        with tempfile.TemporaryDirectory() as folder:
            for frames, prompting, exited in itertools.product(itertools.product(samples, repeat=2),
                                                                 (True, False), (True, False)):
                with self.subTest(frames=frames, prompting=prompting, exited=exited):
                    turn = acp.Turn(Path(folder), {}, {"session": "mine"}, ())
                    turn.watching = True
                    turn.prompting = prompting
                    turn.output = io.StringIO()
                    turn.deadline = asyncio.get_running_loop().time() + 3
                    reader = asyncio.StreamReader()
                    def feed(message):
                        reader.feed_data((json.dumps(message) + "\n").encode())
                    feed({"id": 33, "result": {"wrong": True}})
                    for session, role, kind, value in frames:
                        feed({"method": "session/update", "params": {"sessionId": session, "update": {
                            "sessionUpdate": role, "content": {"type": kind, "text": value}}}})
                    feed({"id": 1, "result": {"ok": True}})
                    reader.feed_eof()
                    async def drain():
                        if exited:
                            turn.proc.returncode = 0
                    turn.proc = SimpleNamespace(stdout=reader, returncode=None,
                                                stdin=SimpleNamespace(write=lambda data: None, drain=drain))
                    self.assertEqual(await turn.request_rpc("session/prompt" if prompting else "session/load"),
                                     {"ok": True})
                    expected = "".join(value for session, role, kind, value in frames if
                                       prompting and (session, role, kind) == ("mine", "agent_message_chunk", "text"))
                    self.assertEqual(turn.output.getvalue(), expected)


class HistoryProperties(unittest.TestCase):
    def test_cache_retains_each_visible_message_verbatim_in_original_role_and_order(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "cache.json"
            values = ["a", "🌙\n b", " ", "", None]
            for user, reply, visible in itertools.product(values, values, (False, True)):
                first = {"input": [{"type": "text", "text": user}, {"type": "image", "text": "attachment"}],
                         "items": [{"item": {"type": "agentMessage" if visible else "tool", "text": reply}}]}
                last = {"input": [], "items": [{"item": {"type": "agentMessage", "text": "尾"}}]}
                path.write_text(json.dumps({"formatVersion": 1, "nativeSessionId": "one", "turns": [first, last]}))
                expected = []
                if user and user.strip():
                    expected.append({"role": "user", "text": user})
                if visible and reply and reply.strip():
                    expected.append({"role": "assistant", "text": reply})
                expected.append({"role": "assistant", "text": "尾"})
                self.assertEqual(history.cache_messages(path, "one"), (expected, "one"))
                with self.assertRaisesRegex(history.HistoryError, "cache_identity_mismatch"):
                    history.cache_messages(path, "two")
