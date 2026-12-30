# Subtitle dispatch and the GUI

> 日本語版は [subtitle-and-gui.ja.md](subtitle-and-gui.ja.md) を参照してください。

How recognition results reach OBS and the GUI, and the routes of the HTTP server.

## The subtitle send queue keeps everything FIFO

`pendingQueue` in [src/subtitle/manager.ts](../src/subtitle/manager.ts) does not discard recognition results that arrive during `clearDelay`. It queues them in FIFO order, and `drainPending()` sends them to OBS one at a time every `clearDelay` interval. So that continuous speech is not lost, it keeps every result; a newer result does not replace an older one.

- **No limit**: the queue has no limit of its own. The limit of the inference queue (`MAX_QUEUE = 3` in [src/pipeline.ts](../src/pipeline.ts)) discards old segments before recognition and does not cap this queue. `clear()`, which `pipeline.stop()` calls, empties it
- **Queued items**: `getPendingCount()` and the `'pendingChanged'` event expose their number, which the GUI's OBS card shows as "Send pending: N"
- **While OBS is disconnected**: the queue keeps filling and is processed in FIFO order as usual. In the branch where `obs.isConnected()` is false, `showNow()` skips only the call to OBS, and each result still consumes `clearDelay`

## Last Recognition is updated at Whisper response time

The GUI's `lastResult` is set directly in `processQueue()` in [src/pipeline.ts](../src/pipeline.ts) right after the Whisper response is obtained, not on the `subtitle` `displayed` / `cleared` events. Recognition results show up in the GUI immediately even while OBS is disconnected or the subtitle send queue is backed up.

- The `clearDelay` of `subtitle` only controls how long OBS subtitles are shown and is independent of the GUI
- `lastResult` is cleared only by `pipeline.stop()`, not by the `subtitle` `cleared` event

## Last Recognition's left sidebar

The green bar (`#22c55e`) marks the one message whose dispatch processing ran most recently.

- **Sequence number**: the pipeline issues a sequential `resultSeq` for each recognition result and passes it to both `lastResult.seq` and `subtitle.show(ja, en, seq)`
- **`'displayed'`**: the event always fires once, through `try/finally`, when the subtitle's dispatch handler completes. This includes all of: OBS connected and `updateSubtitle()` succeeded, skipped because OBS is disconnected, and `updateSubtitle()` threw
- **A failed `updateSubtitle()`** (e.g. a wrong text source name): it reaches the caller as a reject for an immediate send, and `drainPending()` discards it when it goes through `pendingQueue`. `'displayed'` fires either way
- **Marking**: the pipeline looks at the seq of `'displayed'` and advances `lastDispatchedSeq`. The UI compares `status.obs.lastDispatchedSeq` with the `seq` of each history entry by **exact match** and adds the `.dispatched` class to **only the one entry** with `seq === lastDispatchedSeq`
- **Colors**: green = "the message whose dispatch processing ran most recently"; gray = "still waiting in the queue and not yet tried, or already old". The bar is always on only one entry and moves each time the queue advances
- **Reset**: `pipeline.stop()` resets the seq counter and `lastDispatchedSeq` to 0

## HTTP API

The HTTP server ([src/server.ts](../src/server.ts), `127.0.0.1:9880`) provides the following:

- `GET /` — Web UI (status panel + settings form + log)
- `GET /api/status` — pipeline status JSON
- `GET /api/config` — current settings JSON
- `POST /api/config` — save settings to `config.local.toml` (input validation + TOML escaping)
- `POST /api/obs/reconnect` — reconnect OBS WebSocket immediately
- `GET /api/obs/sources` — list of OBS text sources (GDI+ / FreeType2)
- `GET /api/whisper/variants` — list of binary variants + GPU recommendation + installation status
- `GET /api/whisper/models` — list of models + installation status
- `POST /api/whisper/download-binary` — download a binary (progress notified over SSE)
- `POST /api/whisper/download-model` — download a model (progress notified over SSE)
- `POST /api/whisper/download-cancel` — cancel a download (by ID)
- `POST /api/capture` — 16kHz mono WAV capture (up to 30 seconds)
- `GET /api/update/status` — running version, whether updates are supported, the "Check at launch" setting, and whether the launch check is pending
- `POST /api/update/settings` — save "Check at launch" (`launch_check`) to `config.local.toml`
- `POST /api/update/check` — check GitHub Releases for a newer version (`launch: true` for the once-per-process launch check)
- `POST /api/update/install` — download the version the last check offered, then quit and install it
- `GET /api/events` — SSE stream (status + log + download-progress + update-error events)
