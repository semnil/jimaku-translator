# AGENTS.md

## Project

jimaku-translator — a real-time subtitle system for OBS. An Electron application that receives OBS audio over VBAN (UDP), runs JA recognition + EN translation with Whisper, and updates subtitle text sources through OBS WebSocket v5. A GUI shows the status and lets you change the settings.

## Tech stack

See `package.json` for the version of each package.

- Node.js `^22.22.2 || ^24.15.0 || >=26.0.0`, TypeScript, CJS (CommonJS output)
- Electron (GUI window + packaging)
- obs-websocket-js (OBS WebSocket v5 client)
- onnxruntime-node (Silero VAD)
- smol-toml (reading the settings file)
- vitest (unit tests)
- Playwright (E2E tests)
- electron-builder (Windows/macOS packaging)
- External process: whisper.cpp server (HTTP API)

## Commands

```bash
npm run dev           # CLI mode (tsx + GUI server)
npm run build         # tsc build → dist/ + copy the UI
npm run start         # run the built CLI mode
npm run electron      # launch the Electron GUI
npm run dist:win      # build the Windows installer (.exe)
npm run dist:mac      # build the macOS disk image (.dmg) + notarization
npm run dist:mac:app  # build only the macOS .app (--dir; signing and notarization run, dmg/zip skipped)
npm test              # vitest unit tests
npm run test:watch    # vitest watch mode
npm run test:e2e      # Playwright E2E tests
```

## Architecture

```mermaid
graph LR
  VBAN["VBAN UDP:6980"] --> receiver["receiver.ts"]
  receiver --> resample["downmix + resample 48k→16k"]
  resample --> VAD["Silero VAD"]
  VAD --> whisper["whisper-client.ts"]
  whisper --> subtitle["subtitle/manager.ts"]
  subtitle --> OBS["OBS WebSocket"]

  pipeline["pipeline.ts"] -->|"status (SSE)"| server["server.ts :9880"]
  server --> UI["ui/index.html"]
  UI --> electron["electron.ts (BrowserWindow)"]
```

## Directory structure

```
src/
  index.ts              CLI entry point
  electron.ts           Electron main process
  app-quit.ts           stops the pipeline before the app quits
  pipeline.ts           pipeline logic (EventEmitter)
  server.ts             HTTP server (REST API + SSE)
  config.ts             TOML loading + validation
  updater.ts            electron-updater setup in the packaged app
  update-controller.ts  check / download / restart driven by the GUI server
  ui/
    index.html          Web UI (inline CSS/JS, dark theme)
  vban/
    protocol.ts         VBAN packet definitions and parser (28B header + PCM)
    receiver.ts         UDP socket + EventEmitter
  audio/
    resample.ts         stereo→mono + 48kHz→16kHz (7-tap FIR decimation)
    ring-buffer.ts      INT16 ring buffer
    vad.ts              Silero VAD v5 ONNX wrapper (512-sample chunks)
    level.ts            RMS / dBFS conversion, noise floor tracking, speech segment normalization
    wav.ts              INT16 mono PCM → WAV encoder
  recognition/
    whisper-client.ts   whisper.cpp server HTTP client (timeout + retry)
    whisper-process.ts  whisper-server child process management (spawn/kill/health poll)
    whisper-setup.ts    binary/model registry + download + GPU detection
  obs/
    client.ts           OBS WebSocket client (automatic reconnection, text source enumeration)
  subtitle/
    manager.ts          subtitle display, automatic clear, line wrapping
tests/                  vitest unit tests
e2e/                    Playwright E2E tests
models/
  silero_vad.onnx       Silero VAD model
config.toml             default settings
docs/                   release, recognition, subtitle-and-gui (<name>.md + <name>.ja.md)
```

## Conventions

- Add the `.js` extension to imports (required by CJS + Node16 moduleResolution)
- Unit tests go in `tests/` as `*.test.ts`; E2E tests go in `e2e/`
- The documents say what the app is now. A closed decision, what was turned down and what led to it are not written in this repository
- Do not swallow errors; catch them at safe points in the pipeline and log them
- OBS WebSocket calls must be guarded by `isConnected()`
- **Override of the language rule in the global rules' `rules-documents.md`**: this file is written entirely in English, and the documents for people are English at `<name>.md` with a Japanese translation at `<name>.ja.md` next to it (`README{,.ja}.md`).

## Read before changing

Open the document before the work that each item names. The rules under an item hold for every change there.

