# パッケージングとリリース

> For the English version, see [release.md](release.md).

インストーラーのビルド・署名・公証・リリース・更新の仕組み。署名の認証情報の用意は [README.ja.md](../README.ja.md) の「macOS 署名・公証」に、GitHub Secrets それぞれの中身は同じく「GitHub Actions CI/CD」にある。

## パッケージの中身

### `build.fileOptions.files` は同梱するものだけを挙げる

`package.json` の `build.fileOptions.files` は、同梱するものを名指しする: `dist/*.js`、`dist/` の各サブフォルダーの `**/*.js`、`dist/ui/**/*`、`models/**/*`、`config.toml`、`package.json`。サブフォルダーは 1 つずつ名前で挙げているので、`src/` に新しいフォルダーを作ったら、その項目を足す。`dist/**/*` に広げない。electron-builder は出力 (`*.zip` / `*.dmg` / `latest-mac.yml` など) を `dist/` に書くので、広いパターンでは過去のビルドの成果物が次のビルドの `app.asar` に入り、ビルドのたびに大きさがおよそ 2 倍になる。

ビルドの前に、[build/clean-dist.cjs](../build/clean-dist.cjs) (`npm run clean:dist`) が過去の成果物を `dist/` から消す。消すのは、ファイル `*.dmg` / `*.exe` / `*.zip` / `*.blockmap` / `*.yml` / `*.yaml` / `builder-*` と、フォルダー `mac-arm64` / `mac` / `win-unpacked` / `.icon-icns` / `.icon-ico`。`dist:win` / `dist:mac` / `dist:mac:app` / `dist:mac:unsigned` の最初に自動で走る。

正常な `app.asar` は数 MB。それより大きいときは、`node_modules/.bin/asar extract` + `du -sh` で何が入ったかが分かる。

### onnxruntime-node は asar の外に出す

ネイティブの `.node` バイナリーは asar の中からは読めないので、`build.asar.unpack` で展開する。

### `DirectML.dll` と `dxcompiler.dll` は同梱しない

`build.fileOptions.files` は、onnxruntime-node が Windows の GPU の execution provider (推論を実行する仕組み) のために持つ 2 つの DLL を外す。[src/audio/vad.ts](../src/audio/vad.ts) の VAD のセッションは execution provider を指定せず、CPU で動く。DirectML か WebGPU の provider を使うには、2 つの DLL を同梱に戻し、そのライセンスを `build/third-party-licenses/header.txt` に足す必要がある。

### `mac.electronLanguages` は en/ja だけにする

Electron に付いてくる言語のフォルダー (`lproj`) は中身が空で、英語と日本語以外の言語を配布する意味は無い。`mac.electronLanguages: ["en", "ja"]` でほかを外し、`Frameworks` は約 40 MB 小さくなる。

### サードパーティーのライセンス

[build/third-party-licenses.cjs](../build/third-party-licenses.cjs) は `beforePack` フックなので、electron-builder を走らせるたびに、アプリと `extraResources` をコピーする前に `dist/THIRD_PARTY_LICENSES.txt` を書く ([tests/third-party-licenses.test.ts](../tests/third-party-licenses.test.ts))。

- ファイルの中身は、`build/third-party-licenses/header.txt` にある見出しと Silero VAD の項目、その後に、同梱する npm パッケージごとの項目が 1 つずつ。同梱するパッケージは、`package-lock.json` の項目のうち `dev` でも `devOptional` でもないもので、ライセンスの文は、インストールされたパッケージの中のライセンスファイルから取る。同じ `name@version` が複数の場所にあるときは 1 回だけ載せる
- ライセンスファイルの無いパッケージは、`build/third-party-licenses/<name>.txt` の文を使う (`{version}` は、インストールされた版に置き換わる)
- どちらも無いパッケージと、`package.json` に文字列の `license` が無いパッケージは、ビルドを失敗させ、エラーに名前が出る
- このファイルは、NSIS のインストーラーのライセンス画面に出る。`fileOptions.extraResources` でアプリのリソースにもコピーされる

## Windows の exe のアイコンとバージョン情報

