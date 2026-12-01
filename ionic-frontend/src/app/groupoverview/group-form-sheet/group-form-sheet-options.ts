import { WritableSignal } from '@angular/core';
import { ModalController, ModalOptions } from '@ionic/angular';
import { GroupOverview } from '../model/group-overview';
import { GROUP_GONE_ROLE } from '../group-sheet-roles';
import { GroupFormSheetComponent, GroupFormSheetMode } from './group-form-sheet.component';

/** Zustand, den der Öffner erzeugt und mit dem Sheet teilt (die Schließ-Sperre liest dasselbe Signal). */
export interface GroupFormSheetState {
  mode: GroupFormSheetMode;
  /** Zu bearbeitende Gruppe (nur `edit`). */
  group?: GroupOverview;
  /** Speichern läuft: Sheet ist gegen Schließen gesperrt. */
  saving: WritableSignal<boolean>;
}

/** Laufende Nummer für eindeutige Modal-IDs. */
let sheetSeq = 0;

/**
 * Modal-Optionen „Gruppe hinzufügen / bearbeiten“ (DIV-80): inhaltshohes Bottom Sheet ohne Breakpoints und Griff wie die
 * Ausgleichszahlung (gemeinsamer Basis-Style `bottom-sheet`/`bottom-sheet-auto`, src/theme/bottom-sheet.scss).
 * `canDismiss` (Ionic prüft es auch beim programmatischen dismiss()):
 * - Gruppe verschwunden (`GROUP_GONE_ROLE`): immer schließen, auch während des Speicherns,
 * - während des Speicherns: kein Schließen (X, Abbrechen, Backdrop, Hardware-Back),
 * - sonst schließen (ohne Rückfrage, das Formular hat nur ein Feld).
 */
export function groupFormSheetModalOptions(state: GroupFormSheetState): ModalOptions {
  const id = `group-form-sheet-${++sheetSeq}`;
  return {
    id,
    component: GroupFormSheetComponent,
    componentProps: { modalId: id, mode: state.mode, group: state.group, saving: state.saving },
    cssClass: ['bottom-sheet', 'bottom-sheet-auto', 'group-form-sheet'],
    canDismiss: async (_data?: unknown, role?: string) => role === GROUP_GONE_ROLE || !state.saving(),
  };
}

/**
 * Öffnet „Gruppe hinzufügen / bearbeiten“ (Gruppenübersicht, Seitenmenü; DIV-77 ersetzt dort die
 * Alerts). Fokus ins Namensfeld nur beim Anlegen: Beim Bearbeiten ändert man oft nur die Währung, die Tastatur soll dann
 * nicht aufgehen.
 *
 * `isCurrent` (optional, DIV-116): Kontext des Aufrufers (z. B. Sitzung beim Öffnen des Gruppen-Auswahl-Sheets). Wird
 * er nach `create()` ungültig, wird das Modal nicht präsentiert, sondern entfernt; nach `present()` wird es wieder
 * geschlossen – jeweils ohne Fokus. Ohne `isCurrent` verhält sich der Opener wie bisher.
 */
export async function openGroupFormSheet(
  modalCtrl: ModalController, state: GroupFormSheetState, isCurrent: () => boolean = () => true,
): Promise<void> {
  const modal = await modalCtrl.create(groupFormSheetModalOptions(state));
  if (!isCurrent()) {
    modal.remove();
    return;
  }
  await modal.present();
  if (!isCurrent()) {
    await modal.dismiss();
    return;
  }
  if (state.mode === 'create') {
    await (modal.querySelector('ion-input.group-name-input') as HTMLIonInputElement | null)?.setFocus();
  }
}
