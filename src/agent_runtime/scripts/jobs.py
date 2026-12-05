"""Private turn records and single-writer leases for the Palboo delegation CLI."""

import fcntl
from contextlib import closing, contextmanager, nullcontext
import json
import os
import re
import select
import shutil
import tempfile
import uuid
from pathlib import Path

RUNTIME = Path(__file__).resolve().parent.parent
ACTIVE = {"starting", "running", "permission"}
TERMINAL = {"completed", "failed", "cancelled", "interrupted"}


def identifier(value):
    return str(uuid.UUID(value))


def thread_root():
    parent = os.environ.get("CODEX_THREAD_ID")
    if not parent:
        raise ValueError("Run inside the originating Codex chat (CODEX_THREAD_ID is required).")
    data = Path(os.environ.get("PALBOO_AGENT_DATA", "~/Library/Application Support/palboo/agent-delegation")).expanduser()
    root = data.resolve() / identifier(parent)
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    return root


def load(path):
    return json.loads(path.read_text(encoding="utf-8"))


def save(path, value):
    with tempfile.NamedTemporaryFile(dir=path.parent, mode="w", delete=False, encoding="utf-8") as tmp:
        try:
            json.dump(value, tmp, ensure_ascii=False)
            tmp.flush()
            os.fsync(tmp.fileno())
            os.replace(tmp.name, path)
        finally:
            Path(tmp.name).unlink(missing_ok=True)


def lease(path):
    handle = path.open("a")
    try:
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        handle.close()
        return None
    return handle


@contextmanager
def control(job):
    with (job / "control.lock").open("a") as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        yield


@contextmanager
def directory_events(job):
    """State is atomically renamed; cancellation and decisions create directory entries."""
    if not hasattr(select, "kqueue"):
        yield None
        return
    with closing(select.kqueue()) as queue:
        fd = os.open(job, os.O_RDONLY)
        try:
            event = select.kevent(fd, filter=select.KQ_FILTER_VNODE,
                                  flags=select.KQ_EV_ADD | select.KQ_EV_CLEAR,
                                  fflags=select.KQ_NOTE_WRITE)
            queue.control([event], 0, 0)
            yield queue
        finally:
            os.close(fd)


def record_terminal(job, record, status, error=None):
    """Caller holds control(job) across the decision and atomic terminal write."""
    record.pop("permission", None)
    record.pop("error", None)
    if (job / "cancel").exists():
        status = "cancelled"
    elif error is not None:
        record["error"] = error
    record["status"] = status
    save(job / "state.json", record)


def state(job, *, control_held=False):
    record = load(job / "state.json")
    if record["status"] in ACTIVE:
        handle = lease(job / "worker.lock")
        if handle:
            with handle, (nullcontext() if control_held else control(job)):
                record = load(job / "state.json")
                if record["status"] in ACTIVE:
                    record_terminal(job, record, "interrupted", "Worker exited before recording completion.")
    return record


def adapter(agent):
    if not re.fullmatch(r"[a-z][a-z0-9-]{0,62}", agent):
        raise ValueError("Invalid adapter name.")
    path = Path.home() / ".config/palboo/agent-adapters" / (agent + ".json")
    if not os.path.lexists(path):
        path = RUNTIME / "adapters" / (agent + ".json")
    if not path.is_file():
        raise ValueError("Adapter file is unavailable.")
    spec = load(path)
    argv = spec.get("command") if isinstance(spec, dict) else None
    if not isinstance(argv, list) or not argv or not all(isinstance(v, str) and v and "\0" not in v for v in argv):
        raise ValueError("Adapter command must be a nonempty argument list.")
    # Finder may start Palboo with only the system PATH.
    paths = [*os.get_exec_path(), str(Path.home() / ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin"]
    search = os.pathsep.join(p for p in paths if os.path.isabs(p))
    if "/" in argv[0] and not os.path.isabs(argv[0]):
        raise ValueError("Adapter executable must be an installed command or absolute path.")
    program = shutil.which(argv[0], path=search)
    if not program or not Path(program).is_file():
        raise FileNotFoundError(f"{agent}: executable not found ({argv[0]}).")
    return [program, *argv[1:]]


def targets():
    """List routing identities without loading vendor code or creating a job."""
    custom = Path.home() / ".config/palboo/agent-adapters"
    names = {p.stem for folder in (RUNTIME / "adapters", custom) for p in folder.glob("*.json")}
    rows = []
    for name in sorted(names):
        try:
            adapter(name)
            available = True
        except FileNotFoundError:
            available = False
        except (ValueError, OSError):
            continue
        label = {"antigravity": "Antigravity", "grok": "Grok"}.get(name, name)
        rows.append(dict(id=name, name=label, available=available))
    return rows


if __name__ == "__main__":
    print(json.dumps(targets()))