electron-builder 27 は、`afterPack` の後に exe のバージョンリソースを書き換える (`OriginalFilename` が空、`ProductVersion` が 4 つ組、`Copyright ©`)。そこで [build/win-version-info.cjs](../build/win-version-info.cjs) は、NSIS のターゲットが始まるときに `artifactBuildStarted` フックとして動く。これは、その書き換えの後で、NSIS がアプリのフォルダーを詰める前に当たる。rcedit でアイコンとバージョン情報を書く: `Copyright (C) <year> semnil`、`OriginalFilename` = `Jimaku Translator.exe`、`FileVersion` / `ProductVersion` = `package.json` の版。

[build/afterPack.cjs](../build/afterPack.cjs) が Windows のアプリをこのフックのために記録する。NSIS のターゲットが始まったときに記録が 1 つも無ければ、フックがビルドを失敗させる ([tests/win-version-info.test.ts](../tests/win-version-info.test.ts))。

## macOS

### macOS 署名・公証

ビルドの後、`npm run dist:mac` は次の順に進む。

1. electron-builder が、Developer ID Application 証明書で `.app` に署名する。hardened runtime を有効にし、entitlements は `build/entitlements.mac.plist`。`notarize: true` で `.app` の公証と staple まで行う
2. [build/set-min-system-version.cjs](../build/set-min-system-version.cjs) が、`dist/latest-mac.yml` に最低 OS を足す (下の「macOS の自動更新の最低 OS の判定」)
3. [build/notarize-dmg.cjs](../build/notarize-dmg.cjs) が、electron-builder が署名も公証もしない DMG を扱う: sign → `notarytool submit --wait` → `stapler` → `spctl` の検証。署名には `APPLE_TEAM_ID` の Developer ID Application の identity を使い、[build/signing-identity.cjs](../build/signing-identity.cjs) が `security find-identity` でキーチェーンの検索リストから見つける ([tests/signing-identity.test.ts](../tests/signing-identity.test.ts))
4. [build/refresh-dmg-update-info.cjs](../build/refresh-dmg-update-info.cjs) が、`latest-mac.yml` の DMG の項目の sha512 と size を、最終の DMG から書き直す。署名と staple は、electron-builder が `latest-mac.yml` を書いた後に DMG を変えるので、最後に走る ([tests/refresh-dmg-update-info.test.ts](../tests/refresh-dmg-update-info.test.ts))

認証情報 `APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID` は、`node --env-file-if-exists=.env` で `.env` から渡す。`.env` の改行は LF にする。CRLF だと、`.env` を `source` したときに `APPLE_APP_SPECIFIC_PASSWORD` の末尾に `\r` が付き、notarytool が 401 を返す。

### macOS のローカルネットワークの許可

macOS では、利用者が「ローカルネットワーク」でアプリを許可するまで、LAN のアドレスへのユニキャストの TCP (別の PC の OBS WebSocket) が拒否される。このアプリの許可のダイアログを出すには、次の 2 つが両方要る。

- **アプリ専用の `LC_UUID`**: システムは、主実行ファイルの `LC_UUID` で許可を引く。Electron の配布バイナリーの `LC_UUID` は、同じ版の Electron で作ったどのアプリでも同じなので、electron-builder が署名する前に、[build/afterPack.cjs](../build/afterPack.cjs) が主実行ファイルに乱数の `LC_UUID` を書く。共通の `LC_UUID` のままだと、要求は `com.github.Electron` のものとして扱われ、このアプリのダイアログは出ない
- **ダイアログが出る通信**: ダイアログは mDNS / マルチキャスト / ブロードキャストの通信でだけ出る。そこで [src/electron.ts](../src/electron.ts) の `primeLocalNetworkPermission()` が、アプリの準備ができたときに、mDNS のマルチキャストグループ (UDP 5353) へ DNS-SD の問い合わせを 1 つ送り、`/usr/bin/dns-sd -B` を短い間だけ起動する

ダイアログの文は、`package.json` の `mac.extendInfo.NSLocalNetworkUsageDescription`。

