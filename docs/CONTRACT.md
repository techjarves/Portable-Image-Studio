# Setup contract

Every OS writes only inside its own `runtime/<os>/` folder (`windows`, `linux`, `mac`).

```
runtime/<os>/node/          node.exe (windows) or bin/node (linux, mac)
runtime/<os>/engine/<id>/   sd-server(.exe) plus its libraries; id is cuda, vulkan, cpu or metal
runtime/<os>/engine/<id>/.version   engine version from setup/versions.json
runtime/<os>/setup.json     written last: {"version":1,"node":"...","engine":"...","engines":["cuda","vulkan"],"preferred":"cuda"}
runtime/<os>/tmp/           downloads and staging, removed when setup succeeds; kept after a failure so downloads can resume
```

- `setup/versions.json` is the only place for versions, URLs, sizes and SHA-256 values.
- Setup runs when `setup.json` is missing or its versions differ from `versions.json`. Later launches need no internet.
- `engines` lists engines that really started here (`sd-server --list-devices` succeeded). `preferred` is the fastest one.
- NVIDIA: cuda, plus vulkan as fallback. Other GPU: vulkan. No GPU: cpu. Apple Silicon: metal. Never ask.
- `setup.json` also stores `gpu` (`nvidia`, `other`, `none` or `apple`). A portable drive moves between computers, so the launcher detects the GPU vendor on every start and re-runs setup when it differs from `gpu`. Engines already installed are kept and reused.
- `"incomplete": true` in `setup.json` means a download failed and something older or slower is used. Setup tries again at the next start.
- Linux only: when the drive cannot run programs, setup asks first, then keeps a copy of `node/`, `engine/` and `setup.json` in `~/.cache/portable-image-studio` and passes that folder as `PIS_RUNTIME_DIR`.
- Downloads resume from `.part` files and are checked against SHA-256 before use. New files are staged and swapped in only when complete.
- No symlinks, no npm, no admin rights, no writes outside this folder except the Linux copy above. Ignore `._*` files.

## The setup page

Setup installs Node.js in its own window first. It then starts `app/server/setup.mjs`, which shows the rest in the browser. Setup does not depend on the page: without it, progress and questions stay in the window.

- Setup adds lines to `runtime/<os>/tmp/steps`. Each is a word and its values, separated by tabs: `gpu <vendor>`, `plan <engine ids, with commas>`, `engine <id>`, `file <.part path> <bytes>`, `install`, `test`, `works`, `fails`, `note <text>`, `ask runtime`, `answered`, `failed <text>`, `retry`, `ready`, `end`.
- The page's buttons write `retry`, `yes` or `no` to `steps.answer`, which setup reads and deletes.
- The page server stops after `end`, when setup itself is gone, or 20 seconds after a problem or question if nobody has the page open.
- After `end` it leaves its port in `runtime/<os>/setup-page.json`. The app starts on that port, so the open page turns into the app.
- There is no page for `--speed-test` or when `setup.sh` runs without `launch`.

The launcher then runs `node app/server/main.mjs` with `PIS_OS=<os>`. The server picks its own free port, opens the browser and stops the engine it started. Launchers never kill other programs.
