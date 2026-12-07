"""Dispatch, resume and inspect external agent turns from their originating Codex chat."""

import argparse
from contextlib import ExitStack, nullcontext
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from jobs import ACTIVE, TERMINAL, adapter, control, directory_events, identifier, lease, load, record_terminal, save, state, targets, thread_root


def submit(root, args, *, model=None, effort=None):
    prompt = sys.stdin.read()
    if not prompt.strip():
        raise ValueError("Supply the task on stdin.")
    job_id = identifier(args.request_id)
    job = root / job_id
    follow = identifier(args.follow) if args.follow is not None else None
    parent = state(root / follow) if follow else None
    if parent and not parent.get("session"):
        raise ValueError("The previous turn has no resumable session.")
    agent = parent["agent"] if parent else args.agent
    # A follow resolves its adapter from the original job, never from user input.
    policy = json.loads(os.environ.pop("PALBOO_LOCAL_AGENT_POLICY", "true"))
    if policy is not True and not (isinstance(policy, dict) and policy.get(agent) is True):
        raise ValueError(f"{agent}: Agent 委派已停用。")
    cwd = parent["cwd"] if parent else str(Path.cwd().resolve())
    conversation = parent["conversation"] if parent else job_id
    options = {}
    if follow:
        try:
            options = load(root / follow / "request.json").get("sessionOptions", {})
        except FileNotFoundError:
            # A recovered legacy session can have its state and vendor ID without the request.
            pass
    options.update((key, value) for key, value in (("model", model), ("thought_level", effort))
                   if value is not None)
    locks = root / "locks"
    locks.mkdir(exist_ok=True)

    def existing():
        req = load(job / "request.json")
        record = state(job)
        stored_follow = identifier(req["follow"]) if req["follow"] is not None else None
        if (req["prompt"], stored_follow, record["agent"], record["cwd"], req.get("sessionOptions", {})) != (
            prompt, follow, agent, cwd, options
        ):
            raise ValueError("Request ID already belongs to a different task.")
        return record

    if job.exists():
        return existing()
    with ExitStack() as worker_leases:
        # Serialize publication within this Codex chat. Only the two worker leases survive it.
        with control(locks):
            if job.exists():
                return existing()
            guard = lease(locks / conversation)
            if not guard:
                raise ValueError("This agent conversation already has a turn in progress.")
            worker_leases.enter_context(guard)
            command = adapter(agent)
            stage = Path(tempfile.mkdtemp(dir=root, prefix=".staging-"))
            try:
                record = dict(job=job_id, agent=agent, cwd=cwd, conversation=conversation,
                              session=parent["session"] if parent else None, status="starting", created=time.time())
                save(stage / "request.json", dict(prompt=prompt, command=command, follow=follow,
                                                 timeout=args.timeout, sessionOptions=options))
                save(stage / "state.json", record)
                worker = worker_leases.enter_context(lease(stage / "worker.lock"))
                stage.rename(job)
            finally:
                if stage.exists():
                    shutil.rmtree(stage)
        try:
            subprocess.Popen(
                [sys.executable, "-B", __file__, "_worker", job_id,
                 str(guard.fileno()), str(worker.fileno())],
                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                start_new_session=True, pass_fds=(guard.fileno(), worker.fileno()),
            )
        except OSError as exc:
            with control(job):
                record_terminal(job, record, "failed", str(exc))
    return record


def worker_main(job, locks):
    import asyncio
    from acp import Cancelled, Turn

    record = load(job / "state.json")
    expected = [job.parent / "locks" / record["conversation"], job / "worker.lock"]
    if record["status"] != "starting" or not all(
        os.path.samestat(os.fstat(fd), path.stat()) for fd, path in zip(locks, expected)
    ):
        raise ValueError("Worker is missing its original turn leases.")
    turn = Turn(job, load(job / "request.json"), record, locks)
    def cancel(_sig, _frame):
        (job / "cancel").touch()
    signal.signal(signal.SIGTERM, cancel)
    signal.signal(signal.SIGINT, cancel)
    status, error = "completed", None
    try:
        asyncio.run(turn.run())
    except Cancelled:
        status = "cancelled"
    except Exception as exc:
        status, error = "failed", f"{type(exc).__name__}: {exc}"
    # Serialize the terminal rename with cancel, including the vendor teardown window.
    with control(job):
        record_terminal(job, record, status, error)