### macOS Tahoe の Liquid Glass アイコン

macOS 26 SDK でリンクした Electron 40 以降のアプリでは、`.icns` だけだと、Liquid Glass の UI が「古い形式のアイコン」と判断し、白い角丸の板で囲んで表示する。

- Tahoe の形式として認識されるには、Asset Catalog (`Assets.car`) に `IconGroup` / `IconImageStack` / `PackedImage` の項目が要る。この項目は、`.icon` バンドル (`AppIcon.icon/icon.json` + `Assets/*.png`) を `xcrun actool --include-all-app-icons --target-device mac` でコンパイルしたときにだけできる。`.xcassets/AppIcon.appiconset/` からは `Icon Image` の項目しかできず、古い形式として扱われる
- `mac.fileOptions.extraResources` が `Assets.car` を `Resources/` に置き、`mac.extendInfo.CFBundleIconName=AppIcon` がそれを指す
- [build/generate-icon.py](../build/generate-icon.py) が、`build/icon.{png,ico,icns}` と `build/Assets.car` をまとめて作る。PNG・ICNS・`Assets.car` の本体は半径 22.5% の Liquid Glass の角丸で、ICO だけが従来の半径 18.75%。`.icns` は、Tahoe より前の macOS のために一緒に置く
- `xcrun assetutil --info Assets.car` で、`IconGroup` などが出ることを確かめる

## 自動更新 (auto-update)

`electron-updater` は、`publish` の provider として GitHub Releases を参照する。

- **準備**: `initAutoUpdater()` ([src/updater.ts](../src/updater.ts)) が `autoDownload: false` + `autoInstallOnAppQuit: true` を設定し、`createServer()` が `/api/update/*` から動かす `UpdateController` ([src/update-controller.ts](../src/update-controller.ts)) を返す。`app.isPackaged` が false のときは null を返し、CLI モードは何も渡さないので、その場合の `GET /api/update/status` は `supported: false` と答える
- **起動時の確認**: GUI のページは、確認のダイアログが設定の言語で出るように、`/api/config` を読み終えた後に確認する。`launch_pending` が true のとき (updater があり、`[update] check_at_launch` がオンで、このプロセスでまだ起動時の確認をしていない) に、`launch: true` を付けて `/api/update/check` へ POST する。サーバーは起動時の確認をプロセスごとに 1 回だけ行うので、ウィンドウを再読み込みしても繰り返さない
- **尋ね方**: 新しい版があると、`window.confirm` が今すぐ更新するかを尋ねる。断ると何もダウンロードせず、次の起動時の確認か「今すぐ確認」が再び尋ねる
- **インストール**: 承諾すると `/api/update/install` へ POST する。サーバーは、提示した版をダウンロードし (再試行でもダウンロードし直す。electron-updater は正しいキャッシュがあればそれを使う)、応答を返し、`stopPipelineOnQuit()` が返す停止を待ち (最大 5 秒。終了のハンドラーと同じものを共有する)、`quitAndInstall(true, true)` を呼ぶ (`isSilent`、`isForceRunAfter`。macOS では Squirrel.Mac がインストールする)。インストールは自分でパイプラインを止めるので、[src/app-quit.ts](../src/app-quit.ts) の終了のハンドラーは、この終了には手を出さない (`before-quit-for-update` が印になる)。その後に起きた updater のエラーは、SSE の `update-error` イベントでページに届く
- **設定**: `[update] check_at_launch` を書くのは `POST /api/update/settings` だけ。`POST /api/config` は、本文に何があっても、メモリ上の値を保つ
- **ドラフトは配信されない**: electron-updater はドラフトのリリースを検出しないので、`release.yaml` が作るドラフトは、GitHub 上で **手動で公開** する必要がある
- **macOS では署名が必須**: 署名の無い差分の適用は、Gatekeeper が拒否する
- **リリースの成果物**: リリースに `latest.yml` / `latest-mac.yml` / `*.blockmap` があると、差分更新ができる。electron-updater の macOS の更新は zip からインストールし、DMG を使わないので、macOS のターゲットには `dmg` と並べて `zip` を残す
- **アップロード**: `release.yaml` で softprops/action-gh-release が上げるものを electron-builder が二重に上げないように、`dist:*` のスクリプトは `--publish=never` を指定する

