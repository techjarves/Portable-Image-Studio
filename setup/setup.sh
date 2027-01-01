#!/usr/bin/env bash
# Setup and launch for macOS and Linux. mac.sh and linux.sh call this file.
#   setup.sh                      install or repair the portable runtime
#   setup.sh launch [--setup]     set up when needed, then start the app
# Works with bash 3.2 and on drives without symlinks. See docs/CONTRACT.md.

set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)" || exit 1
VERSIONS="$ROOT/setup/versions.json"
PATH="$PATH:/usr/sbin:/sbin"
unset PIS_RUNTIME_DIR

case "$(uname -s)" in
  Darwin) OS=mac ;;
  Linux) OS=linux ;;
  *) echo "This script supports macOS and Linux. On Windows use the Windows launcher." >&2; exit 1 ;;
esac

STORE="$ROOT/runtime/$OS" # where files are installed
RUN="$STORE"              # where programs start; differs only when the drive cannot run programs
WORK="$STORE/tmp"
REPAIR=0        # 1 with --setup: test everything again
INCOMPLETE=0    # 1 when a download failed and something older is used instead
STALE_ENGINE="" # version of an older engine that is still in use
ENGINES=""      # engines that started on this computer, fastest first
GPU=""
SHOW_PAGE=0     # 1 to show the progress in the browser, as soon as Node.js is installed
MAY_WAIT=1      # 0 when an installed version can start instead of waiting for Try again
PAGE=""         # process id of the setup page
STEPS="$WORK/steps"
PROBLEM=""      # the last warning, shown on the page when setup stops

# The page shows the steps, so this window only repeats problems.
say()  { page_runs || echo "  $1"; }
warn() { PROBLEM="$1"; echo "  ! $1" >&2; }

# ── Setup page in the browser ───────────────────────────────────────────────

page_runs() { [[ -n "$PAGE" ]] && kill -0 "$PAGE" 2>/dev/null; }

# tell <word> [values]: tells the page about a step. docs/CONTRACT.md lists them.
tell() {
  [[ -n "$PAGE" ]] || return 0
  local IFS=$'\t'
  printf '%s\n' "$*" >> "$STEPS"
}

start_page() {
  [[ $SHOW_PAGE -eq 1 && -z "$PAGE" ]] || return 0
  rm -f "$STEPS.answer"
  : > "$STEPS" || return 0
  PIS_OS="$OS" "$RUN/node/bin/node" "$ROOT/app/server/setup.mjs" "$STEPS" "$$" < /dev/null &
  PAGE=$!
}

# The page ends by itself after this, and the app takes over its address.
stop_page() {
  [[ -n "$PAGE" ]] || return 0
  tell end
  wait "$PAGE" 2>/dev/null
  PAGE=""
}

# Waits for the Try again button. Fails when nobody has the page open.
wait_for_retry() {
  [[ $MAY_WAIT -eq 1 ]] || return 1
  tell failed "$PROBLEM"
  while page_runs; do
    if [[ -s "$STEPS.answer" ]]; then
      rm -f "$STEPS.answer"
      tell retry
      return 0
    fi
    sleep 1
  done
  return 1
}

# The only place that deletes folders. It refuses anything outside the runtime folders.
discard() {
  local target
  for target in "$@"; do
    case "$target" in
      */../* | */..) warn "Refusing to delete $target"; return 1 ;;
      "$ROOT/runtime/$OS"/?* | "$RUN"/?*) rm -rf -- "${target:?}" ;;
      *) warn "Refusing to delete $target"; return 1 ;;
    esac
  done
}

# ── Reading JSON ────────────────────────────────────────────────────────────

# versions_get engine.linux.cuda.url
versions_get() {
  awk -v want="$1" '
    { gsub(/\r/, "") }
    /^[ \t]*"[^"]+"[ \t]*:/ {
      key = $0; sub(/^[ \t]*"/, "", key); sub(/".*/, "", key)
      value = $0; sub(/^[ \t]*"[^"]+"[ \t]*:[ \t]*/, "", value)
      if (value ~ /^[{]/) { depth++; names[depth] = key; next }
      path = ""
      for (i = 1; i <= depth; i++) path = path names[i] "."
      if (path key == want) { gsub(/^"|"?,?[ \t]*$/, "", value); print value; exit }
      next
    }
    /^[ \t]*[}]/ { depth-- }
  ' "$VERSIONS"
}