- **Packaging, signing, auto-update, release** → [docs/release.md](docs/release.md). Before adding a folder under `src/`, or touching `build/`, `.env`, the `build` field, `dist:*` scripts, dependencies or version in `package.json`, `.github/workflows/release.yaml` / `tag-release.yaml` / `ci.yaml`, main's ruleset or merge methods, `src/updater.ts`, `src/update-controller.ts`, `src/app-quit.ts`, `src/electron.ts`, `/api/update/*` in `src/server.ts` and the update dialog in `src/ui/index.html`, or the execution provider in `src/audio/vad.ts`
  - Merging a version-bump PR starts a release. Such a PR changes only the version in `package.json` and `package-lock.json` ("GitHub Actions release")
  - The workflow creates a draft release, which has to be published manually on GitHub ("Auto-update")
  - `build.fileOptions.files` stays a whitelist; do not include all of `dist/**/*`. Each `dist/` subdirectory is listed by name, so a new folder under `src/` needs its own entry ("Contents of the package")
  - An npm package that ships without a license file needs its text in `build/third-party-licenses/<name>.txt`, or the build fails ("Third-party licenses")
  - The DirectML or WebGPU provider needs its DLLs back in the package and their licenses in `build/third-party-licenses/header.txt` ("Contents of the package")
  - `MIN_DARWIN_VERSION` in `build/set-min-system-version.cjs` is the Darwin version of the bundled Electron's minimum macOS ("macOS auto-update minimum-OS guard")
  - Keep `.env` with LF line endings ("macOS signing and notarization")
- **Recognition** → [docs/recognition.md](docs/recognition.md). Before changing `src/audio/`, `src/recognition/`, the RMS gate or the normalization in `src/pipeline.ts`, the level meter, the `[vad]` / `[audio]` settings, `[whisper] threads`, `playwright.config.ts` or an E2E test that sends or captures VBAN audio, and before running `Recognition E2E`, checking recognition by hand or judging its quality ("Checking recognition")
  - The app does not translate with the turbo family, the kotoba family and anime-whisper (`canTranslate` is false). When translation is needed, use large-v3, medium, small or base ("Which models can translate")
  - The LSTM state is reset on every `emitSpeech()` run ("Silero VAD")
- **Subtitles and the GUI** → [docs/subtitle-and-gui.md](docs/subtitle-and-gui.md). Before changing `src/subtitle/`, `src/ui/`, `lastResult` / `resultSeq` / `lastDispatchedSeq` in `src/pipeline.ts`, or a route in `src/server.ts` ("HTTP API" lists them)
  - The subtitle send queue is FIFO and does not discard results that arrive during `clearDelay` ("The subtitle send queue keeps everything FIFO")
  - `'displayed'` fires exactly once for each subtitle whose dispatch completes, whether or not OBS got it, and the GUI marks only the entry whose `seq` equals `lastDispatchedSeq` ("Last Recognition's left sidebar")

## Key design decisions