### macOS の自動更新の最低 OS の判定

[build/set-min-system-version.cjs](../build/set-min-system-version.cjs) は、`dist:mac` / `dist:mac:unsigned` の中で、生成された `dist/latest-mac.yml` に `minimumSystemVersion` を足す。それより古い OS の端末は、起動できないビルドをダウンロードする代わりに、更新を断られる。

- electron-builder は、このフィールドを自分では書かない。`mac.minimumSystemVersion` はアプリの `LSMinimumSystemVersion` を設定するだけで、`releaseInfo` のスキーマは `additionalProperties: false` なので、設定からは渡せない
- electron-updater の `checkIfUpdateSupported()` は、このフィールドを `os.release()` と比べる。`os.release()` は macOS の製品の版ではなく、Darwin カーネルの版。そのため、足す値は、同梱の Electron が動く最低の macOS に当たる Darwin の版 (スクリプトの `MIN_DARWIN_VERSION`)
- スクリプトは何度走らせても結果が同じ (既にある `minimumSystemVersion` は変えない)。`latest-mac.yml` が無いときは、0 以外の終了コードで失敗する
- [tests/set-min-system-version.test.ts](../tests/set-min-system-version.test.ts) が、この値と、そのすぐ下の境界を固定する

## GitHub Actions でのリリース

リリースは、版上げ PR (`package.json` と `package-lock.json` の版だけを変える PR) のマージで始まる。

1. **タグ付け**: main への push で走った CI (`ci.yaml`) が成功すると、[.github/workflows/tag-release.yaml](../.github/workflows/tag-release.yaml) が、そのコミットの `version` を第 1 親と比べる。変わっていれば、CI が検査したコミットに `vX.Y.Z` のタグを打ち、そのタグの上で [.github/workflows/release.yaml](../.github/workflows/release.yaml) を `workflow_dispatch` で起動する (`GITHUB_TOKEN` で push したタグはワークフローを起動しない)。`version` を変えない push では何もしない
2. **ビルド**: `release.yaml` が、Windows (windows-2022) と macOS (macos-15) でビルドとテストを行う
3. **ドラフトの作成**: ドラフトのリリースを作る。リリースノートは GitHub が生成する (`generate_release_notes: true`)

この流れの前提:

- **マージの方式**: 第 1 親がマージ前の main の先頭になるように、main の ruleset はマージの方式を merge と squash に限る。rebase マージでは、2 つ以上のコミットを持つ版上げ PR で、版上げが最後のコミットに無いときに見落とされる
- **既にあるタグ**: 同じ名前のタグがリモートにあるときは動かさない。それが別のコミットを指していれば、ジョブは失敗する
- **タグの判定は 1 つのスクリプト**: 版の比較とタグの形の判定は [build/release-tag.cjs](../build/release-tag.cjs) にあり、`release.yaml` の `check-event` も同じスクリプトでタグを確かめる
- **`release.yaml` のほかの起動の仕方**: `v*.*.*` のタグを手で push しても起動する。ブランチの上の `workflow_dispatch` はビルドだけを行う (署名の secret があれば macOS のジョブは署名と公証も行い、ビルドはジョブの artifact として残る)
- **macOS の secret**: 名前は `MACOS_` で始まる。一覧は [README.ja.md](../README.ja.md) の「GitHub Actions CI/CD」にある。`MACOS_SIGNING_CERT` が無いときは、自動で `npm run dist:mac:unsigned` に切り替わり、署名も公証も無い DMG を作ってビルドを続ける
- **キーチェーン**: `MACOS_SIGNING_CERT` があるときは、`dist:mac` の前に、証明書を `$RUNNER_TEMP` の下の、消えないキーチェーンに読み込む。electron-builder の `CSC_LINK` の経路は、署名の後に一時キーチェーンを捨てるので、後で動く `notarize-dmg.cjs` が identity を見失う
