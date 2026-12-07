# App icon and launch screen assets

Source and pipeline for the Divvy app icon, the Android launch screen and the web favicon (DIV-76).

## Source

`logo.svg` is the single design source: the symbol (blue 3/4 pie outline + detached mint quarter) on a
**transparent** background, `viewBox` 0 0 1024. The comment in the file lists the geometry.

| Value | Where it is set |
|---|---|
| Blue `#4A9BE8`, mint `#5EE6B0` | `logo.svg` |
| Icon and launch background `#0F1B2D` | `assets:generate` script (`package.json`), `android/.../res/values/colors.xml` (`divvy_launch_background`) |
| Window/WebView background before the first web frame `#000000` | `android/.../res/values/colors.xml` (`divvy_window_background`), `capacitor.config.ts` (`backgroundColor`) |

Keep the symbol inside ≈ 74 % of the width: Android shows the logo area with a 16.7 % inset and masks it
(circle, squircle, …); the safe zone is a circle of ≈ 92 % of the logo width.

## Generate

```bash
npm run assets:generate
```

Runs `@capacitor/assets` (Easy Mode, `--android` only) with the background colours above and then copies
the favicons. It writes:

- `android/app/src/main/res/mipmap-{ldpi…xxxhdpi}/ic_launcher.png`, `ic_launcher_round.png` (legacy icons,
  transparent symbol), `ic_launcher_foreground.png`, `ic_launcher_background.png` (adaptive icon layers),
- `android/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml`, `ic_launcher_round.xml`,
- `android/app/src/main/res/drawable*/splash.png` (26 files, light and night with the same dark background),
- `src/assets/icon/favicon.svg` (copy of `logo.svg`) and `src/assets/icon/favicon.png`
  (copy of `mipmap-xxxhdpi/ic_launcher.png`, 192 × 192).

After a run:

1. Check the console output for errors – the tool can end with exit code 0 even if a file failed.
2. The tool rewrites `android/app/src/main/AndroidManifest.xml` and the `mipmap-anydpi-v26` XML files
   (same content, LF line endings). If you compare runs (e.g. by hashes), do that first; then revert these
   formatting-only changes with `git checkout -- <file>`.
3. Build and install with `npm run android:dev` – it syncs, so changes to `capacitor.config.ts` reach the app.
   A plain Gradle build keeps the old Capacitor config.

## Hand-written files (not generated – keep in sync)

| File | Purpose | Update when |
|---|---|---|
| `android/.../res/drawable/ic_launcher_monochrome.xml` | Monochrome layer for themed icons (Android 13+); same paths as `logo.svg` | the geometry of `logo.svg` changes |
| `android/.../res/mipmap-anydpi-v33/ic_launcher.xml`, `ic_launcher_round.xml` | Adaptive icon incl. `<monochrome>`; the tool only writes `-v26`, so these survive every run | the generated v26 files change |
| `android/.../res/values/colors.xml` | Launch and window colours | the background colour changes (also in `package.json`) |
| `android/.../res/drawable/launch_background.xml` | Launch window below Android 12 (navy + logo, 160 dp) | rarely |
| `android/.../res/values/styles.xml`, `values-v31/styles.xml` | Launch theme per API level; `values-v31` must mirror the launch style (styles are replaced per qualifier, not merged) | the launch theme changes |
| `capacitor.config.ts` (`backgroundColor`) | WebView background until the first web frame | the window colour changes |

## Start sequence (Android)

Observed on devices (2026-12-07):

1. **Launch window**
   - Android 12+: system splash on `#0F1B2D` with the adaptive launcher icon (`values-v31/styles.xml`,
     `windowSplashScreenBackground`).
   - Below Android 12: `drawable/launch_background.xml` as window background of the launch theme
     (replaces the core-splashscreen compat window).
2. **Black** (`#000000`): Capacitor switches to `AppTheme.NoActionBar` in `BridgeActivity.onCreate()`; its
   window background and the WebView background (`capacitor.config.ts`) are black, independent of the
   system mode.
3. **App**: `src/index.html` starts with `<body color-theme="dark">`, so the first web frame is dark;
   `ThemeService.init()` then applies the saved theme (light users switch to light here).

The `drawable*/splash.png` files (referenced as `android:background` of the launch theme) are regenerated
by the tool but are not visible in this sequence.

## Limitations

- **iOS:** no iOS project. Later: `npx cap add ios`, then `capacitor-assets generate --ios` from the same `logo.svg`.
- **Web/PWA:** no web app manifest and no service worker, so no PWA, maskable or Apple touch icons are
  generated – only the favicon.
- **Legacy launchers (Android < 8):** the tool generates the legacy icons from the logo without a
  background colour (transparent symbol).
- **Themed icons:** Android 13+ and only in launchers that support them.
- **Launcher masks** differ by vendor; checked on one Android 16 device only.
- **Launch icon below Android 12:** on the tested Android 9 device the logo in the launch window looks
  slightly squeezed horizontally. The cause is unknown (it is not the core-splashscreen mask, which is no
  longer used there); accepted as minor. Android 12+ is not affected.
- **Light app theme:** the start is dark (navy → black) and switches to light when the app has loaded.
