import { signal, WritableSignal } from '@angular/core';
import { ModalController, ModalOptions } from '@ionic/angular';
import { TranslateService } from '@ngx-translate/core';
import { JOIN_CONTEXT_LOST_ROLE } from './group-join-sheet-roles';
import { GroupJoinSheetComponent } from './group-join-sheet.component';

const TITLE_KEY = 'groups.join.title';

/** Laufende Nummer für eindeutige Modal-IDs der Beitritts-Sheets. */
let sheetSeq = 0;
/** Laufende Nummer der Öffnungsversuche; `openToken` ist der gerade offene bzw. sich öffnende Versuch (Sperre). */
let openSeq = 0;
let openToken: number | null = null;

/**
 * Modal-Optionen „Gruppe beitreten“ (DIV-127): inhaltshohes Bottom Sheet ohne Breakpoints wie „Gruppe hinzufügen“
 * (`bottom-sheet`/`bottom-sheet-auto`, src/theme/bottom-sheet.scss). Dialog-Beschriftung per `aria-label` (Titel; Ionic
 * überträgt aus `htmlAttributes` nur `aria-label` und `role` auf das Dialog-Element).
 *
 * `canDismiss` (Ionic prüft es auch beim programmatischen dismiss()):
 * - Kontext verloren (`JOIN_CONTEXT_LOST_ROLE`): immer schließen, auch während des Beitritts,
 * - während des Beitritts (`saving`): kein Schließen (X, Abbrechen, Backdrop, Hardware-Back),
 * - sonst schließen.
 */
export function groupJoinSheetModalOptions(
  isCurrent: () => boolean, saving: WritableSignal<boolean>, label: string,
): ModalOptions {
  const id = `group-join-sheet-${++sheetSeq}`;
  return {
    id,
    component: GroupJoinSheetComponent,
    componentProps: { modalId: id, isCurrent, saving },
    cssClass: ['bottom-sheet', 'bottom-sheet-auto', 'group-join-sheet'],
    htmlAttributes: { 'aria-label': label },
    canDismiss: async (_data?: unknown, role?: string) => role === JOIN_CONTEXT_LOST_ROLE || !saving(),
  };
}

/**
 * Öffnet „Gruppe beitreten“ (Gruppenauswahl im Header, Seitenmenü). Weist nie zurück.
 * - `isCurrent`: Kontext des Aufrufers (`groupSelectGuard`, beim Tipp erzeugt). Ist er schon ungültig, öffnet nichts;
 *   nach `create()` wird das Modal entfernt statt präsentiert; nach `present()` wieder geschlossen (ohne Fokus).
 * - Sperre: solange ein Beitritts-Sheet offen ist oder sich öffnet, bleibt ein weiterer Aufruf (Doppeltipp) ohne
 *   Wirkung. Sie endet mit dem Schließen des Sheets und nach einem Fehler oder Abbruch vor `present()`.
 * - Titel per `instant()`: Beide Einstiege liegen in schon übersetzten Oberflächen, die Sprache ist also geladen.
 * - Fokus ins Codefeld nach `present()` (Muster `openGroupFormSheet`).
 */
export async function openGroupJoinSheet(
  modalCtrl: ModalController, isCurrent: () => boolean, translate: Pick<TranslateService, 'instant'>,
): Promise<void> {
  if (openToken !== null) return;
  const token = ++openSeq;
  openToken = token;
  const release = () => {
    if (openToken === token) openToken = null;
  };
  let modal: HTMLIonModalElement | undefined;
  let presented = false;
  try {
    if (!isCurrent()) return;
    modal = await modalCtrl.create(groupJoinSheetModalOptions(isCurrent, signal(false), translate.instant(TITLE_KEY)));
    if (!isCurrent()) {
      modal.remove();
      return;
    }
    modal.onDidDismiss().then(release, release);
    await modal.present();
    presented = true;
    if (!isCurrent()) {
      await modal.dismiss(undefined, JOIN_CONTEXT_LOST_ROLE);
      return;
    }
    await (modal.querySelector('ion-input.invitation-code-input') as HTMLIonInputElement | null)?.setFocus();
  } catch (err) {
    console.error('Beitritts-Sheet konnte nicht geöffnet werden:', err);
    if (!presented) modal?.remove();
  } finally {
    if (!presented) release();
  }
}
