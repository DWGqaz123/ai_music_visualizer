#!/bin/zsh
# Sequential MVSEP jobs for one song (non-premium: 1 concurrent job, flac16 max).
set -u
S=${1:-stop-this-flame}
run() { echo "=== $* ==="; uv run python -u mvsep.py run $S "$@" --format flac16 2>&1 | grep -vE "^\s+[0-9]+s " || true; }
run 40  vocals   --opt1 81
run 44  drums    --opt1 6
run 41  bass     --opt1 5
run 37  drumsep  --opt1 7 --opt2 0
echo "=== batch done ==="
