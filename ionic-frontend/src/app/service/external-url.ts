import { InjectionToken } from '@angular/core';
import { AppLauncher } from '@capacitor/app-launcher';
import { Capacitor } from '@capacitor/core';

/** Öffnet eine URL außerhalb der App; `true` = geöffnet, `false` = nicht möglich. Wirft nie (DIV-153). */
export type ExternalUrlOpener = (url: string) => Promise<boolean>;

/**
 * Nativ über `AppLauncher.openUrl` (Standardbrowser, keine Custom Tabs): `{ completed: false }` – kein Browser kann
 * die URL öffnen – und ein Plugin-Fehler ergeben `false`. Im Browser (`npm start`) ein neuer Tab; `false`, wenn ein
 * Pop-up-Blocker ihn verhindert (`window.open` liefert dann `null`).
 */
export async function openExternalUrl(
  url: string,
  native: boolean,
  launch: (url: string) => Promise<{ completed: boolean }>,
  openWindow: (url: string) => Window | null,
): Promise<boolean> {
  if (!native) {
    const opened = openWindow(url);
    if (opened) opened.opener = null;
    return opened !== null;
  }
  try {
    return (await launch(url)).completed === true;
  } catch (err) {
    console.warn('Externe URL nicht geöffnet', err);
    return false;
  }
}

/** In Tests per Provider ersetzbar (Capacitor-Proxies lassen sich nicht spyOn-en). */
export const OPEN_EXTERNAL_URL = new InjectionToken<ExternalUrlOpener>('OPEN_EXTERNAL_URL', {
  providedIn: 'root',
  factory: () => url => openExternalUrl(url, Capacitor.isNativePlatform(),
    u => AppLauncher.openUrl({ url: u }), u => window.open(u, '_blank')),
});
