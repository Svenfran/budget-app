import { CommonModule } from '@angular/common';
import { Component, effect, inject, Input, OnDestroy, OnInit, WritableSignal } from '@angular/core';
import { IonicModule, ModalController } from '@ionic/angular';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { JoinedGroupDto } from 'src/app/groupoverview/model/joined-group-dto';
import { AlertService } from 'src/app/service/alert.service';
import { GroupInvitationService } from 'src/app/service/group-invitation.service';
import { GroupService } from 'src/app/service/group.service';
import { GroupJoinCodeFieldComponent } from './group-join-code-field.component';
import { GroupJoinFlow } from './group-join-flow';
import { GroupJoinPreviewComponent } from './group-join-preview.component';
import { JOIN_CONTEXT_LOST_ROLE, JOIN_SUCCESS_ROLE } from './group-join-sheet-roles';

/**
 * „Gruppe beitreten“ als Bottom Sheet (DIV-127, Backend DIV-125) in zwei Schritten: Code eingeben → Vorschau und
 * Bestätigung. Den Ablauf (Normalisierung, Vorschau, Beitritt, Fehler, unbekannter Ausgang) führt der gemeinsame
 * `GroupJoinFlow` (DIV-128); das Sheet liefert Rahmen, Schließen und die Erfolgsbehandlung: `GroupService.addJoinedGroup`
 * übernimmt die Gruppe (wird aktiv), Toast, Sheet schließt (`JOIN_SUCCESS_ROLE`).
 *
 * Kontext (`isCurrent`, siehe `groupSelectGuard`): wird er ungültig, schließt das Sheet mit `JOIN_CONTEXT_LOST_ROLE`,
 * auch während des Beitritts. Antworten nach dem Schließen oder einer überholten Vorschau bewirken nichts
 * (`applyJoinAfterDetach: false`). `saving` erzeugt der Opener, damit `canDismiss` dasselbe Signal liest
 * (groupJoinSheetModalOptions).
 */
@Component({
  selector: 'app-group-join-sheet',
  templateUrl: './group-join-sheet.component.html',
  styleUrls: ['./group-join-sheet.component.scss'],
  standalone: true,
  imports: [CommonModule, IonicModule, TranslateModule, GroupJoinCodeFieldComponent, GroupJoinPreviewComponent],
})
export class GroupJoinSheetComponent implements OnInit, OnDestroy {
  @Input({ required: true }) modalId!: string;
  /** Kontext beim Öffnen, siehe `groupSelectGuard`. */
  @Input({ required: true }) isCurrent!: () => boolean;
  /** Beitritt läuft: Sheet gegen Schließen durch den Nutzer gesperrt. */
  @Input({ required: true }) saving!: WritableSignal<boolean>;

  private groupService = inject(GroupService);
  private invitationService = inject(GroupInvitationService);
  private modalCtrl = inject(ModalController);
  private alertService = inject(AlertService);
  private translate = inject(TranslateService);

  /** Erst in `ngOnInit`: braucht die Inputs `isCurrent` und `saving`. */
  flow!: GroupJoinFlow;

  /** Sheet ist geschlossen oder schließt. */
  private closed = false;

  constructor() {
    effect(() => {
      // isCurrent liest session() und hasNoGroups(): Logout, Nutzerwechsel bzw. 0-Gruppen-Zustand schließen das Sheet
      if (this.isCurrent && !this.isCurrent()) this.closeContextLost();
    });
  }

  ngOnInit(): void {
    this.flow = new GroupJoinFlow({
      invitationService: this.invitationService,
      groupService: this.groupService,
      isCurrent: this.isCurrent,
      saving: this.saving,
      onJoined: group => this.onJoined(group),
      applyJoinAfterDetach: false,
    });
  }

  ngOnDestroy(): void {
    this.markClosed();
  }

  get step() { return this.flow.step; }
  get code() { return this.flow.code; }
  get checking() { return this.flow.checking; }
  get error() { return this.flow.error; }
  get preview() { return this.flow.preview; }
  get alreadyMember() { return this.flow.alreadyMember; }
  get joinBlocked() { return this.flow.joinBlocked; }
  get previewStale() { return this.flow.previewStale; }
  get joinLabel() { return this.flow.joinLabel; }
  get currencyLabel() { return this.flow.currencyLabel; }

  onCodeInput(event: Event): void {
    this.flow.onCodeInput((event as CustomEvent<{ value?: string | null }>).detail?.value ?? '');
  }

  checkCode(): Promise<void> {
    return this.flow.checkCode();
  }

  /** Zurück zur Codeeingabe; die Eingabe bleibt. */
  back(): void {
    this.flow.back();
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
    if (this.closed || this.saving()) return;
    this.modalCtrl.dismiss(undefined, 'cancel', this.modalId);
  }

  private async onJoined(group: JoinedGroupDto): Promise<void> {
    this.groupService.addJoinedGroup(group);
    this.alertService.showToast(this.translate.instant('groups.join.joined', { group: group.name }));
    this.markClosed();
    await this.modalCtrl.dismiss(undefined, JOIN_SUCCESS_ROLE, this.modalId);
  }

  private closeContextLost(): void {
    if (this.closed) return;
    this.markClosed();
    this.modalCtrl.dismiss(undefined, JOIN_CONTEXT_LOST_ROLE, this.modalId);
  }

  private markClosed(): void {
    this.closed = true;
    this.flow?.detach();
  }
}
