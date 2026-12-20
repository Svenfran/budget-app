import { InjectionToken } from '@angular/core';
import { App } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';

/**
 * Tatsächlich installierte App-Version (DIV-151), angezeigt in den Einstellungen.
 * - `native`: versionName (z. B. `0.1.0`, dev-Flavor `0.1.0-dev`) und versionCode als `build` aus der APK.
 * - `web`: Browser (`npm start`), dort gibt es keine installierte Version.
 * - `unavailable`: nativ, aber `App.getInfo()` ist fehlgeschlagen oder lieferte keine Werte.
 */
export type InstalledAppInfo =
  | { kind: 'native'; version: string; build: string }
  | { kind: 'web' }
  | { kind: 'unavailable' };

/** Der Teil von `App.getInfo()`, den die Anzeige braucht. */
export type AppInfoReader = () => Promise<{ version: string; build: string }>;

/**
 * Liest die installierte Version. Wirft nie: ein Fehler nativ wird zu `unavailable`, damit die Einstellungen nicht
 * fälschlich den Browser-Hinweis zeigen. Im Browser wird `getInfo` gar nicht aufgerufen (dort nicht implementiert).
 */
export async function loadInstalledAppInfo(native: boolean, getInfo: AppInfoReader): Promise<InstalledAppInfo> {
  if (!native) {
    return { kind: 'web' };
  }
  try {
    const { version, build } = await getInfo();
    if (!version || !build) {
      return { kind: 'unavailable' };
    }
    return { kind: 'native', version, build };
  } catch (err) {
    console.warn('App-Version nicht lesbar', err);
    return { kind: 'unavailable' };
  }
}

/** Einmal pro App-Lauf gelesene Version; in Tests per Provider ersetzbar (Capacitor-Proxies lassen sich nicht spyOn-en). */
export const APP_INFO = new InjectionToken<Promise<InstalledAppInfo>>('APP_INFO', {
  providedIn: 'root',
  factory: () => loadInstalledAppInfo(Capacitor.isNativePlatform(), () => App.getInfo()),
});
