#!/usr/bin/env bash
# Portable Image Studio for macOS. Run: bash mac.sh
# Use "bash mac.sh --setup" to check and repair the installed files,
# or "bash mac.sh --speed-test" to time every downloaded model.

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "This launcher is for macOS. On Linux run: bash linux.sh" >&2
  exit 1
fi
exec bash "$ROOT/setup/setup.sh" launch "$@"