# state_get <key>: a simple value from setup.json, which write_state writes on one line
state_get() {
  sed -n 's/.*"'"$1"'":"\{0,1\}\([^",}]*\).*/\1/p' "$RUN/setup.json" 2>/dev/null | head -n 1
}

# ── Computer checks ─────────────────────────────────────────────────────────

version_at_least() {
  awk -v have="$1" -v need="$2" 'BEGIN {
    split(have, h, "."); split(need, n, ".")
    for (i = 1; i <= 3; i++) { if (h[i] + 0 > n[i] + 0) exit 0; if (h[i] + 0 < n[i] + 0) exit 1 }
    exit 0
  }'
}

check_computer() {
  local version
  if [[ "$OS" == mac ]]; then
    # uname reports x86_64 inside Rosetta, so ask the hardware.
    if [[ "$(uname -m)" != arm64 && "$(sysctl -in hw.optional.arm64 2>/dev/null)" != 1 ]]; then
      warn "This app needs a Mac with Apple Silicon (M1 or newer). Intel Macs are not supported."
      return 1
    fi
    version="$(sw_vers -productVersion)"
    if ! version_at_least "$version" 26; then
      warn "This app needs macOS 26 or newer. This Mac has macOS $version. Update it in System Settings > General > Software Update."
      return 1
    fi
    return 0
  fi

  if [[ "$(uname -m)" != x86_64 ]]; then
    warn "This app needs a 64-bit Intel or AMD computer (x86_64). This one is $(uname -m)."
    return 1
  fi
  version="$(getconf GNU_LIBC_VERSION 2>/dev/null | awk '{ print $2 }')"
  if [[ -z "$version" ]]; then
    warn "This Linux system does not use glibc. Use Ubuntu 24.04, Debian 13, Fedora 40, Arch or newer."
    return 1
  fi
  if ! version_at_least "$version" 2.38; then
    warn "This Linux system is too old (glibc $version, 2.38 needed). Use Ubuntu 24.04, Debian 13, Fedora 40, Arch or newer."
    return 1
  fi
}

