import { CommonModule } from '@angular/common';
import { Component, computed, effect, inject, Input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { IonicModule, ModalController } from '@ionic/angular';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { openGroupFormSheet } from 'src/app/groupoverview/group-form-sheet/group-form-sheet-options';
import { GroupService } from 'src/app/service/group.service';
import { openGroupJoinSheet } from '../group-join-sheet/group-join-sheet-options';
import { GroupSelectItem, groupSelectItems } from './group-select-items';

/**
 * Bottom Sheet „Gruppe auswählen“ (DIV-116): Gruppen des Nutzers (live aus `GroupService`), aktive Gruppe markiert,
 * darunter „Neue Gruppe erstellen“, „Gruppe beitreten“ (DIV-127) und „Gruppen verwalten“. Schreibt nur über `GroupService.setActiveGroup`, stellt
 * keine Requests. Standalone wie `EmptyStateComponent`, damit es ohne Shared-Module aus allen Tabs geöffnet werden kann;
 * geöffnet wird es über `openGroupSelectSheet` (group-select-sheet-options.ts).
 *
 * - Nur die erste Aktion zählt (`closed`), spätere Taps bleiben ohne Wirkung.
 * - Folgeaktionen (Formular, Navigation) erst nach dem Schließen und nur, solange der Kontext beim Öffnen gilt
 *   (`isCurrent`); das Formular bekommt denselben Kontext.
 * - Endet die Sitzung oder hat der Nutzer keine Gruppen mehr, schließt sich das Sheet selbst.
 */
@Component({
  selector: 'app-group-select-sheet',
  templateUrl: './group-select-sheet.component.html',
  styleUrls: ['./group-select-sheet.component.scss'],
  standalone: true,
  imports: [CommonModule, IonicModule, TranslateModule],
})
export class GroupSelectSheetComponent {
  @Input({ required: true }) modalId!: string;
  /** Kontext beim Öffnen, siehe `groupSelectGuard` */
  @Input({ required: true }) isCurrent!: () => boolean;

  private groupService = inject(GroupService);
  private modalCtrl = inject(ModalController);
  private router = inject(Router);
  private translate = inject(TranslateService);
  private closed = false;

  readonly items = computed(() => groupSelectItems(
    this.groupService.groupsSideNav(), this.groupService.groupOverviewList(), this.groupService.activeGroupId()));

  constructor() {
    effect(() => {
      // isCurrent liest session() und hasNoGroups(): ein Sitzungswechsel bzw. der 0-Gruppen-Zustand schließt das Sheet
      if (this.isCurrent && !this.isCurrent()) this.closeAs('cancel');
    });
  }

  trackById(_index: number, item: GroupSelectItem): number {
    return item.group.id;
  }

  async select(item: GroupSelectItem): Promise<void> {
    if (this.closed) return;
    if (!item.active && this.isCurrent()) this.groupService.setActiveGroup(item.group);
    await this.closeAs('select');
  }

  async createGroup(): Promise<void> {
    if (!(await this.closeAs('create')) || !this.isCurrent()) return;
    await openGroupFormSheet(this.modalCtrl, { mode: 'create', saving: signal(false) }, this.isCurrent);
  }

  async joinGroup(): Promise<void> {
    if (!(await this.closeAs('join')) || !this.isCurrent()) return;
    await openGroupJoinSheet(this.modalCtrl, this.isCurrent, this.translate);
  }

  async manageGroups(): Promise<void> {
    if (!(await this.closeAs('manage')) || !this.isCurrent()) return;
    await this.router.navigateByUrl('/groupoverview');
  }

  /**
   * Schließt genau dieses Sheet; `false`, wenn es schon geschlossen wird oder das Schließen scheitert. Ionic liefert
   * `false` u. a., wenn das Sheet gerade per Wischen schließt; dann startet keine Folgeaktion (Codex-Implementierungs-
   * review, F-001). `closed` bleibt gesetzt, das Sheet schließt ohnehin.
   */
  private async closeAs(role: string): Promise<boolean> {
    if (this.closed) return false;
    this.closed = true;
    try {
      return await this.modalCtrl.dismiss(undefined, role, this.modalId);
    } catch (err) {
      console.error('Gruppen-Auswahl konnte nicht geschlossen werden:', err);
      return false;
    }
  }
}
