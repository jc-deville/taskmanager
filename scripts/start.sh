#!/usr/bin/env bash
# Starts the Task Manager server (Linux / WSL). Safe to call from systemd, tmux or a terminal.
set -euo pipefail

cd "$(dirname "$0")/.."
export PATH="$HOME/.bun/bin:$HOME/.local/bin:$PATH"

command -v bun >/dev/null || { echo "bun is not installed in this environment. Install it from https://bun.sh" >&2; exit 1; }
if ! command -v claude >/dev/null; then
  echo "warning: the 'claude' command was not found; the board works but scans will fail until Claude Code is installed and signed in here." >&2
fi

# First run: ask for your own details (projects, role) once. Without a terminal, say how to do it.
if [ ! -f notes/profile.json ]; then
  if [ -t 0 ]; then bun scripts/setup.ts; else echo "First run: run 'bun scripts/setup.ts' in a terminal to set your projects and role." >&2; fi
fi

exec bun src/server.ts