# nvidia, other (AMD or Intel), none or apple
detect_gpu() {
  local device vendor class found=none
  if [[ "$OS" == mac ]]; then echo apple; return; fi
  if [[ -e /proc/driver/nvidia/version || -e /usr/lib/wsl/lib/libcuda.so.1 ]]; then echo nvidia; return; fi
  for device in /sys/bus/pci/devices/*; do
    class=""; vendor=""
    { read -r class < "$device/class"; read -r vendor < "$device/vendor"; } 2>/dev/null
    case "$class" in 0x03*) ;; *) continue ;; esac
    case "$vendor" in
      0x10de) echo nvidia; return ;;
      0x1002 | 0x8086) found=other ;;
    esac
  done
  echo "$found"
}

find_library() {
  local found
  found="$(ldconfig -p 2>/dev/null | awk -v name="$1" '$1 == name && /x86-64/ && !path { path = $NF } END { print path }')"
  [[ -n "$found" ]] || found="$(find /lib /lib64 /usr/lib /usr/lib64 -name "$1" 2>/dev/null | head -n 1)"
  [[ -n "$found" ]] && echo "$found"
}

# install_hint <Ubuntu/Debian packages> <Fedora packages> <Arch packages>
install_hint() {
  local ids
  ids=" $(sed -n 's/^ID\(_LIKE\)\{0,1\}=//p' /etc/os-release 2>/dev/null | tr -d '"' | tr '\n' ' ') "
  case "$ids" in
    *" ubuntu "* | *" debian "*) say "Install it with: sudo apt update && sudo apt install $1" ;;
    *" fedora "* | *" rhel "*) say "Install it with: sudo dnf install $2" ;;
    *" arch "*) say "Install it with: sudo pacman -S $3" ;;
    *) say "Install it with your package manager. Ubuntu/Debian: $1. Fedora: $2. Arch: $3." ;;
  esac
}

check_linux_libraries() {
  local library
  library="$(find_library libstdc++.so.6)"
  if [[ -z "$library" ]]; then
    warn "The C++ library (libstdc++.so.6) is missing."
    install_hint libstdc++6 libstdc++ gcc-libs
    return 1
  fi
  if ! grep -aq 'GLIBCXX_3\.4\.32' "$library"; then
    warn "The C++ library on this system is too old (GLIBCXX_3.4.32 needed). Use Ubuntu 24.04, Debian 13, Fedora 40, Arch or newer."
    return 1
  fi
  if [[ -z "$(find_library libatomic.so.1)" ]]; then
    warn "A library that Node.js needs (libatomic.so.1) is missing."
    install_hint "libatomic1 libgomp1" "libatomic libgomp" gcc-libs
    return 1
  fi
  if [[ -z "$(find_library libgomp.so.1)" ]]; then
    warn "The OpenMP library (libgomp.so.1) is missing."
    install_hint libgomp1 libgomp gcc-libs
    return 1
  fi
}

# ── Drives that cannot run programs ─────────────────────────────────────────

can_run_from() {
  local probe="$1/node/bin/node" result=1
  if [[ -f "$probe" ]]; then
    [[ -x "$probe" ]] || chmod +x "$probe" 2>/dev/null
    [[ -x "$probe" ]] # also false on a noexec drive
    return
  fi
  probe="$1/exec-test"
  { printf '#!/bin/sh\nexit 0\n' > "$probe"; } 2>/dev/null || return 0 # not writable; setup reports that
  chmod +x "$probe" 2>/dev/null
  "$probe" >/dev/null 2>&1 && result=0
  rm -f "$probe"
  return $result
}

choose_run_folder() {
  local cache answer=""
  [[ "$OS" == linux ]] || return 0
  if ! mkdir -p "$STORE" 2>/dev/null; then
    warn "Cannot write to this folder: $ROOT"
    return 1
  fi
  can_run_from "$STORE" && return 0

  cache="${XDG_CACHE_HOME:-$HOME/.cache}/portable-image-studio"
  if [[ ! -d "$cache/node" ]]; then
    say "This drive is mounted so that programs cannot run from it (noexec)."
    say "The app can copy its engine to this computer and run it from there:"
    say "  $cache"
    say "It can use a few GB. Models and images stay on the drive. You can delete that folder at any time."
    if [[ ! -t 0 ]]; then
      warn "Run this in a terminal to answer, or remount the drive with: sudo mount -o remount,exec <drive>"
      return 1
    fi
    read -r -p "  Copy it to this computer? [y/N] " answer
    case "$answer" in
      y | Y | yes | YES | Yes) ;;
      *)
        say "Nothing was copied. You can also remount the drive with: sudo mount -o remount,exec <drive>"
        return 1
        ;;
    esac
  fi
  if ! mkdir -p "$cache"; then
    warn "Cannot create $cache"
    return 1
  fi
  RUN="$cache"
  export PIS_RUNTIME_DIR="$RUN"
}

# Copy a folder from the drive to the run folder. Does nothing when both are the same.
copy_to_run_folder() {
  local from="$1" to="$RUN/$2"
  [[ "$RUN" == "$STORE" ]] && return 0
  discard "$to.new"
  if ! mkdir -p "$to.new" || ! cp -R "$from/." "$to.new/"; then
    discard "$to.new"
    warn "Could not copy files to $RUN. Check the free disk space."
    return 1
  fi
  chmod +x "$to.new/bin/node" "$to.new/sd-server" 2>/dev/null
  discard "$to" && mv "$to.new" "$to"
}

# ── Downloads ───────────────────────────────────────────────────────────────

file_size() { if [[ -f "$1" ]]; then wc -c < "$1" | tr -d ' '; else echo 0; fi; }

file_sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum < "$1"; else shasum -a 256 < "$1"; fi | awk '{ print $1 }'
}

# have_space <bytes>
have_space() {
  local free
  free="$(df -Pk "$STORE" 2>/dev/null | awk 'NR == 2 { print $4 }')"
  case "$free" in '' | *[!0-9]*) return 0 ;; esac
  if [[ "$free" -lt "$(($1 / 1024))" ]]; then
    warn "Not enough free space on this drive. About $(($1 / 1000000 + 1)) MB is needed."
    return 1
  fi
}

# download <name in versions.json> <file> <label>
download() {
  local url sha size file="$2" label="$3" part="$2.part" try=1 code before bad=0
  url="$(versions_get "$1.url")"
  sha="$(versions_get "$1.sha256")"
  size="$(versions_get "$1.size")"
  if [[ -z "$url" || -z "$sha" ]]; then
    warn "setup/versions.json has no download for $1."
    return 1
  fi
  if ! command -v curl >/dev/null 2>&1 && ! command -v wget >/dev/null 2>&1; then
    warn "A download tool is missing."
    install_hint curl curl curl
    return 1
  fi
  if [[ -n "$size" ]]; then label="$label ($((size / 1000000)) MB)"; fi
  # Setup stopped after this download and before it was unpacked, so check the file instead of getting it again.
  if [[ -f "$file" ]]; then mv -f "$file" "$part"; fi
  if [[ -s "$part" ]]; then say "Continuing download: $label"; else say "Downloading $label"; fi

  while [[ $try -le 5 ]]; do
    code=0
    before="$(file_size "$part")"
    if [[ -z "$size" || "$(file_size "$part")" -lt "$size" ]]; then
      if command -v curl >/dev/null 2>&1; then
        curl -fL "$(page_runs && echo -sS || echo '-#')" -C - --connect-timeout 20 --speed-limit 1000 --speed-time 60 -o "$part" "$url" || code=$?
      else
        wget -c --tries=1 --timeout=60 -O "$part" "$url" || code=$?
      fi
    fi
    # Without a known size, a finished .part makes the server refuse to resume, so an error
    # can still mean "complete".
    if [[ -s "$part" ]] && { [[ $code -eq 0 || -z "$size" ]] || [[ "$(file_size "$part")" -ge "$size" ]]; }; then
      if [[ "$(file_sha256 "$part")" == "$sha" ]]; then
        mv -f "$part" "$file"
        return
      fi
      if [[ $code -eq 0 || -n "$size" ]]; then
        rm -f "$part"
        bad=$((bad + 1))
        warn "The downloaded file is damaged (SHA-256 does not match)."
        [[ $bad -lt 2 ]] || return 1
        say "Downloading it again."
        tell note "The file was damaged. Downloading it again…"
        continue
      fi
    fi
    if command -v curl >/dev/null 2>&1; then
      case $code in
        5 | 6 | 7)
          if [[ $try -ge 2 ]]; then
            warn "Cannot reach the download server. Check the internet connection."
            return 1
          fi
          ;;
        22) [[ -n "$size" ]] || rm -f "$part" ;;
        33 | 36) # the server cannot continue this file; start over, but only once
          rm -f "$part"
          bad=$((bad + 1))
          if [[ $bad -ge 2 ]]; then break; fi
          ;;
        23) warn "Cannot write to this drive. Check the free space."; return 1 ;;
      esac
    elif [[ $code -eq 8 && -z "$size" ]]; then
      rm -f "$part"
    fi
    # A weak connection that still moves forward may try as often as it needs.
    if [[ "$(file_size "$part")" -gt $((before + 1000000)) ]]; then try=1; fi
    if [[ $try -lt 5 ]]; then
      say "The download stopped. Trying again ($((try + 1)) of 5)."
      tell note "The connection stopped. Trying again…"
      sleep $((try * 2))
    fi
    try=$((try + 1))
  done
  warn "The download failed. Run this again later to continue."
  return 1
}

is_online() {
  local url
  url="$(versions_get "node.$OS.url")"
  if [[ "$(state_get engine)" != "$(versions_get engine.version)" ]]; then
    url="$(versions_get "engine.$OS.$([[ "$OS" == mac ]] && echo metal || echo vulkan).url")"
  fi
  url="$(echo "$url" | cut -d/ -f1-3)/"
  if command -v curl >/dev/null 2>&1; then
    curl -sI -o /dev/null --connect-timeout 4 --max-time 8 "$url"
  else
    wget -q --spider --tries=1 --timeout=6 "$url"
  fi
}

# ── Installing files ────────────────────────────────────────────────────────

# Replace $STORE/<name> with a finished folder. The old one waits in tmp until the swap is done.
swap_in() {
  local from="$1" name="$2" old="$WORK/old-${2##*/}"
  discard "$old"
  mkdir -p "$(dirname "$STORE/$name")"
  if [[ -d "$STORE/$name" ]] && ! mv "$STORE/$name" "$old"; then
    warn "Could not replace $STORE/$name. Close the app if it is running and try again."
    return 1
  fi
  if ! mv "$from" "$STORE/$name"; then
    [[ -d "$old" ]] && mv "$old" "$STORE/$name"
    return 1
  fi
  discard "$old"
}

