/**
 * Öffentliche App-Konfiguration (DIV-152), `GET /api/app/config`; ausgewertet ab DIV-153. Von Hand gespiegelt zu
 * `AppConfigDto`/`AndroidAppConfigDto` im Backend.
 */
export interface AppConfigDto {
  backendVersion: string | null;
  /** `null`, solange das Update-Management im Backend ausgeschaltet ist. */
  android: AndroidAppConfigDto | null;
}

/** Neueste veröffentlichte APK, kleinster noch unterstützter versionCode und die Download-Seite der Website. */
export interface AndroidAppConfigDto {
  latestVersion: string;
  latestVersionCode: number;
  minSupportedVersionCode: number;
  downloadUrl: string;
}
