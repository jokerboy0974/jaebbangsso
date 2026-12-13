#!/usr/bin/env bash
set -euo pipefail
repo_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_dir"

if [[ -f "$repo_dir/edge-pi/camera.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$repo_dir/edge-pi/camera.env"
  set +a
fi

if [[ -n "${BREAD_PYTHON:-}" ]]; then
  pi_python="$BREAD_PYTHON"
elif [[ -x "$repo_dir/.venv-pi/bin/python" ]]; then
  pi_python="$repo_dir/.venv-pi/bin/python"
else
  pi_python="$(command -v python3)"
fi

exec "$pi_python" edge-pi/pusher.py "$@"