# Put back anything that an interrupted swap left in tmp, then clear old staging folders.
recover_work_folder() {
  local name target
  for name in node cuda vulkan cpu metal; do
    target="$STORE/engine/$name"
    [[ "$name" == node ]] && target="$STORE/node"
    if [[ -d "$WORK/old-$name" && ! -d "$target" ]]; then mv "$WORK/old-$name" "$target"; fi
    discard "$WORK/old-$name" "$WORK/$name-new"
  done
}

node_version() { "$1" --version 2>/dev/null | sed 's/^v//'; }

install_node() {
  local want url archive inner tested new="$WORK/node-new"
  want="$(versions_get node.version)"
  if [[ "$RUN" != "$STORE" && -f "$STORE/node/bin/node" ]] && ! cmp -s "$STORE/node/bin/node" "$RUN/node/bin/node"; then
    copy_to_run_folder "$STORE/node" node || return 1
  fi
  [[ "$(node_version "$RUN/node/bin/node")" == "$want" ]] && return 0

  url="$(versions_get "node.$OS.url")"
  archive="$WORK/${url##*/}"
  inner="${url##*/}"
  inner="${inner%.tar.*}/bin/node"
  if have_space 400000000 && download "node.$OS" "$archive" "Node.js $want"; then
    # Only bin/node is needed. The rest of the archive has symlinks that exFAT cannot store.
    if mkdir -p "$new/unpacked" "$new/node/bin" &&
      tar -xmf "$archive" -C "$new/unpacked" --no-same-owner "$inner" &&
      mv "$new/unpacked/$inner" "$new/node/bin/node"; then
      chmod +x "$new/node/bin/node" 2>/dev/null
      rm -f "$archive"
      if copy_to_run_folder "$new/node" node; then
        tested="$new/node/bin/node"
        [[ "$RUN" == "$STORE" ]] || tested="$RUN/node/bin/node"
        if [[ "$(node_version "$tested")" == "$want" ]]; then
          swap_in "$new/node" node
          return
        fi
        warn "Node.js does not start on this computer."
      fi
    else
      warn "Could not unpack Node.js. Check the free disk space."
      if [[ "$OS" == linux ]] && ! command -v xz >/dev/null 2>&1; then
        warn "The xz tool is missing."
        install_hint xz-utils xz xz
      fi
    fi
  fi

  # Keep using the older one when there is one.
  if [[ -f "$STORE/node/bin/node" ]] && copy_to_run_folder "$STORE/node" node &&
    [[ -n "$(node_version "$RUN/node/bin/node")" ]]; then
    INCOMPLETE=1
    return 0
  fi
  return 1
}

