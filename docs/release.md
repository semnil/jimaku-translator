# Packaging and release

> 日本語版は [release.ja.md](release.ja.md) を参照してください。

How the installers are built, signed, notarized, released and updated. [README.md](../README.md) has the setup of the signing credentials ("macOS signing and notarization") and what each GitHub Secret holds ("GitHub Actions CI/CD").

## Contents of the package

### `build.fileOptions.files` is a whitelist

`build.fileOptions.files` in `package.json` names what ships: `dist/*.js`, `**/*.js` of each `dist/` subdirectory, `dist/ui/**/*`, `models/**/*`, `config.toml` and `package.json`. Each subdirectory is listed by name, so a new folder under `src/` needs its own entry. Do not widen it to `dist/**/*`. electron-builder writes its output (`*.zip` / `*.dmg` / `latest-mac.yml` etc.) to `dist/`, so the wide pattern pulls the artifacts of past builds into the next build's `app.asar` and about doubles the size with each build.

Before building, [build/clean-dist.cjs](../build/clean-dist.cjs) (`npm run clean:dist`) removes past artifacts from `dist/`: the files `*.dmg` / `*.exe` / `*.zip` / `*.blockmap` / `*.yml` / `*.yaml` / `builder-*` and the folders `mac-arm64` / `mac` / `win-unpacked` / `.icon-icns` / `.icon-ico`. It runs automatically at the start of `dist:win` / `dist:mac` / `dist:mac:app` / `dist:mac:unsigned`.

A healthy `app.asar` is a few MB. When it is larger, `node_modules/.bin/asar extract` + `du -sh` shows what was packed.

### onnxruntime-node is unpacked from the asar

Native `.node` binaries cannot be read from inside an asar, so they are extracted with `build.asar.unpack`.

### `DirectML.dll` and `dxcompiler.dll` are not packaged

`build.fileOptions.files` excludes the two DLLs that onnxruntime-node ships for its GPU execution providers on Windows. The VAD session in [src/audio/vad.ts](../src/audio/vad.ts) names no execution provider and runs on the CPU. Using the DirectML or WebGPU provider needs the DLLs back in the package and their licenses in `build/third-party-licenses/header.txt`.

### `mac.electronLanguages` is limited to en/ja

The language folders (`lproj`) bundled with Electron are empty placeholders, and there is no point in distributing languages other than English and Japanese. `mac.electronLanguages: ["en", "ja"]` leaves the others out, which makes `Frameworks` about 40 MB smaller.

### Third-party licenses

[build/third-party-licenses.cjs](../build/third-party-licenses.cjs) is the `beforePack` hook, so every electron-builder run writes `dist/THIRD_PARTY_LICENSES.txt` before it copies the app and its `extraResources` ([tests/third-party-licenses.test.ts](../tests/third-party-licenses.test.ts)).

- The file is the header and Silero VAD entry in `build/third-party-licenses/header.txt`, then one entry for each npm package that ships: the `package-lock.json` entries that are neither `dev` nor `devOptional`, with the license file found in the installed package. A `name@version` installed at more than one path is listed once
- A package without a license file takes its text from `build/third-party-licenses/<name>.txt` (`{version}` is replaced by the installed version)
- A package with neither, or without a `license` string in its `package.json`, fails the build and is named in the error
- The file is shown on the NSIS installer's license screen and copied to the app's resources through `fileOptions.extraResources`

## Windows exe icon and version info

electron-builder 27 rewrites the exe's version resources after `afterPack` (`OriginalFilename` empty, a 4-part `ProductVersion`, `Copyright ©`). [build/win-version-info.cjs](../build/win-version-info.cjs) therefore runs as the `artifactBuildStarted` hook when the NSIS target starts, which is after that rewrite and before NSIS packs the app directory. It writes the icon and version info with rcedit: `Copyright (C) <year> semnil`, `OriginalFilename` = `Jimaku Translator.exe`, `FileVersion` / `ProductVersion` = the `package.json` version.

[build/afterPack.cjs](../build/afterPack.cjs) records each Windows app for the hook, and the hook fails the build when the NSIS target starts with nothing recorded ([tests/win-version-info.test.ts](../tests/win-version-info.test.ts)).

## macOS

### macOS signing and notarization

After the build, `npm run dist:mac` runs these steps in order:

