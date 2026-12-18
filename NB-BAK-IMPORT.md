# Import .nb-bak

Settings > Backup/Restore > **import .nb-bak backup** (works on Android).
Also accepted by "restore backup" when the file name ends in `.nb-bak`.

* A `.nb-bak` is a plain tar: `app_data/app.db` (SQLite) + `app_data/<page>/result.jpg`.
* Folders (`document.i_is_directory=1`) become folders, nested ones as `a/b`. A folder with the same name is reused.
* Documents get the id `nbbak-<id>`: importing the same backup twice does not duplicate anything.
* Pages come from `result.jpg` (the processed image). The original photo is not in the backup, so crop = whole image.
* Trashed documents/pages and pages whose image is missing from the backup are skipped.
* NOT imported yet: OCR text, notes and markup/annotations.

Code: `app/services/nbBak.ts` (pure mapping, unit tested), `app/services/nbBakImport.ts` (IO),
`plugin-zip` `untar` (native streaming tar reader, Android only).

# Build
`.github/workflows/build-apk.yml`: push a `*.zip` to the repo root -> auto extract -> build arm64 APK -> version +1 on every build.
