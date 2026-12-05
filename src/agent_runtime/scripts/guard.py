"""Own one vendor process group while its ACP worker is alive. No protocol proxy."""

from contextlib import closing
import os
import select
import signal
import subprocess
import sys
import time


def wait_for_exit(child, lifetime):
    if hasattr(select, "kqueue"):
        with closing(select.kqueue()) as events:
            try:
                events.control([
                    select.kevent(lifetime, filter=select.KQ_FILTER_READ, flags=select.KQ_EV_ADD),
                    select.kevent(child.pid, filter=select.KQ_FILTER_PROC, flags=select.KQ_EV_ADD,
                                  fflags=select.KQ_NOTE_EXIT),
                ], 0, 0)
            except ProcessLookupError:
                return
            if child.poll() is None:
                events.control(None, 1, None)
        return
    while child.poll() is None:
        readable, _, _ = select.select([lifetime], [], [], 0.25)
        if readable:
            break


def supervise(lifetime, argv):
    # Only the worker holds the writing end of this pipe. EOF also covers SIGKILL.
    child = subprocess.Popen(argv, start_new_session=True, close_fds=True)
    os.close(0)
    os.close(1)
    try:
        wait_for_exit(child, lifetime)
        child.poll()
    finally:
        # The vendor can finish before a tool it spawned. Reap the whole owned group.
        for sig in (signal.SIGTERM, signal.SIGKILL):
            try:
                os.killpg(child.pid, sig)
            except ProcessLookupError:
                break
            if sig == signal.SIGTERM:
                time.sleep(0.25)
        child.wait()
    return child.returncode


if __name__ == "__main__":
    sys.exit(supervise(int(sys.argv[1]), sys.argv[2:]))
