import { Inject, Injectable, InjectionToken } from '@angular/core';
import { Clipboard, ClipboardPlugin } from '@capacitor/clipboard';
import { Share, SharePlugin } from '@capacitor/share';

/** Die genutzten Teile der Capacitor-Plugins; per Token austauschbar (Tests mit Fakes, wie STOMP_CLIENT_FACTORY). */
export interface SharePlugins {
  share: Pick<SharePlugin, 'canShare' | 'share'>;
  clipboard: Pick<ClipboardPlugin, 'write'>;
}

export const SHARE_PLUGINS = new InjectionToken<SharePlugins>('SHARE_PLUGINS', {
  providedIn: 'root',
  factory: () => ({ share: Share, clipboard: Clipboard }),
});

export interface ShareRequest {
  title: string;
  text: string;
  /** Titel des Android-Auswahldialogs. */
  dialogTitle: string;
  /** Wird kopiert, wenn natives Teilen nicht verfügbar ist (z. B. Browser ohne Web Share API). */
  fallbackCopyText: string;
}

/** `copied` = Teilen nicht verfügbar, stattdessen `fallbackCopyText` kopiert; `cancelled` = Nutzer hat abgebrochen. */
export type ShareOutcome = 'shared' | 'copied' | 'cancelled' | 'error';

/**
 * Kopieren und natives Teilen (DIV-126) über `@capacitor/clipboard` / `@capacitor/share`. Weist nie zurück und zeigt keine
 * Meldungen – der Aufrufer entscheidet über Toasts.
 */
@Injectable({
  providedIn: 'root'
})
export class ShareService {

  constructor(@Inject(SHARE_PLUGINS) private plugins: SharePlugins) {}

  /** Kopiert Text in die Zwischenablage; `true` bei Erfolg. */
  async copy(text: string): Promise<boolean> {
    try {
      await this.plugins.clipboard.write({ string: text });
      return true;
    } catch (err) {
      console.error('Error copying to clipboard:', err);
      return false;
    }
  }

  /** Öffnet den nativen Teilen-Dialog; ohne Teilen-Möglichkeit wird `fallbackCopyText` kopiert. */
  async share(request: ShareRequest): Promise<ShareOutcome> {
    try {
      const { value: available } = await this.plugins.share.canShare();
      if (!available) {
        return await this.copy(request.fallbackCopyText) ? 'copied' : 'error';
      }
      await this.plugins.share.share({ title: request.title, text: request.text, dialogTitle: request.dialogTitle });
      return 'shared';
    } catch (err) {
      if (isShareCancelled(err)) return 'cancelled';
      console.error('Error sharing:', err);
      return 'error';
    }
  }
}

/**
 * Abbruch durch den Nutzer: Android (Capacitor `SharePlugin`) lehnt mit „Share canceled“ ab, der Browser
 * (`navigator.share` über den Web-Wrapper) mit einer `AbortError`-DOMException.
 */
export function isShareCancelled(err: unknown): boolean {
  if (err instanceof DOMException && err.name === 'AbortError') return true;
  const message = typeof err === 'object' && err !== null ? (err as { message?: unknown }).message : undefined;
  return typeof message === 'string' && message.toLowerCase().includes('share canceled');
}