# ── Image engine ────────────────────────────────────────────────────────────

engine_label() {
  case "$1" in
    cuda) echo "NVIDIA (CUDA) engine" ;;
    vulkan) echo "Vulkan engine" ;;
    metal) echo "Apple Metal engine" ;;
    *) echo "CPU engine" ;;
  esac
}

# Start sd-server from this folder and look for the right kind of device.
engine_starts() {
  local id="$1" folder="$2"
  if [[ "$RUN" != "$STORE" ]]; then
    if [[ $REPAIR -eq 1 ]] || ! cmp -s "$folder/.version" "$RUN/engine/$id/.version"; then
      copy_to_run_folder "$folder" "engine/$id" || return 1
    fi
    folder="$RUN/engine/$id"
  fi
  [[ -f "$folder/sd-server" ]] || return 1
  [[ -x "$folder/sd-server" ]] || chmod +x "$folder/sd-server" 2>/dev/null
  "$RUN/node/bin/node" -e '
    const [folder, id] = process.argv.slice(1)
    const env = { ...process.env }
    if (process.platform === "linux") env.LD_LIBRARY_PATH = [folder, env.LD_LIBRARY_PATH].filter(Boolean).join(":")
    const result = require("node:child_process").spawnSync(folder + "/sd-server", ["--list-devices"], {
      cwd: folder, env, encoding: "utf8", timeout: 120000, killSignal: "SIGKILL", maxBuffer: 1e8,
    })
    const wanted = { cuda: /^\s*CUDA\d/i, vulkan: /^\s*Vulkan\d/i, metal: /^\s*(MTL|Metal)\d/i, cpu: /^\s*CPU\b/i }[id]
    const software = /llvmpipe|lavapipe|softpipe|swiftshader/i
    const found = (result.stdout || "").split("\n").some((line) => wanted.test(line) && !software.test(line))
    process.exit(result.status === 0 && found ? 0 : 1)
  ' "$folder" "$id" 2>/dev/null
}

