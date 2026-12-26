"""ACP v1 stdio client. One vendor process and one prompt per worker."""

import asyncio
from contextlib import contextmanager
import json
import os
import re
import sys
import urllib.request
from pathlib import Path
import uuid

from jobs import control, directory_events, load, save

STRIPPED_ENV_PREFIXES = ("CODEX_", "CODEXHOST_", "CODEX_HOST_", "PALBOO_", "ANTIGRAVITY_", "GROK_")


def vendor_env(source=None):
    return {
        k: v for k, v in (os.environ if source is None else source).items()
        if not k.startswith(STRIPPED_ENV_PREFIXES)
    }


def use_system_proxy(env):
    if sys.platform != "darwin" or any(env.get(key) for key in (
        "HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy",
    )):
        return
    # agy's HTTP stack reads proxy environment variables, not macOS system preferences.
    proxies = urllib.request.getproxies_macosx_sysconf()
    for scheme in ("http", "https"):
        if proxies.get(scheme):
            env[scheme.upper() + "_PROXY"] = proxies[scheme]
    if not any(scheme in proxies for scheme in ("http", "https")):
        return
    from _scproxy import _get_proxy_settings

    local = ["localhost", "127.0.0.0/8", "::1"]
    exceptions = _get_proxy_settings().get("exceptions", [])
    bypass = env.get("NO_PROXY") or env.get("no_proxy")
    env["NO_PROXY"] = ",".join([*local, *(bypass.split(",") if bypass else exceptions)])


def option_settings(result):
    return {option["id"]: option for option in result.get("configOptions") or []}


def option_values(option):
    return [value["value"] for entry in option.get("options", [])
            for value in (entry["options"] if "group" in entry else [entry])]


def antigravity_error(answer):
    # agy can emit a standalone terminal provider error as text and report end_turn.
    with answer.open("rb") as output:
        output.seek(max(0, answer.stat().st_size - 8192))
        tail = output.read().decode("utf-8", errors="replace").rstrip()
    return re.search(r"(?m)^⚠(?:️)? ([A-Z][A-Z_]+) \(code ([45][0-9]{2})\): [^\r\n]+\Z", tail)


class Cancelled(Exception):
    pass


