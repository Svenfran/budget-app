# Releases

How a Divvy release is made: manually, from one tested commit on `main`, with an explicit production approval.
Merging to `main` is **not** a release. (DIV-151)

## When to release

Day-to-day work stays as it is: story → feature branch → PR with a green `CI result` → merge to `main`. A merge
deploys nothing and doesn't touch the version; merged changes wait on `main` for the next release.

A release is made when users should get something, at whatever pace suits (after each story or batched):

| Case | Example | Release |
|---|---|---|
| a backend change should go live | endpoint bugfix, new validation | backend-only, `--no-apk` |
| a new app version should reach users | new page, UI fix, new translation | with APK, `--apk` |

Every release deploys the backend, an APK release too. Choosing the version (SemVer):

- **patch** (`0.1.0` → `0.1.1`): fixes only;
- **minor** (`0.1.0` → `0.2.0`): new features;
- **major** (`1.0.0`): once the app is considered stable.

Keep in mind:

- **`main` must always be releasable.** "Deploy Latest Commit" takes the newest commit of `main`, and there is no
  release branch, so a fix can't be released without the other changes merged before it. Don't merge unfinished work.
- **Backend before app:** an APK that needs a backend change relies on step 6 running before step 7.
- **Installed apps keep working:** a backend release must stay compatible with the APK users have installed
  (step 1, API compatibility).