# Try each ZIP tool until every file is really there. System tools cannot store links on some
# drives; the last one writes real copies instead.
extract_zip() {
  local zip="$1" to="$2" tool
  for tool in unzip bsdtar ditto node; do
    [[ "$tool" == node ]] || command -v "$tool" >/dev/null 2>&1 || continue
    discard "$to"
    mkdir -p "$to" || return 1
    case "$tool" in
      unzip) unzip -q -o "$zip" -d "$to" >/dev/null 2>&1 ;;
      bsdtar) bsdtar -xf "$zip" -C "$to" >/dev/null 2>&1 ;;
      ditto) ditto -x -k "$zip" "$to" >/dev/null 2>&1 ;;
      node) "$RUN/node/bin/node" "$ROOT/setup/unzip.mjs" "$zip" "$to" ;;
    esac
    "$RUN/node/bin/node" "$ROOT/setup/unzip.mjs" --check "$zip" "$to" && return 0
  done
  return 1
}

# Copy sd-server, its libraries and licenses into one flat folder. cp -L turns links into real files.
collect_engine_files() {
  local from="$1" to="$2" file
  while IFS= read -r -d '' file; do
    cp -L "$file" "$to/${file##*/}" || return 1
  done < <(find "$from" \( -type f -o -type l \) ! -name '._*' \( -name sd-server -o -name '*.dylib' \
    -o -name '*.metallib' -o -name '*.so' -o -name '*.so.*' -o -name '*.txt' \) -print0)
  [[ -f "$to/sd-server" ]] || return 1
  chmod +x "$to/sd-server" 2>/dev/null
  return 0
}

# Fall back to the installed engine after a failed update.
use_installed_engine() {
  local id="$1" have="$2" want="$3"
  INCOMPLETE=1
  [[ -n "$have" ]] && engine_starts "$id" "$STORE/engine/$id" || return 1
  say "Using the installed $(engine_label "$id")."
  [[ "$have" == "$want" ]] || STALE_ENGINE="$have"
}

