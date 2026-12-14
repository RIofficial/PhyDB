#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
args=(--linux AppImage --x64 --publish never)
if [[ $# -gt 0 ]]; then
  electron_dist=$(realpath "$1")
  [[ -x "$electron_dist/electron" ]] || {
    printf '%s\n' 'Pass a directory containing the unpacked Electron executable.' >&2
    exit 1
  }
  args+=("--config.electronDist=$electron_dist")
fi
npm run build
./node_modules/.bin/electron-builder "${args[@]}"
bash scripts/package-deb.sh release
