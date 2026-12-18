/** Art des Neuladens eines Tabs (DIV-135, Phase 6a): erstes Laden, volles Neuladen oder stilles Neuladen. */
export type TabReloadMode = 'initial' | 'full' | 'silent';

/** Stand der Auslöser des Lade-Effects eines Tabs (Gruppe, Sitzung, Zähler); `memberUpdated` ist der stille Auslöser. */
export type TabReloadTriggers = Readonly<Record<string, number>> & { readonly memberUpdated: number };

/**
 * Bestimmt aus dem vorigen und dem neuen Stand der Auslöser, wie ein Tab neu lädt. Still nur, wenn sich ausschließlich
 * `memberUpdated` geändert hat (Mitgliederänderung, z. B. fremder Beitritt live oder nach dem Resync): die Anzeige bleibt
 * bis zur Antwort stehen. Jede andere Änderung (Gruppe, Sitzung, übrige Zähler, auch zusammen mit `memberUpdated`) lädt
 * voll wie bisher.
 */
export function tabReloadMode(previous: TabReloadTriggers | null, next: TabReloadTriggers): TabReloadMode {
  if (!previous) return 'initial';
  const keys = new Set([...Object.keys(previous), ...Object.keys(next)]);
  const changed = [...keys].filter(key => previous[key] !== next[key]);
  return changed.length === 1 && changed[0] === 'memberUpdated' ? 'silent' : 'full';
}