# prepare_engine <id>: install or update it if needed. Succeeds when it starts on this computer.
prepare_engine() {
  local id="$1" want have dir="$STORE/engine/$1" new="$WORK/$1-new" key="engine.$OS.$1" label url archive size
  label="$(engine_label "$id")"
  want="$(versions_get engine.version)"
  have="$(cat "$dir/.version" 2>/dev/null)"

  if [[ -n "$have" ]] && [[ "$have" == "$want" || "$(cat "$dir/.skipped" 2>/dev/null)" == "$want" ]]; then
    tell test
    if engine_starts "$id" "$dir"; then
      say "The $label is ready."
      return 0
    fi
    # Installed but not usable here. Metal and CPU should always start, so those are repaired;
    # the others are downloaded again only with --setup.
    if [[ $REPAIR -eq 0 && "$id" != metal && "$id" != cpu ]]; then
      warn "The $label does not start on this computer."
      return 1
    fi
  fi

  url="$(versions_get "$key.url")"
  size="$(versions_get "$key.size")"
  archive="$WORK/${url##*/}"
  tell engine "$id"
  tell file "$archive.part" "$size"
  if ! have_space $((${size:-100000000} * 4)) || ! download "$key" "$archive" "$label"; then
    use_installed_engine "$id" "$have" "$want"
    return
  fi

  say "Unpacking and testing the $label. This can take a minute."
  tell install
  if ! mkdir -p "$new/files" || ! extract_zip "$archive" "$new/unpacked" ||
    ! collect_engine_files "$new/unpacked" "$new/files" || ! echo "$want" > "$new/files/.version"; then
    discard "$new"
    warn "Could not unpack the $label. Check the free disk space."
    use_installed_engine "$id" "$have" "$want"
    return
  fi
  rm -f "$archive"
  discard "$new/unpacked"

  tell test
  if engine_starts "$id" "$new/files"; then
    swap_in "$new/files" "engine/$id" || return 1
    say "The $label is ready."
    return 0
  fi
  if [[ -n "$have" && "$have" != "$want" ]] && engine_starts "$id" "$dir"; then
    warn "The new $label does not start here. Keeping the installed version."
    echo "$want" > "$dir/.skipped"
    discard "$new"
    return 0
  fi
  # Keep it: the drive may move to a computer where it works.
  swap_in "$new/files" "engine/$id"
  warn "The $label does not start on this computer."
  return 1
}

add_engine() {
  tell engine "$1"
  if prepare_engine "$1"; then
    ENGINES="$ENGINES $1"
    tell works
  else
    tell fails
  fi
}

has_cuda() { [[ -n "$(find_library libcuda.so.1)" || -e /usr/lib/wsl/lib/libcuda.so.1 ]]; }

# The engines that install_engines will try, for the page
planned_engines() {
  local plan=""
  if [[ "$GPU" == apple ]]; then echo metal; return; fi
  if [[ "$GPU" == nvidia ]] && has_cuda; then plan=cuda; fi
  if [[ "$GPU" != none && -n "$(find_library libvulkan.so.1)" ]]; then plan="$plan${plan:+,}vulkan"; fi
  echo "${plan:-cpu}"
}

add_vulkan() {
  if [[ -z "$(find_library libvulkan.so.1)" ]]; then
    warn "The Vulkan library (libvulkan.so.1) is missing, so the Vulkan engine is skipped."
    install_hint "libvulkan1 mesa-vulkan-drivers" "vulkan-loader mesa-vulkan-drivers" "vulkan-icd-loader"
    say "Then run: bash linux.sh --setup"
    return
  fi
  add_engine vulkan
}

install_engines() {
  ENGINES=""
  STALE_ENGINE=""
  if [[ -n "$PAGE" ]]; then
    tell gpu "$GPU"
    tell plan "$(planned_engines)"
  fi
  case "$GPU" in
    apple) add_engine metal ;;
    nvidia)
      if has_cuda; then
        add_engine cuda
      else
        warn "The NVIDIA driver is not installed, so the CUDA engine is skipped."
        say "Install the NVIDIA driver, then run: bash linux.sh --setup"
      fi
      add_vulkan
      ;;
    other) add_vulkan ;;
  esac
  if [[ -z "$ENGINES" && "$OS" == linux ]]; then
    [[ "$GPU" == none ]] || say "No graphics engine works here. Using the processor, which is much slower."
    add_engine cpu
  fi
  [[ -n "$ENGINES" ]]
}

# ── Setup ───────────────────────────────────────────────────────────────────

