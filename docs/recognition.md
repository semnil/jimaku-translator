# Speech recognition

> 日本語版は [recognition.ja.md](recognition.ja.md) を参照してください。

How the app finds speech in the incoming audio, prepares it for Whisper, and how recognition is checked.

## Silero VAD

[src/audio/vad.ts](../src/audio/vad.ts) wraps the Silero VAD v5 model.

- **Input**: 512-sample chunks + 64-sample context (input `[1, 576]`)
- **Queue**: `feedQueue` is serialized with a Promise chain and drops audio above a depth limit of 4. `.catch(() => {})` prevents the chain from breaking
- **Reset after silence**: the LSTM hidden state is reset automatically after 3 seconds of continuous non-speech. The interval has to stay short: after 30 seconds of non-speech the state is already biased, and prob does not rise even in segments with high RMS
- **Reset after speech**: the LSTM state is reset on every `emitSpeech()` run. Carrying the state over makes prob collapse for the next speech
- **Onset**: a 500 ms pre-speech ring buffer fills in the onset of speech
- **Forced split**: in case prob collapses from vowel saturation, the silence branch also force-splits at `speechSampleCount >= maxSpeechSamples`, so that Whisper Dispatch fires reliably even when `continuationRmsFloor` pins `silenceSamples` at 0

## Audio preprocessing

[src/pipeline.ts](../src/pipeline.ts) applies the gate before VAD and the normalization after it.

- **RMS gate**: RMS is computed before VAD, and the VAD feed is skipped when it is below `audio.rms_gate_db` (default -60, upper limit -30). It is not skipped while VAD is in a speech segment. While the feed is skipped, the VAD state and the pre-speech buffer are frozen, so no onsets are lost
- **Adaptive gate**: when `audio.adaptive_gate_enabled` (default false) is true, the gate is raised to the noise floor + `audio.adaptive_gate_margin_db`, capped at `audio.adaptive_gate_max_db`
- **Speech segment normalization**: at VAD emit time, `normalizeToTarget()` in [src/audio/level.ts](../src/audio/level.ts) measures RMS and amplifies to `audio.normalize_target_dbfs` (default -6). The maximum gain is +20 dB, to avoid amplifying the noise floor, and there is no attenuation. The normalization target is hidden in the GUI and can only be changed from `config.local.toml`
- **Level meter**: it shows RMS, so it can be compared directly with the gate threshold

## CPU usage

- **whisper-server**: it gets `--threads` explicitly (`config.whisper.threads`). When that is unset, `resolveThreadsDefault()` in [src/recognition/whisper-process.ts](../src/recognition/whisper-process.ts) decides from the platform and the variant: macOS and the GPU variants (cublas/cuda/vulkan) use a few threads, and CPU-only uses half the number of logical cores
- **Silero VAD**: `ort.InferenceSession.create()` specifies `intraOpNumThreads=1` / `interOpNumThreads=1` / `executionMode: 'sequential'`, which removes the idle spin of the onnxruntime thread pool

## Which models can translate

The `canTranslate` flag of each model in `MODEL_REGISTRY` ([src/recognition/whisper-setup.ts](../src/recognition/whisper-setup.ts)) controls whether the translate step runs. The flag is false for the turbo family, the kotoba family and anime-whisper, so the app does not translate with them. When translation is needed, use an original Whisper model (large-v3, medium, small, base).

## Checking recognition

### Quality baseline

Pass/fail of JA recognition is judged by the E2E test `Recognition E2E` in [e2e/app.test.ts](../e2e/app.test.ts) (run with `JT_E2E_RECOGNITION=1`), using `tests/fixtures/jp-*.wav` (Kyoko TTS). Each fixture passes when Levenshtein distance / expected character count < 0.3. The model is chosen from the installed ones in the order `medium` → `large-v3` → `small` → `base`.

### Running the check

- **Automatic**: after `npm run build`, run `JT_E2E_RECOGNITION=1 npx playwright test -g "Recognition E2E"`. [playwright.config.ts](../playwright.config.ts) looks for Homebrew's `whisper-server` and an installed model and writes them, with the E2E VBAN port, to the E2E server's `config.local.toml` before the server starts (a `POST /api/config` does not start the managed whisper-server). It looks for the model under `~/Library/Application Support/Jimaku Translator` on macOS, which is CLI mode's default data root there, and under `~/.jimaku-translator` on other systems
- **By hand**: run `npm run dev`, then call `sendVbanWavs()` in [tests/helpers/send-vban.ts](../tests/helpers/send-vban.ts) from a `tsx` script to send 48 kHz stereo INT16 WAV files to `127.0.0.1:6980`, and read the `[Whisper] <ms>ms | JA: …` log lines from `curl -N http://127.0.0.1:9880/api/events`
- **Making a fixture**: `say -v Kyoko … -o out.aiff && afconvert -f WAVE -d LEI16@48000 -c 2 out.aiff out.wav`
- **When whisper-server does not come up**: look at the model path in its `loading model from '…'` log line (its output is forwarded to the app log). When the path is empty, check that `model_name` is a registry ID and that `getInstalledModel()` accepts the file (at least 90% of the expected size, and the `.sha256` sidecar present)

### E2E and the VBAN port

The E2E server listens for VBAN on its own UDP port (`JT_E2E_VBAN_PORT`, 16980 when unset), not on the default 6980. [playwright.config.ts](../playwright.config.ts) writes the port to the E2E server's `config.local.toml` before the server starts, and `Recognition E2E` sends its fixtures there, so the audio that OBS on the same machine sends to the default port does not mix into them.

The two `POST /api/capture` tests in [e2e/app.test.ts](../e2e/app.test.ts) skip themselves while VBAN packets are arriving.
