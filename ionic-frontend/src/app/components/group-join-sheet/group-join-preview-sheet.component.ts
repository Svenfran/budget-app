import { CommonModule } from '@angular/common';
import { Component, effect, inject, Input } from '@angular/core';
import { IonicModule, ModalController, ModalOptions } from '@ionic/angular';
import { TranslateModule } from '@ngx-translate/core';
import { GroupJoinFlow } from './group-join-flow';
import { GroupJoinPreviewComponent } from './group-join-preview.component';
import { JOIN_CONTEXT_LOST_ROLE, JOIN_SUCCESS_ROLE } from './group-join-sheet-roles';

/** Das Sheet schließt, weil der Flow Schritt 2 verlassen hat (z. B. Code beim Beitritt ungültig/abgelaufen). */
export const PREVIEW_STEP_LEFT_ROLE = 'step-left';

/** Laufende Nummer für eindeutige Modal-IDs. */
let sheetSeq = 0;

/**
 * Vorschau und Bestätigung „Gruppe beitreten“ als Bottom Sheet über der Ersteinrichtung (DIV-128): Die Codeeingabe
 * steht inline auf der Seite, die Vorschau legt sich nach „Einladung prüfen“ darüber. Arbeitet mit dem Flow der Seite
 * (kein eigener Zustand); den Erfolg behandelt die Seite (`onJoined` des Flows). Aufbau und Styles wie das Beitritts-Sheet.
 *
 * Verlässt der Flow Schritt 2 (Code beim Beitritt ungültig/abgelaufen, Meldung dann am Feld), schließt das Sheet selbst.
 * Schließen durch den Nutzer (X, Abbrechen, Backdrop, Hardware-Back) führt die Seite zurück zur Codeeingabe; während
 * des Beitritts ist es gesperrt (`canDismiss`).
 */
@Component({
  selector: 'app-group-join-preview-sheet',
  templateUrl: './group-join-preview-sheet.component.html',
  styleUrls: ['./group-join-sheet.component.scss'],
  standalone: true,
  imports: [CommonModule, IonicModule, TranslateModule, GroupJoinPreviewComponent],
})
export class GroupJoinPreviewSheetComponent {
  @Input({ required: true }) modalId!: string;
  @Input({ required: true }) flow!: GroupJoinFlow;

  private modalCtrl = inject(ModalController);
  private stepLeft = false;

  constructor() {
    effect(() => {
      if (this.flow && this.flow.step() !== 'preview' && !this.stepLeft) {
        this.stepLeft = true;
        this.modalCtrl.dismiss(undefined, PREVIEW_STEP_LEFT_ROLE, this.modalId);
      }
    });
  }

  join(): Promise<void> {
    return this.flow.join();
  }

  /** „Vorschau erneut laden“ nach einem fehlgeschlagenen Neuladen (DIV-135). */
  reloadPreview(): Promise<void> {
    return this.flow.reloadPreview();
  }

  /** X, Abbrechen, Schließen; während des Beitritts gesperrt (canDismiss). */
  close(): void {
    if (this.flow.saving()) return;
    this.modalCtrl.dismiss(undefined, 'cancel', this.modalId);
  }
}

/**
 * Modal-Optionen des Vorschau-Sheets: inhaltshoch wie das Beitritts-Sheet (`bottom-sheet`/`bottom-sheet-auto`).
 * `canDismiss`: Erfolg und Kontextverlust schließen immer, sonst nur, solange kein Beitritt läuft.
 */
export function groupJoinPreviewSheetModalOptions(flow: GroupJoinFlow, label: string): ModalOptions {
  const id = `group-join-preview-sheet-${++sheetSeq}`;
  return {
    id,
    component: GroupJoinPreviewSheetComponent,
    componentProps: { modalId: id, flow },
    cssClass: ['bottom-sheet', 'bottom-sheet-auto', 'group-join-sheet'],
    htmlAttributes: { 'aria-label': label },
    canDismiss: async (_data?: unknown, role?: string) =>
      role === JOIN_SUCCESS_ROLE || role === JOIN_CONTEXT_LOST_ROLE || !flow.saving(),
  };
}