write_state() {
  local id list="" first="" extra=""
  for id in $ENGINES; do
    [[ -n "$first" ]] || first="$id"
    list="$list${list:+,}\"$id\""
  done
  [[ $INCOMPLETE -eq 0 ]] || extra=',"incomplete":true'
  sync
  printf '{"version":1,"node":"%s","engine":"%s","engines":[%s],"preferred":"%s","gpu":"%s"%s}\n' \
    "$(node_version "$RUN/node/bin/node")" "${STALE_ENGINE:-$(versions_get engine.version)}" \
    "$list" "$first" "$GPU" "$extra" > "$STORE/setup.json.new" || return 1
  mv -f "$STORE/setup.json.new" "$STORE/setup.json" || return 1
  [[ "$RUN" == "$STORE" ]] || cp "$STORE/setup.json" "$RUN/setup.json"
}

# Two setups at once would write to the same files. A lock from another computer or a stopped
# setup is ignored.
lock_setup() {
  local host pid
  if { read -r pid host < "$WORK/lock"; } 2>/dev/null && [[ "$host" == "$(uname -n)" && "$pid" != "$$" ]] &&
    ps -p "$pid" -o args= | grep -q 'setup\.sh'; then
    warn "Setup is already running in another window. Wait for it to finish."
    return 1
  fi
  echo "$$ $(uname -n)" > "$WORK/lock"
}

run_setup() {
  if ! mkdir -p "$WORK" "$STORE/engine" 2>/dev/null || ! touch "$WORK" 2>/dev/null; then
    warn "Cannot write to this folder: $ROOT"
    return 1
  fi
  lock_setup || return 1
  trap 'echo; say "Setup stopped. Run it again to continue."; exit 130' INT TERM
  if [[ "$OS" == linux ]]; then check_linux_libraries || return 1; fi
  recover_work_folder
  local finished=0 node_incomplete
  if install_node; then
    node_incomplete=$INCOMPLETE
    start_page
    while true; do
      INCOMPLETE=$node_incomplete
      if install_engines && write_state; then finished=1; tell ready; break; fi
      wait_for_retry || break
    done
    stop_page
  fi
  if [[ $finished -eq 0 ]]; then
    warn "Setup did not finish. Partial downloads are kept, so running it again continues."
    return 1
  fi
  # Partial downloads stay only when something still has to be downloaded.
  trap - INT TERM
  if [[ $INCOMPLETE -eq 1 ]]; then
    say "The app works, but a download did not finish. It is tried again at the next start."
  else
    discard "$WORK"
    say "Setup is complete."
  fi
}

# ── Launch ──────────────────────────────────────────────────────────────────

installed() {
  local preferred
  preferred="$(state_get preferred)"
  [[ -n "$preferred" && -f "$RUN/node/bin/node" && -f "$RUN/engine/$preferred/sd-server" ]]
}

up_to_date() {
  [[ "$(state_get node)" == "$(versions_get node.version)" &&
    "$(state_get engine)" == "$(versions_get engine.version)" &&
    "$(state_get incomplete)" != true ]]
}

launch() {
  [[ "$*" == *--speed-test* ]] || SHOW_PAGE=1
  if [[ "${1:-}" == --setup ]]; then
    REPAIR=1
    shift
  fi
  if ! installed; then
    say "Setting up Portable Image Studio. This needs internet once."
    run_setup || return 1
  elif [[ $REPAIR -eq 1 ]]; then
    run_setup || return 1
  elif [[ "$(state_get gpu)" != "$GPU" ]]; then
    say "This computer has different graphics hardware. Checking the engine."
    run_setup || return 1
  elif ! up_to_date; then
    if is_online; then
      say "Updating Portable Image Studio."
      MAY_WAIT=0
      if ! run_setup; then
        installed || return 1
        say "Starting the installed version."
      fi
    else
      say "An update is available, but there is no internet. Starting the installed version."
    fi
  fi

  if [[ ! -f "$ROOT/app/server/main.mjs" ]]; then
    warn "app/server/main.mjs is missing. Copy the whole project folder again."
    return 1
  fi
  export PIS_OS="$OS"
  exec "$RUN/node/bin/node" "$ROOT/app/server/main.mjs" "$@"
}

main() {
  check_computer && choose_run_folder || return 1
  GPU="$(detect_gpu)"
  if [[ "${1:-}" == launch ]]; then
    shift
    launch "$@"
  else
    run_setup
  fi
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
