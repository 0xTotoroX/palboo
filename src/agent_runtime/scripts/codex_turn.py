"""Codex App Server v2 stdio client. One vendor process and one turn per worker."""

import asyncio
import json
import os
import uuid

from acp import Cancelled, Turn
from jobs import control, load

APPROVAL_METHODS = {
    "item/commandExecution/requestApproval",
    "item/fileChange/requestApproval",
    "item/permissions/requestApproval",
    "execCommandApproval",
    "applyPatchApproval",
}


class CodexTurn(Turn):
    def __init__(self, job, request, record, locks):
        super().__init__(job, request, record, locks)
        self.turn_id = None
        self.turn_done = None
        self.last_turn_error = None
        self.saw_delta_items = set()

    def send_cancel(self):
        if self.prompting and self.session and self.turn_id and self.proc.returncode is None:
            self.sequence += 1
            self.write(
                id=self.sequence,
                method="turn/interrupt",
                params={"threadId": self.session, "turnId": self.turn_id},
            )

    async def read_message(self, context):
        while True:
            self.check_stop(reading=True)
            try:
                line = await asyncio.wait_for(
                    self.proc.stdout.readline(),
                    self.remaining() if self.watching else 0.5,
                )
            except asyncio.TimeoutError:
                continue
            if not line:
                raise ConnectionError(f"Agent closed its connection during {context}.")
            return json.loads(line)

    async def await_decision(self, tool, options):
        token = str(uuid.uuid4())
        path = self.job / ("decision-" + token)
        self.update("permission", permission=dict(token=token, tool=tool, options=options))
        while not path.exists():
            self.check_stop()
            try:
                await asyncio.wait_for(self.changed.wait(), 0.25)
            except asyncio.TimeoutError:
                pass
            self.changed.clear()
        option = load(path)
        valid = any(o["optionId"] == option for o in options)
        kind = next((o["kind"] for o in options if o["optionId"] == option), "cancelled")
        self.update("running", lastPermission=kind)
        return option if valid else None

    async def handle_approval(self, message):
        method = message["method"]
        params = message.get("params") or {}
        same_thread = (
            params.get("threadId") == self.session
            or params.get("conversationId") == self.session
        )
        selected = None
        if self.prompting and same_thread:
            if method == "item/commandExecution/requestApproval":
                tool = {
                    "toolCallId": params.get("itemId"),
                    "title": params.get("command") or "Run command",
                    "kind": "commandExecution",
                    "rawInput": {
                        k: params[k]
                        for k in ("command", "cwd", "reason", "commandActions")
                        if params.get(k) is not None
                    },
                }
                options = [
                    {"optionId": "accept", "kind": "allow_once", "name": "Allow once"},
                    {"optionId": "decline", "kind": "reject_once", "name": "Reject once"},
                ]
            elif method == "item/fileChange/requestApproval":
                tool = {
                    "toolCallId": params.get("itemId"),
                    "title": "Apply file changes",
                    "kind": "fileChange",
                    "rawInput": {
                        k: params[k]
                        for k in ("grantRoot", "reason")
                        if params.get(k) is not None
                    },
                }
                options = [
                    {"optionId": "accept", "kind": "allow_once", "name": "Allow once"},
                    {"optionId": "decline", "kind": "reject_once", "name": "Reject once"},
                ]
            elif method == "item/permissions/requestApproval":
                tool = {
                    "toolCallId": params.get("itemId"),
                    "title": "Request additional permissions",
                    "kind": "permissions",
                    "rawInput": {
                        k: params[k]
                        for k in ("cwd", "permissions", "reason")
                        if params.get(k) is not None
                    },
                }
                options = [
                    {"optionId": "allow_once", "kind": "allow_once", "name": "Grant for turn"},
                    {"optionId": "reject_once", "kind": "reject_once", "name": "Decline"},
                ]
            else:
                # Legacy v1 execCommandApproval / applyPatchApproval.
                is_exec = method == "execCommandApproval"
                tool = {
                    "toolCallId": params.get("callId"),
                    "title": "Run command" if is_exec else "Apply file changes",
                    "kind": "commandExecution" if is_exec else "fileChange",
                    "rawInput": {
                        k: params[k]
                        for k in ("command", "cwd", "fileChanges", "grantRoot", "reason")
                        if params.get(k) is not None
                    },
                }
                options = [
                    {"optionId": "approved", "kind": "allow_once", "name": "Allow once"},
                    {"optionId": "denied", "kind": "reject_once", "name": "Reject once"},
                ]
            selected = await self.await_decision(tool, options)

        if method == "item/permissions/requestApproval":
            granted = params.get("permissions", {}) if selected == "allow_once" else {}
            result = {"permissions": granted, "scope": "turn"}
        elif method in ("execCommandApproval", "applyPatchApproval"):
            result = {"decision": selected or "abort"}
        else:
            result = {"decision": selected or "cancel"}

        with control(self.job):
            self.check_stop()
            self.write(id=message["id"], result=result)
        await self.drain()

    def handle_notification(self, message):
        if not self.prompting:
            return
        method = message["method"]
        params = message.get("params") or {}
        if params.get("threadId") != self.session:
            return
        if method == "turn/started":
            turn = params.get("turn") or {}
            if self.turn_id is None and isinstance(turn.get("id"), str):
                self.turn_id = turn["id"]
            return
        if method == "item/agentMessage/delta":
            if self.turn_id is not None and params.get("turnId") != self.turn_id:
                return
            delta = params.get("delta")
            if isinstance(delta, str) and delta:
                item_id = params.get("itemId")
                if item_id is not None:
                    self.saw_delta_items.add(item_id)
                self.output.write(delta)
                self.output.flush()
            return
        if method == "item/completed":
            if self.turn_id is not None and params.get("turnId") != self.turn_id:
                return
            item = params.get("item") or {}
            if item.get("type") == "agentMessage" and item.get("id") not in self.saw_delta_items:
                text = item.get("text")
                if isinstance(text, str) and text:
                    self.output.write(text)
                    self.output.flush()
            return
        if method == "error":
            if self.turn_id is not None and params.get("turnId") != self.turn_id:
                return
            if params.get("willRetry") is False:
                err = params.get("error") or {}
                if isinstance(err.get("message"), str) and err["message"]:
                    self.last_turn_error = err["message"]
            return
        if method == "turn/completed":
            turn = params.get("turn") or {}
            if self.turn_id is None or turn.get("id") == self.turn_id:
                self.turn_done = turn

    async def dispatch_incoming(self, message):
        if "id" in message:
            if message["method"] in APPROVAL_METHODS:
                await self.handle_approval(message)
            else:
                await self.send(
                    id=message["id"],
                    error={"code": -32601, "message": "Unsupported client method"},
                )
        else:
            self.handle_notification(message)

    async def request_rpc(self, method, **params):
        self.check_stop()
        self.sequence += 1
        target_id = self.sequence
        await self.send(id=target_id, method=method, params=params)
        while True:
            message = await self.read_message(method)
            if "method" not in message:
                if message.get("id") != target_id:
                    continue
                if "error" in message:
                    error = message["error"]
                    raise RuntimeError(f"{method}: {error.get('code')} {error.get('message')}")
                return message["result"]
            await self.dispatch_incoming(message)

    async def validate_requested_options(self, requested):
        if not requested:
            return
        models = []
        cursor = None
        seen = set()
        while True:
            params = {"limit": 100}
            if cursor is not None:
                params["cursor"] = cursor
            page = await self.request_rpc("model/list", **params)
            models.extend(page.get("data") or [])
            cursor = page.get("nextCursor")
            if not cursor or cursor in seen:
                break
            seen.add(cursor)
        target = None
        if "model" in requested:
            want = requested["model"]
            target = next(
                (m for m in models if m.get("id") == want or m.get("model") == want),
                None,
            )
            if target is None:
                available = [m.get("id") or m.get("model") for m in models if m.get("id") or m.get("model")]
                raise ValueError(f"Agent does not offer model={want}. Available: {', '.join(available)}.")
        if "thought_level" in requested:
            want_effort = requested["thought_level"]
            model_entry = target or next((m for m in models if m.get("isDefault")), None) or (models[0] if models else None)
            if model_entry is not None:
                efforts = [
                    e["reasoningEffort"]
                    for e in (model_entry.get("supportedReasoningEfforts") or [])
                    if isinstance(e, dict) and isinstance(e.get("reasoningEffort"), str)
                ]
                if efforts and want_effort not in efforts:
                    raise ValueError(
                        f"Agent does not offer thought_level={want_effort}. Available: {', '.join(efforts)}."
                    )

    async def exchange(self):
        self.update("running")
        try:
            await self.request_rpc(
                "initialize",
                clientInfo={
                    "name": "palboo",
                    "version": os.environ.get("PALBOO_AGENT_CLIENT_VERSION", "0.0.0"),
                },
                capabilities={"experimentalApi": False},
            )
        except ConnectionError:
            await asyncio.wait({self.stderr_reader}, timeout=0.1)
            if self.startup_auth_issue:
                raise RuntimeError(
                    "Agent disconnected during initialize and reported an authentication "
                    "problem. Check the agent's sign-in status."
                ) from None
            raise
        finally:
            self.initializing = False

        await self.send(method="initialized")

        requested = self.request.get("sessionOptions") or {}
        await self.validate_requested_options(requested)

        thread_params = {"cwd": self.record["cwd"]}
        if "model" in requested:
            thread_params["model"] = requested["model"]
        if self.session:
            result = await self.request_rpc("thread/resume", threadId=self.session, **thread_params)
        else:
            result = await self.request_rpc("thread/start", **thread_params)
            thread = result.get("thread") or {}
            self.session = thread.get("id")
            if not isinstance(self.session, str) or not self.session:
                raise ValueError("Agent returned no thread ID.")
            self.update("running", session=self.session)

        selected = {}
        if isinstance(result.get("model"), str) and result["model"]:
            selected["model"] = result["model"]
        if "thought_level" in requested:
            selected["thought_level"] = requested["thought_level"]
        elif isinstance(result.get("reasoningEffort"), str) and result["reasoningEffort"]:
            selected["thought_level"] = result["reasoningEffort"]
        if "model" in requested and selected.get("model") and selected["model"] != requested["model"]:
            raise ValueError(f"Agent did not confirm model={requested['model']}.")
        if selected:
            self.update("running", sessionOptions=selected)

        turn_params = {
            "threadId": self.session,
            "input": [{"type": "text", "text": self.request["prompt"]}],
            "cwd": self.record["cwd"],
        }
        if "model" in requested:
            turn_params["model"] = requested["model"]
        if "thought_level" in requested:
            turn_params["effort"] = requested["thought_level"]

        answer = self.job / "answer.txt"
        with answer.open("x", encoding="utf-8") as self.output:
            self.prompting = True
            started = await self.request_rpc("turn/start", **turn_params)
            turn = started.get("turn") or {}
            if isinstance(turn.get("id"), str) and turn["id"]:
                self.turn_id = turn["id"]
            if turn.get("status") in ("completed", "failed", "interrupted"):
                self.turn_done = turn
            while self.turn_done is None:
                message = await self.read_message("turn/start")
                if "method" in message:
                    await self.dispatch_incoming(message)
            self.prompting = False

        status = self.turn_done.get("status")
        if status == "interrupted":
            raise Cancelled()
        if status == "failed":
            err = (self.turn_done.get("error") or {}).get("message") or self.last_turn_error or "Turn failed."
            raise RuntimeError(f"Codex turn failed: {err}")
        if status != "completed":
            raise RuntimeError(f"Agent ended with {status}. Partial output retained.")
        if not answer.stat().st_size:
            detail = " after permission was declined" if self.record.get("lastPermission") == "reject_once" else ""
            raise RuntimeError(f"Agent ended without returning answer text{detail}.")
