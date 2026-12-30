# 字幕の送信と GUI

> For the English version, see [subtitle-and-gui.md](subtitle-and-gui.md).

認識結果が OBS と GUI に届く仕組みと、HTTP サーバーのルート。

## 字幕の送信キューはすべてを FIFO で送る

[src/subtitle/manager.ts](../src/subtitle/manager.ts) の `pendingQueue` は、`clearDelay` の間に届いた認識結果を捨てない。届いた順 (FIFO) に積み、`drainPending()` が `clearDelay` の間隔で 1 件ずつ OBS へ送る。続けて話した内容を失わないように、すべての結果を残す。新しい結果が古い結果に置き換わることはない。

- **上限は無い**: このキュー自体に上限は無い。推論キューの上限 ([src/pipeline.ts](../src/pipeline.ts) の `MAX_QUEUE = 3`) は、認識の前に古い区間を捨てるもので、このキューの長さは抑えない。`pipeline.stop()` が呼ぶ `clear()` は、このキューを空にする
- **待っている件数**: `getPendingCount()` と `'pendingChanged'` イベントで分かり、GUI の OBS のカードに「OBS 送信待ち: N」と出る
- **OBS が切断している間**: キューはいつもどおり積まれ、FIFO の順に処理される。`obs.isConnected()` が false の分岐で、`showNow()` は OBS への呼び出しだけを飛ばし、1 件ごとに `clearDelay` を使う

## Last Recognition は Whisper の応答の時点で更新する

GUI の `lastResult` は、`subtitle` の `displayed` / `cleared` イベントではなく、[src/pipeline.ts](../src/pipeline.ts) の `processQueue()` が、Whisper の応答を受け取った直後に直接設定する。OBS が切断していても、字幕の送信キューが溜まっていても、認識結果はすぐに GUI に出る。

- `subtitle` の `clearDelay` は、OBS の字幕を出しておく時間だけを決め、GUI には関わらない
- `lastResult` を消すのは `pipeline.stop()` だけで、`subtitle` の `cleared` イベントでは消えない

## Last Recognition の左サイドバー

緑のバー (`#22c55e`) は、送信の処理が最も新しく走ったメッセージ 1 件に付く。

- **通し番号**: パイプラインは認識結果ごとに `resultSeq` を順に発行し、`lastResult.seq` と `subtitle.show(ja, en, seq)` の両方に渡す
- **`'displayed'`**: 字幕の送信の処理が終わると、`try/finally` によって必ず 1 回出る。OBS が接続中で `updateSubtitle()` が成功したとき、OBS の切断で飛ばしたとき、`updateSubtitle()` が例外を投げたときの、どれでも出る
- **`updateSubtitle()` の失敗** (テキストソースの名前の間違いなど): すぐに送る場合は reject として呼び出し元に届き、`pendingQueue` を通る場合は `drainPending()` が捨てる。どちらでも `'displayed'` は出る
- **印の付け方**: パイプラインは `'displayed'` の seq を見て `lastDispatchedSeq` を進める。UI は `status.obs.lastDispatchedSeq` と履歴の各項目の `seq` を **完全一致** で比べ、`seq === lastDispatchedSeq` の **1 件だけ** に `.dispatched` クラスを付ける
- **色**: 緑は「送信の処理が最も新しく走ったメッセージ」、灰色は「キューで待っていてまだ試していないか、もう古いもの」。バーはいつも 1 件にだけ付き、キューが進むたびに移る
- **リセット**: `pipeline.stop()` が、通し番号と `lastDispatchedSeq` を 0 に戻す

## HTTP API

HTTP サーバー ([src/server.ts](../src/server.ts)、`127.0.0.1:9880`) が提供するもの:

- `GET /` — Web UI (ステータスパネル + 設定フォーム + ログ)
- `GET /api/status` — パイプラインのステータスの JSON
- `GET /api/config` — 今の設定の JSON
- `POST /api/config` — 設定を `config.local.toml` に保存 (入力の検証 + TOML のエスケープ)
- `POST /api/obs/reconnect` — OBS WebSocket をすぐに再接続
- `GET /api/obs/sources` — OBS のテキストソースの一覧 (GDI+ / FreeType2)
- `GET /api/whisper/variants` — バイナリーのバリアントの一覧 + GPU に合う推奨 + インストールの状態
- `GET /api/whisper/models` — モデルの一覧 + インストールの状態
- `POST /api/whisper/download-binary` — バイナリーのダウンロード (進み具合は SSE で通知)
- `POST /api/whisper/download-model` — モデルのダウンロード (進み具合は SSE で通知)
- `POST /api/whisper/download-cancel` — ダウンロードの中止 (ID で指定)
- `POST /api/capture` — 16kHz mono の WAV キャプチャ (最大 30 秒)
- `GET /api/update/status` — 実行中の版、更新に対応しているか、「起動時に確認」の設定、起動時の確認がまだ残っているか
- `POST /api/update/settings` — 「起動時に確認」(`launch_check`) を `config.local.toml` に保存
- `POST /api/update/check` — GitHub Releases で新しい版を確認 (`launch: true` は、プロセスごとに 1 回だけの起動時の確認)
- `POST /api/update/install` — 直前の確認で提示した版をダウンロードし、終了してインストール
- `GET /api/events` — SSE のストリーム (status + log + download-progress + update-error イベント)