def chat_can_review():
    # Read the calling tool's profile each time. A detached worker's environment is stale.
    return os.environ.get("CODEX_PERMISSION_PROFILE") == ":danger-full-access"


def inspect(job, seconds):
    end = time.monotonic() + seconds
    with directory_events(job) if seconds else nullcontext(None) as events:
        while True:
            record = state(job)
            if record["status"] == "permission":
                decision = job / ("decision-" + record["permission"]["token"])
                if decision.exists() or (job / "cancel").exists():
                    record.pop("permission")
                    record["status"] = "running"
                else:
                    record["permission"]["reviewBy"] = "origin-chat" if chat_can_review() else "user"
            pending_choice = record["status"] == "permission"
            if record["status"] in TERMINAL or pending_choice or time.monotonic() >= end:
                if record["status"] in TERMINAL and (job / "answer.txt").exists():
                    with (job / "answer.txt").open(encoding="utf-8", newline="") as answer:
                        record["answer"] = answer.read()
                return record
            # Also probe the lease periodically if a worker exits without a final rename.
            timeout = min(0.35, max(0, end - time.monotonic()))
            if events is None:
                time.sleep(timeout)
            else:
                events.control(None, 1, timeout)


def cli():
    os.umask(0o077)
    parser = argparse.ArgumentParser(prog="palboo agent", description=__doc__)
    cmds = parser.add_subparsers(dest="action", required=True)
    for name in ("start", "follow"):
        p = cmds.add_parser(name)
        p.add_argument("follow" if name == "follow" else "agent")
        p.add_argument("--request-id", required=True, help="fresh UUID; reuse for retries of this turn")
        p.add_argument("--timeout", default=1800, type=int)
        p.add_argument("--model", help="ACP session model value ID")
        p.add_argument("--effort", help="ACP session thought_level value ID")
        p.set_defaults(**({"agent": None} if name == "follow" else {"follow": None}))
    for name in ("status", "wait", "cancel", "decide", "_worker"):
        p = cmds.add_parser(name)
        p.add_argument("job")
        if name == "_worker":
            p.add_argument("leases", type=int, nargs=2, help=argparse.SUPPRESS)
        if name == "wait":
            p.add_argument("--seconds", type=int, default=30)
        if name == "decide":
            p.add_argument("token")
            p.add_argument("option")
            p.add_argument("--from-chat", action="store_true",
                           help="the full-access originating chat reviewed this in-scope action")
    cmds.add_parser("list")
    cmds.add_parser("targets", help="list local ACP adapters without starting an agent")
    args = parser.parse_args()
    if args.action == "targets":
        return targets()
    root = thread_root()
    if args.action in ("start", "follow"):
        if not 1 <= args.timeout <= 86400:
            raise ValueError("Timeout must be between 1 and 86400 seconds.")
        return submit(root, args, model=args.model, effort=args.effort)
    if args.action == "list":
        rows = (state(p.parent) for p in root.glob("*/state.json") if not p.parent.name.startswith("."))
        return sorted(({k: v for k, v in row.items() if k != "permission"} for row in rows),
                      key=lambda row: row["created"], reverse=True)
    job = root / identifier(args.job)
    if args.action == "_worker":
        worker_main(job, args.leases)
        return
    if args.action in ("status", "wait"):
        return inspect(job, min(60, max(0, getattr(args, "seconds", 0))))
    if args.action == "cancel":
        with control(job):
            if state(job, control_held=True)["status"] in ACTIVE:
                (job / "cancel").touch()
        return inspect(job, 0)
    with control(job):
        permission = state(job, control_held=True).get("permission", {})
        if (job / "cancel").exists() or permission.get("token") != args.token:
            raise ValueError("Permission expired or task was cancelled.")
        if args.option not in [o["optionId"] for o in permission["options"]]:
            raise ValueError("Permission option is unavailable.")
        if args.from_chat and not chat_can_review():
            raise ValueError("The current Codex chat cannot approve this action on the user's behalf.")
        with tempfile.NamedTemporaryFile(dir=job, mode="w") as tmp:
            json.dump(args.option, tmp)
            tmp.flush()
            os.link(tmp.name, job / ("decision-" + args.token))
    return {"job": job.name, "decisionRecorded": True}


if __name__ == "__main__":
    try:
        result = cli()
        if result is not None:
            print(json.dumps(result, ensure_ascii=False))
    except (ValueError, OSError, KeyError) as error:
        print(json.dumps({"error": str(error)}, ensure_ascii=False), file=sys.stderr)
        sys.exit(1)
