# Release version tool (DIV-151)

`version.json` in the repo root is the single source of the product version and the Android `versionCode`:

```json
{
  "version": "0.1.0",
  "androidVersionCode": 10
}
```

- `version`: SemVer `MAJOR.MINOR.PATCH`, no suffix (no `-SNAPSHOT`, no build metadata).
- `androidVersionCode`: integer from 1 to 2,100,000,000.

The tool keeps the other version fields in sync with it and reports any drift. It is plain Node (≥ 22) without
dependencies, like `tools/demo-data`.

## Commands

Run from the repo root:

```sh
node tools/release/version.mjs check                       # compare version.json with all targets
node tools/release/version.mjs set 0.2.0                   # set the version, keep the versionCode
node tools/release/version.mjs set 0.2.0 --bump-code       # set the version and versionCode + 1
```

`check` exits with `0` when everything matches, `1` on drift or an invalid file and `2` on a usage error. Each
drifting target is listed separately.

## Sync targets

| File | Field |
|---|---|
| `ionic-frontend/package.json` | `version` |
| `ionic-frontend/package-lock.json` | `version` and `packages[""].version` |
| `spring-backend/pom.xml` | project `<version>` (not the parent's) |

`set` reads every target first and writes nothing if one of them can't be read. JSON files keep their indentation
and line endings; in `pom.xml` only the project version text is replaced.

Android is not a sync target: `ionic-frontend/android/app/build.gradle` reads `versionName` and `versionCode` from
`version.json` itself and fails the build if the file is missing or a value is invalid (the `dev` flavor appends
`-dev`). `check` only verifies the structure of `build.gradle`: it must reference `../../version.json` and must not
contain a `versionCode`/`versionName` literal. Which values really end up in an APK is read from the built APK at
release time (see `RELEASE.md`), e.g. with `aapt dump badging <apk>` or `apkanalyzer manifest version-code <apk>`.

The backend can't read `version.json` at build time (the Railway Docker build context is `spring-backend/`), so its
version comes from the synced `pom.xml`. Spring Boot logs it on startup (`Starting … v0.1.0`).

## Tests

```sh
cd tools/release
npm test
```
