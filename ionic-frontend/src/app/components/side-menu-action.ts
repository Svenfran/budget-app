import { MenuController } from '@ionic/angular';

/** ID des Seitenmenüs (`app.component.html`). */
export const SIDE_MENU_ID = 'm1';

/** Läuft gerade eine Menüaktion (Schließen des Menüs oder Öffnen eines Sheets)? Gemeinsam für alle Aktionen. */
let running = false;

/**
 * Seitenmenü-Aktion, die ein Sheet öffnet (DIV-127: „Gruppe beitreten“, „Gruppe erstellen“): erst das Menü vollständig
 * schließen, dann öffnen – so liegen nie Menü und Sheet übereinander. Weist nie zurück.
 *
 * - `isCurrent` erzeugt der Aufrufer **beim Tipp, vor dem ersten await** (`groupSelectGuard`): ein erst nach dem Schließen
 *   erzeugter Guard gälte auch nach Logout/Nutzerwechsel während der Animation. `open` bekommt genau diesen Guard.
 * - Ist der Kontext schon beim Tipp ungültig, passiert nichts; wird er es während des Schließens, öffnet nichts.
 * - `close()` liefert `false`, wenn gerade eine Menüanimation läuft, das Menü schon zu oder deaktiviert ist (auch bei
 *   abgebrochener Animation): dann öffnet nichts. Fehler beim Schließen werden geloggt, es öffnet ebenfalls nichts.
 * - Gemeinsame Sperre: Solange eine Menüaktion läuft, bleibt jede weitere (gleiche oder andere) ohne Wirkung. Sie endet,
 *   wenn `open` abgeschlossen ist, und bei jedem Abbruch oder Fehler.
 */
export async function openAfterMenuClose(
  menuCtrl: Pick<MenuController, 'close'>,
  isCurrent: () => boolean,
  open: (isCurrent: () => boolean) => Promise<unknown>,
): Promise<void> {
  if (running) return;
  running = true;
  try {
    if (!isCurrent()) return;
    const closed = await menuCtrl.close(SIDE_MENU_ID);
    if (!closed || !isCurrent()) return;
    await open(isCurrent);
  } catch (err) {
    console.error('Menüaktion fehlgeschlagen:', err);
  } finally {
    running = false;
  }
}