1. electron-builder signs the `.app` with a Developer ID Application certificate, with the hardened runtime and the entitlements in `build/entitlements.mac.plist`. `notarize: true` notarizes and staples the `.app`
2. [build/set-min-system-version.cjs](../build/set-min-system-version.cjs) adds the minimum OS to `dist/latest-mac.yml` ("macOS auto-update minimum-OS guard" below)
3. [build/notarize-dmg.cjs](../build/notarize-dmg.cjs) handles the DMG, which electron-builder does not sign or notarize: sign → `notarytool submit --wait` → `stapler` → `spctl` verification. It signs with the Developer ID Application identity of `APPLE_TEAM_ID`, which [build/signing-identity.cjs](../build/signing-identity.cjs) finds in the keychain search list with `security find-identity` ([tests/signing-identity.test.ts](../tests/signing-identity.test.ts))
4. [build/refresh-dmg-update-info.cjs](../build/refresh-dmg-update-info.cjs) rewrites the sha512 and size of the DMG entry in `latest-mac.yml` from the final DMG. It runs last because signing and stapling change the DMG after electron-builder wrote `latest-mac.yml` ([tests/refresh-dmg-update-info.test.ts](../tests/refresh-dmg-update-info.test.ts))

The credentials `APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID` come from `.env` through `node --env-file-if-exists=.env`. Keep `.env` with LF line endings: with CRLF, `\r` gets appended to the end of `APPLE_APP_SPECIFIC_PASSWORD` when the file is `source`d, and notarytool returns 401.

### macOS Local Network permission

On macOS, unicast TCP to a LAN address (OBS WebSocket on another PC) is refused until the user allows the app under Local Network. Two pieces make the permission prompt appear for this app, and both are needed:

- **An `LC_UUID` of its own**: the system looks the permission up by the main executable's `LC_UUID`. Electron's prebuilt binary has the same `LC_UUID` in every app built with the same Electron version, so [build/afterPack.cjs](../build/afterPack.cjs) writes a random `LC_UUID` into the main executable before electron-builder signs it. With the shared `LC_UUID` the request is attributed to `com.github.Electron` and no prompt appears for this app
- **Traffic that raises the prompt**: the prompt appears only for mDNS / multicast / broadcast traffic, so `primeLocalNetworkPermission()` in [src/electron.ts](../src/electron.ts) sends one DNS-SD query to the mDNS multicast group (UDP 5353) and starts `/usr/bin/dns-sd -B` for a moment once the app is ready

`mac.extendInfo.NSLocalNetworkUsageDescription` in `package.json` is the text of the prompt.

### macOS Tahoe Liquid Glass icon

For an Electron 40+ app linked with the macOS 26 SDK, the Liquid Glass UI judges an app that has only an `.icns` to have a "legacy icon" and shows it surrounded by a white squircle plate.

- To be recognized as Tahoe-native, the Asset Catalog (`Assets.car`) needs `IconGroup` / `IconImageStack` / `PackedImage` entries. They are produced only when an `.icon` bundle (`AppIcon.icon/icon.json` + `Assets/*.png`) is compiled with `xcrun actool --include-all-app-icons --target-device mac`. `.xcassets/AppIcon.appiconset/` only produces an `Icon Image` entry and is treated as legacy
- `mac.fileOptions.extraResources` places `Assets.car` in `Resources/`, and `mac.extendInfo.CFBundleIconName=AppIcon` refers to it
- [build/generate-icon.py](../build/generate-icon.py) generates `build/icon.{png,ico,icns}` + `build/Assets.car` in one go. The PNG/ICNS/`Assets.car` body is the Liquid Glass squircle with a radius of 22.5%, and only the ICO uses the legacy radius of 18.75%. The `.icns` is kept alongside for macOS before Tahoe
- Verify with `xcrun assetutil --info Assets.car` that `IconGroup` etc. appear

## Auto-update

`electron-updater` refers to GitHub Releases as the `publish` provider.

