# 音声認識

> For the English version, see [recognition.md](recognition.md).

受信した音声から発話を見つけ、Whisper に渡す形に整える仕組みと、認識を確かめる方法。

## Silero VAD

[src/audio/vad.ts](../src/audio/vad.ts) が Silero VAD v5 のモデルを包む。

- **入力**: 512 サンプルのチャンク + 64 サンプルのコンテキスト (入力は `[1, 576]`)
- **キュー**: `feedQueue` は Promise をつないで 1 つずつ処理し、深さの上限 4 を超えた音声は捨てる。`.catch(() => {})` が、エラーでつながりが切れるのを防ぐ
- **無音の後のリセット**: 発話でない状態が 3 秒続くと、LSTM の隠れ状態を自動でリセットする。この間隔は短く保つ。発話でない状態が 30 秒続くと、状態はもう偏っていて、RMS の高い区間でも prob が上がらない
- **発話の後のリセット**: LSTM の状態は、`emitSpeech()` を実行するたびにリセットする。状態を持ち越すと、次の発話で prob が落ち込む
- **話し始め**: 検出前の 500 ms の音声を持つリングバッファーで、話し始めを補う
- **強制分割**: 母音が続いて prob が落ち込む場合に備え、無音の側の分岐も `speechSampleCount >= maxSpeechSamples` で強制分割する。`continuationRmsFloor` が `silenceSamples` を 0 に保っているときでも、Whisper への送信が確実に起きる

## 音声の前処理

[src/pipeline.ts](../src/pipeline.ts) が、VAD の前にゲートを、VAD の後に正規化を行う。

- **RMS ゲート**: VAD の前に RMS を計算し、`audio.rms_gate_db` (既定 -60、上限 -30) より小さいときは VAD に渡さない。VAD が発話区間の中にいる間は省かない。渡さない間は VAD の状態と検出前のバッファーが止まったままになるので、話し始めは失われない
- **適応ゲート**: `audio.adaptive_gate_enabled` (既定 false) が true のとき、ゲートを「ノイズフロア + `audio.adaptive_gate_margin_db`」まで上げる。上限は `audio.adaptive_gate_max_db`
- **発話区間の正規化**: VAD が発話区間を出すときに、[src/audio/level.ts](../src/audio/level.ts) の `normalizeToTarget()` が RMS を測り、`audio.normalize_target_dbfs` (既定 -6) まで増幅する。ノイズフロアを増幅しないように、増幅は最大 +20 dB で、音を小さくすることはない。正規化の目標値は GUI に出さず、`config.local.toml` からだけ変えられる
- **レベルメーター**: RMS を表示するので、ゲートのしきい値と直接比べられる

## CPU 使用率

- **whisper-server**: `--threads` を必ず渡す (`config.whisper.threads`)。設定が無いときは、[src/recognition/whisper-process.ts](../src/recognition/whisper-process.ts) の `resolveThreadsDefault()` がプラットフォームとバリアントから決める。macOS と GPU のバリアント (cublas/cuda/vulkan) は数スレッド、CPU だけのときは論理コア数の半分を使う
- **Silero VAD**: `ort.InferenceSession.create()` に `intraOpNumThreads=1` / `interOpNumThreads=1` / `executionMode: 'sequential'` を渡し、onnxruntime のスレッドプールの空回りをなくす

## 翻訳できるモデル

翻訳の処理を行うかは、`MODEL_REGISTRY` ([src/recognition/whisper-setup.ts](../src/recognition/whisper-setup.ts)) の各モデルの `canTranslate` で決まる。turbo 系、kotoba 系、anime-whisper ではこの値が false なので、アプリは翻訳しない。翻訳が要るときは、オリジナルの Whisper のモデル (large-v3、medium、small、base) を使う。

## 認識の確かめ方

### 品質の基準

日本語の認識の合否は、[e2e/app.test.ts](../e2e/app.test.ts) の E2E テスト `Recognition E2E` (`JT_E2E_RECOGNITION=1` で走る) で判定する。使うのは `tests/fixtures/jp-*.wav` (Kyoko の読み上げ)。Levenshtein 距離 / 期待する文字数 < 0.3 なら、その fixture は合格。モデルは、インストール済みのものから `medium` → `large-v3` → `small` → `base` の順に選ぶ。

### 確認の走らせ方

- **自動**: `npm run build` の後に `JT_E2E_RECOGNITION=1 npx playwright test -g "Recognition E2E"` を走らせる。[playwright.config.ts](../playwright.config.ts) が、Homebrew の `whisper-server` とインストール済みのモデルを探し、サーバーが起動する前に、E2E の VBAN のポートと一緒に E2E のサーバーの `config.local.toml` へ書く (`POST /api/config` では、アプリが管理する whisper-server は起動しない)。モデルを探す場所は、macOS では `~/Library/Application Support/Jimaku Translator` (macOS での CLI モードの既定のデータのルート)、ほかの OS では `~/.jimaku-translator` の下
- **手動**: `npm run dev` を走らせてから、`tsx` のスクリプトで [tests/helpers/send-vban.ts](../tests/helpers/send-vban.ts) の `sendVbanWavs()` を呼び、48 kHz・ステレオ・INT16 の WAV を `127.0.0.1:6980` へ送る。`curl -N http://127.0.0.1:9880/api/events` に出る `[Whisper] <ms>ms | JA: …` のログの行を読む
- **fixture の作り方**: `say -v Kyoko … -o out.aiff && afconvert -f WAVE -d LEI16@48000 -c 2 out.aiff out.wav`
- **whisper-server が立ち上がらないとき**: ログの `loading model from '…'` の行にあるモデルのパスを見る (whisper-server の出力はアプリのログに流れる)。パスが空なら、`model_name` が登録済みのモデルの ID か、`getInstalledModel()` がそのファイルを受け付けるか (期待する大きさの 90% 以上で、`.sha256` のファイルが隣にある) を確かめる

### E2E と VBAN のポート

E2E のサーバーは、既定の 6980 ではなく、専用の UDP ポート (`JT_E2E_VBAN_PORT`、無いときは 16980) で VBAN を受ける。[playwright.config.ts](../playwright.config.ts) が、サーバーが起動する前にこのポートを E2E のサーバーの `config.local.toml` へ書き、`Recognition E2E` はそこへ fixture を送る。そのため、同じ PC の OBS が既定のポートへ送る音声は、fixture に混ざらない。

[e2e/app.test.ts](../e2e/app.test.ts) の 2 つの `POST /api/capture` のテストは、VBAN のパケットが届いている間は自分でスキップする。