- **Auto-deploy stays off** (see [Railway](#railway)), and APKs are only built and distributed from `--apk` releases.

## Versions

`version.json` in the repo root is the single source of truth:

```json
{
  "version": "0.1.0",
  "androidVersionCode": 10
}
```

- **`version`** – SemVer `MAJOR.MINOR.PATCH` without suffix, shared by app, backend and Android. It appears as
  `ionic-frontend/package.json`/`package-lock.json` version, `spring-backend/pom.xml` project version (logged on
  startup as `Starting … v0.1.0`), Android `versionName` (dev flavor: `0.1.0-dev`) and in the app's settings.
- **`androidVersionCode`** – integer, strictly increasing **per published APK**. A backend-only release keeps it.
- `node tools/release/version.mjs set <version> [--bump-code]` changes the version (and the code) everywhere;
  `node tools/release/version.mjs check` reports drift. CI runs the check on every PR and push to `main` (job
  `Version`, required through `CI result`). Details: [`tools/release/README.md`](tools/release/README.md).

### versionCode rules

- An APK release (`--apk`) needs a code **greater** than every earlier release tag's code (`set … --bump-code`).
- A backend-only release (`--no-apk`) keeps the code **equal** to the highest earlier release tag's code.
- Never build or publish an APK from a `--no-apk` release. The next APK gets its own release with `--apk`.
- The code must also be greater than every APK **ever distributed**, including APKs from before DIV-151. The start
  value 10 is based on the git history (`versionCode` was always `1`) and the owner's confirmation that it was never
  changed by hand, so every APK distributed before DIV-151 had code 1. APKs built outside the repo can't be
  reconstructed; that gap stays.
- Android refuses to install a lower code over a higher one: fix a broken APK with a new release and a higher
  code, never with a downgrade.

### What the release check proves – and what it doesn't

`check --pre-release` and `check --release` compare against **all** release tags (`v<MAJOR>.<MINOR>.<PATCH>`, local
and remote, reachable from `HEAD` or not). A tag starting with `v` and a digit counts as a release tag:
one with an invalid version or without a matching `version.json` is an error. Other tags such as
`legacy-ionic-frontend` (or `v` followed by a letter) are ignored.

They do **not** prove that the code is greater than APKs distributed outside these tags (before DIV-151 or built by
hand), and they can't stop someone from building an APK from a `--no-apk` tag. Both are covered by the checklist
below (step 1 and step 6). The CI status of the release commit is checked in step 3, not by the tool.

## Branches

- Work happens on feature branches (`feature/DIV-123-…`) and reaches `main` via a PR with a green `CI result`.
- There is no release branch. A release is a commit on `main` plus an annotated tag `v<version>` on it.
- **One release at a time:** from step 2 until the tag is pushed, no other release runs.

## Release checklist

Run the commands from the repo root. Keep the release commit's full SHA at hand from step 2 on.

1. **Prepare the version bump** on a feature branch and merge it to `main` via PR:
   - backend-only: `node tools/release/version.mjs set <version>` (code unchanged);
   - with APK: `node tools/release/version.mjs set <version> --bump-code`.
   - Scope: what changes for users, which backend and app changes are included.
   - **API compatibility:** does the backend still work with the APK that users have installed (highest distributed
     code, see above)? If not, the APK must be published first or the backend change must stay compatible.
   - **Liquibase:** are there new changesets? Note their rollback path (can an earlier backend run on the new schema?).
2. **Check the release commit:**
   ```sh
   git checkout main
   git pull --ff-only
   node tools/release/version.mjs check --pre-release --apk     # or --no-apk
   git rev-parse HEAD                                           # note the SHA
   ```
   The check fetches `origin/main` and all tags itself (no shallow clones) and fails unless the working tree is clean,
   `HEAD` is `origin/main`, the tag doesn't exist yet and the versionCode rules hold.
3. **CI for exactly this SHA is green:** the `push` run of `CI` on `main` for the noted SHA succeeded, e.g.
   `gh run list --workflow CI --branch main --commit <SHA>` shows `success`. A green PR run is not enough (it may
   have tested another commit). If `main` moved or the release is retried, repeat steps 2–3 for the new SHA.
4. **Database backup:** check that a current backup of the production database exists. Mandatory before risky
   migrations.
5. **Production approval:** approve scope, version, `--apk`/`--no-apk` and the noted SHA explicitly. Note date and
   SHA for the tag message. A different SHA needs a new approval.
6. **Deploy the backend from exactly this SHA** (Railway, auto-deploy disabled, see below):
   - Right before deploying, check that `main` hasn't moved: `git fetch origin main` and
     `git rev-parse origin/main` must still print the noted SHA. Merge nothing to `main` until step 6 is done.
   - Check for staged service changes (Railway shows a **Deploy** button for them, see [Railway](#railway)). Only
     changes that belong to this approved release may go live with it. If there are unknown or unclear staged
     changes, stop: write them down and decide how to handle them before deploying anything. Apply the approved
     ones **without** deploying: hold **Alt** so the button reads **Apply**, click it, and check that no new
     deployment appeared. Then deploy with the next bullet.
   - Railway backend service → Command Palette (`Ctrl+K`) → **Deploy Latest Commit**. This always deploys the
     newest commit of `main`; there is no way to pick a SHA. Use exactly one deploy action, so exactly one new
     deployment appears.
   - Railway shows the commit **message**, not the SHA: the new deployment must show the message of
     `git log -1 --format=%s <SHA>`. If it shows another commit, more than one new deployment appears or the
     deployment shows unexpected settings, stop and don't deploy again: check [Rollback](#rollback) (database
     compatibility first), decide how to continue, and start again at step 2.
   - The deploy log says `Starting … v<version>`, `The following 1 profile is active: "prod"` and
     `Started BudgetAppApplication in … seconds`.
   - Smoke test: log in with the installed app, open a group, add and delete a purchase. `/actuator/health` needs a
     login: opened in a browser it answers **401** (expected); the app calls it with its token, so a passing smoke
     test covers it.
   - Open `GET /api/app/config` in a browser (public, no login): `backendVersion` must be the release version. A
     `null` means the image was built without Maven's build info – stop and check the build. `android` is unchanged
     by the release (see [App configuration](#app-configuration-div-152)).
7. **APK (only with `--apk`):** build from the same SHA and read its values:
   ```sh
   cd ionic-frontend
   npm run android:prod:apk
   aapt dump badging android/app/build/outputs/apk/prod/release/app-prod-release.apk   # or: apkanalyzer manifest version-code|version-name <apk>
   cd ..                                                        # back to the repo root for step 8
   ```
   `versionCode` and `versionName` must match `version.json`. Hand the APK over to the website release (DIV-144,
   see below).
8. **Tag the release** with the result (template below), then check and push it:
   ```sh
   git tag -a v<version> <SHA> -F ../tag-message.txt             # message file outside the repo (clean tree)
   node tools/release/version.mjs check --release --apk          # or --no-apk; HEAD must be the SHA
   git push origin v<version>
   git ls-remote --tags origin v<version>                        # must print refs/tags/v<version>
   ```
   If `check --release` or the push reports a conflict (same tag or a higher one in the remote), stop: find out
   whether a rollback is needed and write the outcome down. **Tags are never moved or rewritten.**

A failed release (smoke test or APK check fails) gets **no tag**. Fix it and release a new patch version.

### Tag message template

```text
Release v<version>

Date: <YYYY-MM-DD>
Commit: <SHA>
Approved: <date> by <who>, scope: <short scope>
Backend: v<version> deployed, startup log ok
APK: versionCode <code> built, handed over to website release   | or: no APK (backend-only)
Migrations: <none | changeset ids, rollback path>
Smoke test: <ok | details>
```

## Website hand-off (DIV-144)

The APK is published on the website by the website release process (DIV-144). It uses the values from
`version.json` (`version`, `androidVersionCode`) and validates signature, package id, versionCode and SHA-256 there;
this repo has no second APK pipeline. A minimum app version (DIV-152/153) is only raised after the new APK is verified
to be available for download. A later website publication is documented there, not in the tag message.

## App configuration (DIV-152)

`GET /api/app/config` is public and tells the app which APK is current and which is the oldest still supported:

```json
{"backendVersion": "0.2.0", "android": {"latestVersion": "0.2.0", "latestVersionCode": 11,
 "minSupportedVersionCode": 10, "downloadUrl": "https://<website>/download"}}
```

- `backendVersion` comes from the build (Maven `build-info`), so it changes with every backend release by itself.
- `android` comes only from these Railway variables of the backend service; without them it is `null`:

  | Variable | Meaning |
  |---|---|
  | `APP_ANDROID_UPDATE_ENABLED` | `true` turns the Android block on; missing, empty or `false` = off |
  | `APP_ANDROID_LATEST_VERSION` | `version` of the newest **published** APK (as in `version.json` of its release) |
  | `APP_ANDROID_LATEST_VERSION_CODE` | its `androidVersionCode` |
  | `APP_ANDROID_MIN_SUPPORTED_VERSION_CODE` | oldest versionCode that still works with the backend, ≤ latest |
  | `APP_ANDROID_DOWNLOAD_URL` | the website's download page (`https://<website>/download`), never the APK file |

- **Validation:** when on, every value must be valid (non-empty version, positive codes, min ≤ latest, `https` URL
  whose host is listed in `app.android-update.allowed-download-hosts` in `application-prod.properties`), otherwise
  the backend **does not start**. An invalid `APP_ANDROID_UPDATE_ENABLED` (e.g. `ture`) also stops the start.
- **Allowed download hosts:** the list is empty until the website domain is fixed, so the block can't be turned on
  before that. Adding the domain is a normal code change (PR, review, release); it is not a Railway variable.
- **When to change the values:**
  - Turn the block on or raise `LATEST_*` only **after** the new APK is verified to be downloadable from the website
    (DIV-144). `LATEST_*` always describes the published APK, never a build that isn't online yet.
  - Raise `MIN_SUPPORTED_VERSION_CODE` only when older apps really can't work with the backend any more, and only
    after the APK that replaces them is published. It never follows the backend version: a backend-only release
    changes none of these values.
  - Enforcing the minimum version on requests is DIV-154; until then the value only drives the app's update hint.
- **What the app does with them (DIV-153)**, comparing its own `versionCode` (Android only; the browser checks nothing):
  - `versionCode < MIN_SUPPORTED_VERSION_CODE`: a full-screen "update required" screen that can't be skipped (back
    exits the app); the app stops its WebSocket, resync and resends of checked shopping items, keeps all data and
    the login, and resumes once a check no longer requires the update.
  - `MIN_SUPPORTED_VERSION_CODE ≤ versionCode < LATEST_VERSION_CODE`: a dialog "update available" with "Later"
    (silences exactly this `LATEST_VERSION_CODE` on the device; a higher one asks again) and "Update now".
  - `versionCode ≥ LATEST_VERSION_CODE` or `android: null`: nothing.
  - Both buttons open `DOWNLOAD_URL` in the external browser; the app never installs an APK itself.
  - The app checks on start, on resume (at most once per hour, immediately after a failed check), on WebSocket
    reconnect after a failed check and via "Check for updates" in the profile. A new value therefore reaches an open
    app only at its next start or resume an hour after its last check – allow for that before a backend that old
    apps can't use goes live.
  - The last valid answer is stored on the device: a known required update stays even offline or while the
    endpoint fails; an unreachable or invalid answer never creates a new one. Setting `android` back to `null` or
    lowering `MIN_SUPPORTED_VERSION_CODE` lifts it at the next successful check.
- **How to change them:** a variable change is a service setting change (see [Railway](#railway)): it is staged and
  goes live with a deployment. Change the variables, deploy, and check that the new deployment shows the same commit
  message as the running one (if `main` moved, don't deploy a newer commit this way – stop and decide). Then check
  the startup log and open `/api/app/config`: `android` must show exactly the new values, `downloadUrl` must open the
  website's download page, and the version and versionCode shown there must match `latestVersion`/`latestVersionCode`;
  download the APK once. Note the change (date, values) in the next release's tag message.
- **If the backend doesn't start** after a change, the log names the invalid property. Fix the variable or use
  [Rollback](#rollback), which restores the previous variables.

## Railway

- The backend service builds `spring-backend/` (Root Directory `/spring-backend`) from the GitHub branch `main`.
- **The configuration lives only in the Railway service settings.** There is no `railway.json` or `railway.toml`
  (Railway stops reading these Config as Code files on 2027-01-01) and no Infrastructure as Code (DIV-159). The
  settings:
  - Builder: Dockerfile, automatically detected (`/spring-backend/Dockerfile`).
  - Custom start command: **empty**, so the image's `ENTRYPOINT` starts the app with `--spring.profiles.active=prod`.
    Keep it empty.
  - No config file path, no healthcheck path.
  - Watch paths: `/spring-backend/**`.
- Changing a service setting stages it. Railway then shows a **Deploy** button, which applies the staged changes
  *and* redeploys; holding **Alt** turns it into **Apply**, which applies them without a new deployment. Change
  settings only as part of a release and handle them in step 6.
- **Auto-deploy is disabled** (service settings, "Auto deploys when pushed to GitHub" → Disable), so a merge or push
  to `main` deploys nothing. Watch paths don't matter while it is off. Don't turn it back on: releases are deployed
  only in step 6.

## Rollback

- **Backend:** in the Railway service's deployment list, choose the last good deployment (the previous release) →
  **Rollback** (restores its image *and* its variables) or **Redeploy**. "Deploy Latest Commit" can't deploy an
  older commit. Only roll back if the database schema allows it (Liquibase changesets of the newer release must be
  compatible with the older code, or be rolled back first). Check the startup line and run the smoke test from step 6.
- **APK:** never downgrade. Publish a fix with a higher versionCode.
- Document every rollback (what, why, which commit), e.g. in the next release's tag message.