- **Setup**: `initAutoUpdater()` ([src/updater.ts](../src/updater.ts)) sets `autoDownload: false` + `autoInstallOnAppQuit: true` and returns the `UpdateController` ([src/update-controller.ts](../src/update-controller.ts)) that `createServer()` drives through `/api/update/*`. It returns null when `app.isPackaged` is false, and CLI mode passes none, so `GET /api/update/status` answers `supported: false` there
- **Launch check**: the GUI page runs it after `/api/config` has loaded, so that the confirm uses the configured language. When `launch_pending` is true (an updater, `[update] check_at_launch` on, and no launch check yet in this process) the page posts `/api/update/check` with `launch: true`. The server runs the launch check once per process, so a window reload does not repeat it
- **Asking**: when a newer version is offered, `window.confirm` asks to update now. Declining downloads nothing, and the next launch check or "Check now" asks again
- **Installing**: accepting posts `/api/update/install`, which downloads the offered version (again on a retry; electron-updater reuses a valid cached file), answers, awaits the stop that `stopPipelineOnQuit()` returns (at most 5 s, shared with the quit handler), then calls `quitAndInstall(true, true)` (`isSilent`, `isForceRunAfter`; on macOS Squirrel.Mac installs it). The install stops the pipeline itself, so the quit handler in [src/app-quit.ts](../src/app-quit.ts) leaves that quit alone (it is marked by `before-quit-for-update`). An updater error raised after that reaches the page as the SSE event `update-error`
- **The setting**: `[update] check_at_launch` is written only by `POST /api/update/settings`. `POST /api/config` keeps the in-memory value whatever the body says
- **Drafts are not offered**: electron-updater does not detect draft releases, so the draft that `release.yaml` creates has to be **published manually** on GitHub
- **Signing is required on macOS**: Gatekeeper rejects applying an unsigned difference
- **Release artifacts**: `latest.yml` / `latest-mac.yml` / `*.blockmap` in the release enable differential updates. The macOS targets keep `zip` beside `dmg`, because electron-updater's macOS updater installs from the zip and does not use the DMG
- **Uploads**: the `dist:*` scripts specify `--publish=never`, so that electron-builder does not upload what softprops/action-gh-release uploads in `release.yaml`

### macOS auto-update minimum-OS guard

[build/set-min-system-version.cjs](../build/set-min-system-version.cjs) injects `minimumSystemVersion` into the generated `dist/latest-mac.yml` in `dist:mac` / `dist:mac:unsigned`. Hosts below it are refused the update instead of downloading a build that cannot launch.

- electron-builder does not write this field itself: `mac.minimumSystemVersion` only sets the app's `LSMinimumSystemVersion`, and the `releaseInfo` schema is `additionalProperties: false`, so the field cannot go through the config
- electron-updater's `checkIfUpdateSupported()` compares the field against `os.release()`, which is the Darwin kernel version, not the macOS product version. The injected value is therefore the Darwin version of the bundled Electron's minimum macOS (`MIN_DARWIN_VERSION` in the script).
- The script is idempotent (it leaves an existing `minimumSystemVersion` untouched) and fails with a non-zero exit if `latest-mac.yml` is missing
- [tests/set-min-system-version.test.ts](../tests/set-min-system-version.test.ts) locks the value and the boundary just below it

## GitHub Actions release

Merging a version-bump PR (a PR that changes only the version in `package.json` and `package-lock.json`) is the starting point of a release.

1. **Tagging**: when CI (`ci.yaml`) succeeds on a push to main, [.github/workflows/tag-release.yaml](../.github/workflows/tag-release.yaml) compares that commit's `version` with its first parent. If it changed, the workflow tags the commit CI checked with `vX.Y.Z` and starts [.github/workflows/release.yaml](../.github/workflows/release.yaml) on the tag with `workflow_dispatch` (a tag pushed with `GITHUB_TOKEN` does not start workflows). A push that does not change `version` does nothing
2. **Building**: `release.yaml` builds and runs the tests on Windows (windows-2022) and macOS (macos-15)
3. **Drafting**: it creates a draft release, with release notes that GitHub generates (`generate_release_notes: true`)

What the flow relies on:

- **Merge methods**: so that the first parent is the tip of main before the merge, main's ruleset limits the merge methods to merge and squash. With a rebase merge, a version-bump PR with 2 or more commits is missed when the bump is not the last commit
- **Existing tags**: a tag with the same name that already exists on the remote is not moved, and if it points to a different commit, the job fails
- **One script for tags**: the version comparison and the tag-shape check live in [build/release-tag.cjs](../build/release-tag.cjs), and `check-event` in `release.yaml` also checks the tag with the same script
- **Other ways to start `release.yaml`**: a manual push of a `v*.*.*` tag starts it too. `workflow_dispatch` on a branch only builds (the macOS job still signs and notarizes when the signing secrets are set, and the builds stay as the jobs' artifacts)
- **macOS secrets**: their names start with `MACOS_`; the list is in [README.md](../README.md) "GitHub Actions CI/CD". When `MACOS_SIGNING_CERT` is not set, the job falls back automatically to `npm run dist:mac:unsigned`, which produces a DMG without signing or notarization, and the build continues
- **Keychain**: when `MACOS_SIGNING_CERT` is set, the certificate is imported into a persistent keychain under `$RUNNER_TEMP` before `dist:mac` runs. electron-builder's `CSC_LINK` path discards its temporary keychain after signing, and the later `notarize-dmg.cjs` would lose the identity
