#!/bin/sh
# [INPUT]: Current Codex chat, one run's progress command and installed Palboo executable.
# [OUTPUT]: The scoped Palboo CLI result and exit status.
# [POS]: On-demand entry shared by packaged and source installations.
# [PROTOCOL]: Keep the skill and module map in sync.
set -eu
: "${CODEX_THREAD_ID:?Palboo progress requires the current Codex chat}"
case "${1:-}" in
  progress|progress-status|progress-goal) ;;
  *) echo 'Expected progress-goal, progress or progress-status.' >&2; exit 2 ;;
esac

if [ -n "${PALBOO_BIN:-}" ]; then
  cli=$PALBOO_BIN
elif [ -x /Applications/Palboo.app/Contents/MacOS/palboo ]; then
  cli=/Applications/Palboo.app/Contents/MacOS/palboo
elif command -v palboo >/dev/null 2>&1; then
  cli=$(command -v palboo)
else
  cli=$HOME/.local/bin/palboo
fi

if [ ! -x "$cli" ]; then
  echo 'Palboo CLI unavailable. Set PALBOO_BIN to the installed executable.' >&2
  exit 1
fi
if [ "$1" = progress-goal ]; then
  exec "$cli" config progress-goal
fi
exec "$cli" config progress "$@" --local-only --active-only