class Turn:
    def __init__(self, job, request, record, locks):
        self.locks = locks
        self.job = job
        self.request = request
        self.record = record
        self.session = record.get("session")
        self.sequence = 0
        self.prompting = False
        self.initializing = True
        self.startup_auth_issue = False

    def update(self, status, **fields):
        self.record.pop("permission", None)
        self.record.update(status=status, **fields)
        save(self.job / "state.json", self.record)

    def write(self, **message):
        data = json.dumps({"jsonrpc": "2.0", **message}, ensure_ascii=False)
        self.proc.stdin.write((data + "\n").encode())

    async def drain(self):
        if self.watching:
            try:
                await asyncio.wait_for(self.proc.stdin.drain(), self.remaining())
            except asyncio.TimeoutError:
                raise TimeoutError("Delegation exceeded its time limit.") from None
            return
        pending = asyncio.create_task(self.proc.stdin.drain())
        try:
            while not pending.done():
                self.check_stop()
                await asyncio.wait({pending}, timeout=0.25)
            await pending
        finally:
            if not pending.done():
                pending.cancel()
                await asyncio.gather(pending, return_exceptions=True)

    async def send(self, **message):
        self.write(**message)
        await self.drain()

    @contextmanager
    def watch_controls(self):
        loop = asyncio.get_running_loop()
        task = asyncio.current_task()
        self.changed = asyncio.Event()
        with directory_events(self.job) as events:
            self.watching = events is not None
            if events is None:
                yield
                return

            def notify():
                events.control(None, 1, 0)
                self.changed.set()
                if (self.job / "cancel").exists():
                    task.cancel()

            loop.add_reader(events.fileno(), notify)
            try:
                yield
            except asyncio.CancelledError:
                if (self.job / "cancel").exists():
                    raise Cancelled() from None
                raise
            finally:
                loop.remove_reader(events.fileno())

    async def permission(self, message):
        params = message["params"]
        outcome = {"outcome": "cancelled"}
        if self.prompting and params.get("sessionId") == self.session:
            options = [o for o in params["options"] if o.get("kind") in ("allow_once", "reject_once")]
            if options:
                token = str(uuid.uuid4())
                path = self.job / ("decision-" + token)
                self.update("permission", permission=dict(token=token, tool=params.get("toolCall"), options=options))
                while not path.exists():
                    self.check_stop()
                    try:
                        await asyncio.wait_for(self.changed.wait(), 0.25)
                    except asyncio.TimeoutError:
                        pass
                    self.changed.clear()
                option = load(path)
                if any(o["optionId"] == option for o in options):
                    outcome = {"outcome": "selected", "optionId": option}
                kind = next((o["kind"] for o in options if o["optionId"] == option), "cancelled")
                self.update("running", lastPermission=kind)
        with control(self.job):
            self.check_stop()
            self.write(id=message["id"], result={"outcome": outcome})
        await self.drain()

    def remaining(self):
        return self.deadline - asyncio.get_running_loop().time()

    def check_stop(self, *, reading=False):
        if (self.job / "cancel").exists():
            raise Cancelled()
        if not reading and hasattr(self, "proc") and self.proc.returncode is not None:
            raise ConnectionError("Agent disconnected during the turn.")
        if self.remaining() <= 0:
            raise TimeoutError("Delegation exceeded its time limit.")

    async def request_rpc(self, method, **params):
        self.check_stop()
        self.sequence += 1
        await self.send(id=self.sequence, method=method, params=params)
        while True:
            # stdout can still contain the final answer and RPC result after the guard exits.
            self.check_stop(reading=True)
            try:
                line = await asyncio.wait_for(self.proc.stdout.readline(), self.remaining() if self.watching else 0.5)
            except asyncio.TimeoutError:
                continue
            if not line:
                raise ConnectionError(f"Agent closed its connection during {method}.")
            message = json.loads(line)
            if "method" not in message:
                if message.get("id") != self.sequence:
                    continue
                if "error" in message:
                    error = message["error"]
                    raise RuntimeError(f"{method}: {error.get('code')} {error.get('message')}")
                return message["result"]
            if "id" in message:
                if message["method"] == "session/request_permission":
                    await self.permission(message)
                else:
                    await self.send(id=message["id"], error={"code": -32601, "message": "Unsupported client method"})
            elif message["method"] == "session/update" and self.prompting:
                update = message["params"]
                if update.get("sessionId") == self.session:
                    chunk = update["update"]
                    if chunk["sessionUpdate"] == "agent_message_chunk" and chunk["content"]["type"] == "text":
                        self.output.write(chunk["content"]["text"])
                        self.output.flush()

    async def drain_agent_stderr(self):
        # Keep only a classification. Agent logs can contain account details or message text.
        markers = (b"could not provide a token for the selected account", b"authentication required",
                   b"not authenticated", b"not logged in", b"login required")
        overlap = max(map(len, markers)) - 1
        tail = b""
        while self.initializing and not self.startup_auth_issue:
            chunk = await self.proc.stderr.read(16384)
            if not chunk:
                return
            sample = tail + chunk.lower()
            self.startup_auth_issue = any(marker in sample for marker in markers)
            tail = sample[-overlap:]
        # Keep the pipe flowing even when the agent logs heavily after startup.
        while await self.proc.stderr.read(65536):
            pass

    def send_cancel(self):
        if self.prompting and self.session and self.proc.returncode is None:
            self.write(method="session/cancel", params={"sessionId": self.session})

    async def run(self):
        self.deadline = asyncio.get_running_loop().time() + self.request["timeout"]
        self.check_stop()
        env = vendor_env()
        if self.record["agent"] == "antigravity":
            use_system_proxy(env)
        reader, lifetime = os.pipe()
        try:
            self.proc = await asyncio.create_subprocess_exec(
                sys.executable, "-B", str(Path(__file__).with_name("guard.py")), str(reader),
                *self.request["command"], cwd=self.record["cwd"], env=env, pass_fds=(reader, *self.locks),
                stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE, start_new_session=True, limit=16 * 1024 * 1024,
            )
        except BaseException:
            os.close(lifetime)
            raise
        finally:
            os.close(reader)
        self.stderr_reader = asyncio.create_task(self.drain_agent_stderr())
        try:
            with self.watch_controls():
                await self.exchange()
        finally:
            try:
                try:
                    self.send_cancel()
                except OSError:
                    pass
                self.proc.stdin.close()
                try:
                    await asyncio.wait_for(self.proc.wait(), 2)
                except asyncio.TimeoutError:
                    pass
            finally:
                os.close(lifetime)
                # Discard any unsent bytes; a vendor stuck in an unread pipe cannot hold the lock.
                if self.proc.stdin.transport.get_write_buffer_size():
                    self.proc.stdin.transport.abort()
                # A blocked reader might have paused the stdout transport above its high-water mark.
                # Drain remaining bytes while the guard tears down the vendor.
                async def discard():
                    while await self.proc.stdout.read(65536):
                        pass

                try:
                    await asyncio.wait_for(discard(), 3)
                except asyncio.TimeoutError:
                    pass
                try:
                    await self.proc.wait()
                finally:
                    self.stderr_reader.cancel()
                    await asyncio.gather(self.stderr_reader, return_exceptions=True)

    async def configure_session(self, result):
        requested = self.request.get("sessionOptions", {})
        options = option_settings(result)
        for key in ("model", "thought_level"):
            if key not in requested:
                continue
            value = requested[key]
            choice = options.get(key)
            if choice is not None:
                available = option_values(choice)
                if value not in available:
                    raise ValueError(f"Agent does not offer {key}={value}. Available: {', '.join(available)}.")
            if choice is None or choice.get("currentValue") != value:
                result = await self.request_rpc("session/set_config_option", sessionId=self.session,
                                                configId=key, value=value)
                options = option_settings(result)
        selected = {key: options[key]["currentValue"] for key in ("model", "thought_level")
                    if key in options and "currentValue" in options[key]}
        for key, value in requested.items():
            if selected.get(key) != value:
                raise ValueError(f"Agent did not confirm {key}={value}.")
        if selected:
            self.update("running", sessionOptions=selected)

    async def exchange(self):
        self.update("running")
        try:
            init = await self.request_rpc("initialize", protocolVersion=1, clientCapabilities={},
                                          clientInfo={"name": "palboo", "version": os.environ.get("PALBOO_AGENT_CLIENT_VERSION", "0.0.0")})
        except ConnectionError:
            # stdout may close before the final diagnostic is delivered on stderr.
            await asyncio.wait({self.stderr_reader}, timeout=0.1)
            if self.startup_auth_issue:
                raise RuntimeError("Agent disconnected during initialize and reported an authentication "
                                   "problem. Check the agent's sign-in status.") from None
            raise
        finally:
            self.initializing = False
        if init.get("protocolVersion") != 1:
            raise ValueError("Agent does not support ACP v1.")
        setup = dict(cwd=self.record["cwd"], mcpServers=[])
        if self.session:
            caps = init.get("agentCapabilities", {})
            if isinstance(caps.get("sessionCapabilities", {}).get("resume"), dict):
                result = await self.request_rpc("session/resume", sessionId=self.session, **setup)
            elif caps.get("loadSession"):
                result = await self.request_rpc("session/load", sessionId=self.session, **setup)
            else:
                raise RuntimeError("Adapter cannot reopen this session.")
        else:
            result = await self.request_rpc("session/new", **setup)
            self.session = result["sessionId"]
            if not isinstance(self.session, str) or not self.session:
                raise ValueError("Agent returned no session ID.")
            self.update("running", session=self.session)
        await self.configure_session(result)
        answer = self.job / "answer.txt"
        with answer.open("x", encoding="utf-8") as self.output:
            self.prompting = True
            result = await self.request_rpc("session/prompt", sessionId=self.session,
                                            prompt=[{"type": "text", "text": self.request["prompt"]}])
            self.prompting = False
        reason = result.get("stopReason")
        if reason == "cancelled":
            raise Cancelled()
        if reason != "end_turn":
            raise RuntimeError(f"Agent ended with {reason}. Partial output retained.")
        if not answer.stat().st_size:
            detail = " after permission was declined" if self.record.get("lastPermission") == "reject_once" else ""
            raise RuntimeError(f"Agent ended without returning answer text{detail}.")
        if self.record["agent"] == "antigravity":
            error = antigravity_error(answer)
            if error:
                status, code = error.groups()
                raise RuntimeError(f"Antigravity provider error {status} (HTTP {code}). Original output retained.")
