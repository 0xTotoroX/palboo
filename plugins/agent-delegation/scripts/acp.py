"""ACP v1 stdio client. One vendor process and one prompt per worker."""

import asyncio
import json
import os
import signal
import uuid

from jobs import load, save


class Cancelled(Exception):
    pass


class Turn:
    def __init__(self, job, request, record):
        self.job = job
        self.request = request
        self.record = record
        self.session = record.get("session")
        self.sequence = 0
        self.prompting = False

    def update(self, status, **fields):
        self.record.pop("permission", None)
        self.record.update(status=status, **fields)
        save(self.job / "state.json", self.record)

    async def send(self, **message):
        data = json.dumps({"jsonrpc": "2.0", **message}, ensure_ascii=False)
        self.proc.stdin.write((data + "\n").encode())
        await self.proc.stdin.drain()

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
                    await asyncio.sleep(0.25)
                option = load(path)
                if any(o["optionId"] == option for o in options):
                    outcome = {"outcome": "selected", "optionId": option}
                kind = next((o["kind"] for o in options if o["optionId"] == option), "cancelled")
                self.update("running", lastPermission=kind)
        await self.send(id=message["id"], result={"outcome": outcome})

    def check_stop(self):
        if (self.job / "cancel").exists():
            raise Cancelled()
        if asyncio.get_running_loop().time() >= self.deadline:
            raise TimeoutError("Delegation exceeded its time limit.")

    async def request_rpc(self, method, **params):
        self.check_stop()
        self.sequence += 1
        await self.send(id=self.sequence, method=method, params=params)
        while True:
            self.check_stop()
            try:
                line = await asyncio.wait_for(self.proc.stdout.readline(), 0.5)
            except asyncio.TimeoutError:
                continue
            if not line:
                raise RuntimeError(f"Agent closed its connection during {method}.")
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

    async def run(self):
        self.deadline = asyncio.get_running_loop().time() + self.request["timeout"]
        self.check_stop()
        env = {k: v for k, v in os.environ.items() if not k.startswith(("CODEX_", "CODEXHOST_", "CODEX_HOST_", "PALBOO_"))}
        self.proc = await asyncio.create_subprocess_exec(
            *self.request["command"], cwd=self.record["cwd"], env=env,
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL, start_new_session=True, limit=16 * 1024 * 1024,
        )
        try:
            self.update("running")
            init = await self.request_rpc("initialize", protocolVersion=1, clientCapabilities={},
                                          clientInfo={"name": "palboo", "version": "0.1.0"})
            if init.get("protocolVersion") != 1:
                raise ValueError("Agent does not support ACP v1.")
            setup = dict(cwd=self.record["cwd"], mcpServers=[])
            if self.session:
                caps = init.get("agentCapabilities", {})
                if isinstance(caps.get("sessionCapabilities", {}).get("resume"), dict):
                    await self.request_rpc("session/resume", sessionId=self.session, **setup)
                elif caps.get("loadSession"):
                    await self.request_rpc("session/load", sessionId=self.session, **setup)
                else:
                    raise RuntimeError("Adapter cannot reopen this session.")
            else:
                result = await self.request_rpc("session/new", **setup)
                self.session = result["sessionId"]
                if not isinstance(self.session, str) or not self.session:
                    raise ValueError("Agent returned no session ID.")
                self.update("running", session=self.session)
            with (self.job / "answer.txt").open("w", encoding="utf-8") as self.output:
                self.prompting = True
                result = await self.request_rpc("session/prompt", sessionId=self.session,
                                                prompt=[{"type": "text", "text": self.request["prompt"]}])
                self.prompting = False
            reason = result.get("stopReason")
            if reason == "cancelled":
                raise Cancelled()
            if reason != "end_turn":
                raise RuntimeError(f"Agent ended with {reason}. Partial output retained.")
            if not (self.job / "answer.txt").stat().st_size:
                detail = " after permission was declined" if self.record.get("lastPermission") == "reject_once" else ""
                raise RuntimeError(f"Agent ended without returning answer text{detail}.")
        finally:
            # Graceful EOF first. Bound shutdown to the process group created for this turn.
            if self.prompting and self.session and self.proc.returncode is None:
                try:
                    await asyncio.wait_for(self.send(method="session/cancel", params={"sessionId": self.session}), 1)
                except (OSError, asyncio.TimeoutError):
                    pass
            self.proc.stdin.close()
            try:
                await asyncio.wait_for(self.proc.wait(), 2)
            except asyncio.TimeoutError:
                pass
            for sig in (signal.SIGTERM, signal.SIGKILL):
                try:
                    os.killpg(self.proc.pid, sig)
                except ProcessLookupError:
                    break
                if sig == signal.SIGTERM:
                    await asyncio.sleep(0.25)
            await self.proc.wait()