- **The VBAN parser is implemented in-house**: the fixed 28B header is simple. No external library. Only `node:dgram`
- **Resampling is on the receiving side**: obs-vban can also output 16kHz, but sending 48kHz + converting in the app is more flexible
- **whisper.cpp is a separate process**: separated through the HTTP API. When `binary` is set, the app starts/stops it automatically as a child process. When it is empty, it is managed manually
- **Inference queue limit of 3**: when Whisper is slow, old segments are discarded
- **Automatic OBS reconnection**: at 5-second intervals. It also retries automatically when the first connection fails (supports starting OBS later). Subtitle updates while disconnected are skipped safely. A request still waiting for OBS's answer when the connection closes rejects (`ObsClient.call()` in [src/obs/client.ts](src/obs/client.ts)); obs-websocket-js on its own leaves it pending forever
- **The GUI is localhost HTTP + SSE**: a `node:http` server (port 9880) provides the REST API + SSE. Electron loads localhost in a `BrowserWindow`. The GUI is also reachable from a browser in CLI mode. [src/server.ts](src/server.ts) answers 403 to a request whose `Host` is not `127.0.0.1:<port>` / `localhost:<port>` and to a non-GET request whose `Origin` is present and not a loopback origin, and 415 to a request body not declared as `application/json` (a POST without a body, such as `/api/obs/reconnect`, needs no `Content-Type`)
- **E2E tests test the HTTP server directly**: Playwright's Electron integration has Chromium version constraints, so the HTTP server is started as `webServer` and tested with an ordinary browser
- **The macOS Whisper binary is managed by Homebrew**: whisper.cpp's GitHub Releases have no macOS build, so it is installed with `brew install whisper-cpp`. `getInstalledBinary('homebrew')` detects `/opt/homebrew/bin` or `/usr/local/bin`. The GUI's "Download" button runs `brew install`
- **Settings changes take effect immediately**: when settings are saved from the GUI, every section (OBS, VBAN, Subtitle, VAD, Audio) is updated in memory immediately. A VBAN port change rebinds the UDP socket automatically. Only changes to the Whisper binary/model need a restart
- **Whisper inference runs sequentially**: whisper.cpp server is single-threaded. Parallel requests corrupt the results, so transcribe → translate run in order
- **Parallel downloads**: the server manages multiple downloads in a Map. The UI shows the progress of each download separately with dynamic progress bars. Duplicate downloads of the same resource are rejected with 409
- **Download integrity verification**: the SHA-256 hash is saved in a sidecar file (`.sha256`). Missing sidecar = incomplete, and the installed state is refused
- **Data root and the legacy migration**: `getJimakuDataRoot()` in [src/recognition/whisper-setup.ts](src/recognition/whisper-setup.ts) returns `JIMAKU_DATA_DIR` when it is set, and a per-platform default otherwise, which CLI mode uses (macOS: `~/Library/Application Support/Jimaku Translator`). Electron sets `JIMAKU_DATA_DIR` to `app.getPath('userData')` at startup, which is a different folder, named after `name` in `package.json` (macOS: `~/Library/Application Support/jimaku-translator`). `migrateLegacyDataIfNeeded()` runs once at startup in both modes: when `<data root>/whisper` does not exist and a legacy directory does (`~/.jimaku-translator/whisper`, or `jimaku-translator/whisper` under the platform's application-data folder, which is the Electron app's), it symlinks the legacy directory there, and copies it when the symlink cannot be made. So a test that points `JIMAKU_DATA_DIR` at an empty directory still sees the models installed on the machine when a legacy directory exists (the candidates are looked up from `os.homedir()` and, on Windows, `APPDATA`). `VBAN_WHISPER_DIR` overrides the Whisper directory and turns the migration off
- **Automatic Whisper server port assignment**: when the managed process is used, a free port is obtained automatically by binding port 0 with `net.createServer`. The GUI has no server field
- **Window position restore**: on Electron exit, the bounds are saved to `window-state.json` and restored on the next launch. If it is off-display, the default position is used
- **CJS output**: Electron's `require('electron')` and `onnxruntime-node` do not work correctly through ESM interop, so CommonJS is output with `module: Node16` in `tsconfig.json` and no `"type": "module"` in `package.json`
- **Quitting stops the pipeline**: a quit through `app.quit()` (the Quit menu item, `BaseUpdater.quitAndInstall`) does not emit `window-all-closed`, so `stopPipelineOnQuit()` ([src/app-quit.ts](src/app-quit.ts)) also holds `before-quit` with `preventDefault()` until `pipeline.stop()` has finished (subtitles cleared, OBS disconnected, whisper-server ended) and then quits again. The stop runs once whichever path asks first. The quit waits for it for at most `QUIT_STOP_TIMEOUT_MS` (5 s); a failed stop, or one still running at that point, is logged and the quit goes on. `pipeline.stop()` stops OBS (subtitle clear, disconnect) and whisper-server side by side, so an OBS that does not answer does not keep whisper-server running past the quit. A `pipeline.stop()` called while one is running waits for that stop (the CLI's second SIGINT/SIGTERM included). A quit after `before-quit-for-update` is not held
- **Preventing multiple instances**: `app.requestSingleInstanceLock()` guarantees a single instance. A second launch focuses the existing window
- **OBS subtitle errors are non-fatal**: failures of `subtitle.show()` are logged separately from OBS connection failures and inference failures. The inference result is kept and shown in the GUI
- **GUI collapsing + window height following**: the whole Configuration, each section and the Log panel can be collapsed. The state is persisted in `localStorage`. When collapsing, the Electron window height follows the content, and when expanding, it grows up to the saved maximum height
- **UI localization (EN/JA)**: the `data-i18n` attribute specifies the translation key. The language is detected from `navigator.language` and can be overridden with `[ui] language` in `config.local.toml`. "Status" and "Last Recognition" are deliberately kept in English
- **Bringing the macOS window to the front**: created with `show: false`, and `show()` + `focus()` on the `ready-to-show` event. It comes to the front reliably even if focus is lost while awaiting `pipeline.start()`

## Settings

`config.toml` (default values are defined in `DEFAULTS` in `src/config.ts`). Validation is done by `validateConfig()` (exported). See README.md for details on where data is stored.

## External dependencies

- **obs-vban** (on the OBS PC): https://github.com/norihiro/obs-vban
- **whisper.cpp** (on the subtitle PC): `whisper-server -m ggml-large-v3.bin --host 127.0.0.1 --port 8080`
- **Silero VAD**: the model file is bundled at `models/silero_vad.onnx`
