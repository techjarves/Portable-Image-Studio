#!/usr/bin/env bash
# Portable Image Studio for Linux. Run: bash linux.sh
# Use "bash linux.sh --setup" to check and repair the installed files,
# or "bash linux.sh --speed-test" to time every downloaded model.

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [[ "$(uname -s)" != "Linux" ]]; then
  echo "This launcher is for Linux. On macOS run: bash mac.sh" >&2
  exit 1
fi
exec bash "$ROOT/setup/setup.sh" launch "$@"
