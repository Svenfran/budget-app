import { ModalController, ModalOptions } from '@ionic/angular';
import { TranslateService } from '@ngx-translate/core';
import { firstValueFrom, timeout } from 'rxjs';
import { GroupService } from 'src/app/service/group.service';
import { GroupSelectSheetComponent } from './group-select-sheet.component';

const TITLE_KEY = 'groups.select_sheet.title';
/**
 * Höchstens so lange auf eine noch ladende Sprache warten (ms). Die Öffnungssperre ist währenddessen gesetzt; ohne
 * Grenze würde ein ausbleibender Abruf die Gruppenauswahl dauerhaft blockieren (Codex-Implementierungsreview 3, F-001).
 */
export const TITLE_WAIT_MS = 2000;

/** Laufende Nummer für eindeutige Modal-IDs der Gruppen-Auswahl-Sheets. */
let sheetSeq = 0;
/** Laufende Nummer der Öffnungsversuche; `openToken` ist der gerade offene bzw. sich öffnende Versuch (Sperre). */
let openSeq = 0;
let openToken: number | null = null;

/**
 * Kontext beim Öffnen (DIV-116): gültig, solange dieselbe Anmelde-Sitzung besteht (Logout und erneuter Login desselben
 * Nutzers zählen als Wechsel) und der Nutzer nicht im 0-Gruppen-Zustand ist (dann übernimmt das Onboarding).
 */
export function groupSelectGuard(groupService: Pick<GroupService, 'sessionGuard' | 'hasNoGroups'>): () => boolean {
  const sameSession = groupService.sessionGuard();
  return () => sameSession() && !groupService.hasNoGroups();
}

/**
 * Modal-Optionen „Gruppe auswählen“ (DIV-116): inhaltshohes Bottom Sheet (`bottom-sheet-auto`, src/theme/bottom-sheet.scss)
 * mit Griff und Breakpoints `[0, 1]`, damit es sich nach unten wegwischen lässt (E2). Kein `canDismiss`: das Sheet stellt
 * keinen Request; Backdrop, Hardware-Back und Wischen schließen jederzeit.
 *
 * Dialog-Beschriftung per `aria-label` (Titel des Sheets): Ionic überträgt aus `htmlAttributes` nur `aria-label` und
 * `role` auf das innere Element mit `role="dialog"`; ein `aria-labelledby` bliebe am Host hängen (Codex-Implementierungs-
 * review, F-002).
 */
export function groupSelectSheetModalOptions(isCurrent: () => boolean, label: string): ModalOptions {
  const id = `group-select-sheet-${++sheetSeq}`;
  return {
    id,
    component: GroupSelectSheetComponent,
    componentProps: { modalId: id, isCurrent },
    cssClass: ['bottom-sheet', 'bottom-sheet-auto', 'group-select-sheet'],
    breakpoints: [0, 1],
    initialBreakpoint: 1,
    handle: true,
    htmlAttributes: { 'aria-label': label },
  };
}

/**
 * Titel als Dialog-Beschriftung. Wartet eine noch ladende Sprache ab, sonst bliebe der Schlüssel als Name des Dialogs
 * stehen (`aria-label` ist statisch; Codex-Implementierungsreview 2, F-001). Scheitert das Laden oder dauert es länger
 * als `TITLE_WAIT_MS`, gilt der aktuelle Stand wie bei `instant()`, damit das Sheet trotzdem öffnet.
 */
async function sheetLabel(translate: Pick<TranslateService, 'get' | 'instant'>): Promise<string> {
  try {
    return await firstValueFrom(translate.get(TITLE_KEY).pipe(timeout(TITLE_WAIT_MS)));
  } catch {
    return translate.instant(TITLE_KEY);
  }
}

/**
 * Öffnet „Gruppe auswählen“ aus dem Header der Tabs (DIV-116). Weist nie zurück.
 * - Sperre: solange ein Sheet offen ist oder sich öffnet, bleibt ein weiterer Aufruf (Doppeltipp) ohne Wirkung. Sie
 *   endet mit dem Schließen des Sheets, nach einem Fehler in `create()`/`present()` und nach einem Abbruch.
 * - Kontext (Logout, Nutzerwechsel, keine Gruppen mehr): wird er beim Warten auf die Übersetzung ungültig, öffnet
 *   nichts; nach `create()` wird das Modal entfernt statt präsentiert; nach `present()` wird es wieder geschlossen.
 */
export async function openGroupSelectSheet(
  modalCtrl: ModalController, groupService: GroupService, translate: Pick<TranslateService, 'get' | 'instant'>,
): Promise<void> {
  if (openToken !== null) return;
  const token = ++openSeq;
  openToken = token;
  const release = () => {
    if (openToken === token) openToken = null;
  };
  const isCurrent = groupSelectGuard(groupService);
  let modal: HTMLIonModalElement | undefined;
  let presented = false;
  try {
    if (!isCurrent()) return;
    const label = await sheetLabel(translate);
    if (!isCurrent()) return;
    modal = await modalCtrl.create(groupSelectSheetModalOptions(isCurrent, label));
    if (!isCurrent()) {
      modal.remove();
      return;
    }
    modal.onDidDismiss().then(release, release);
    await modal.present();
    presented = true;
    if (!isCurrent()) await modal.dismiss();
  } catch (err) {
    console.error('Gruppen-Auswahl konnte nicht geöffnet werden:', err);
    if (!presented) modal?.remove();
  } finally {
    if (!presented) release();
  }
}
