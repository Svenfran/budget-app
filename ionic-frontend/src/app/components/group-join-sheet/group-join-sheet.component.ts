import { CommonModule } from '@angular/common';
import { Component, computed, effect, inject, Input, OnDestroy, signal, WritableSignal } from '@angular/core';
import { IonicModule, ModalController } from '@ionic/angular';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { isSupportedCurrency } from 'src/app/constants/currency';
import { GroupInvitationPreviewDto } from 'src/app/groupoverview/model/group-invitation-preview-dto';
import { currencySymbol } from 'src/app/pipe/scientific.pipe';
import { AlertService } from 'src/app/service/alert.service';
import { GroupInvitationService } from 'src/app/service/group-invitation.service';
import { GroupService } from 'src/app/service/group.service';
import { JOIN_CONTEXT_LOST_ROLE, JOIN_SUCCESS_ROLE } from './group-join-sheet-roles';
import { formatInvitationCode, normalizeInvitationCode } from './invitation-code';
import { isUnknownJoinOutcome, JoinError, joinError } from './join-error';

export type GroupJoinStep = 'code' | 'preview';

/** Großzügige Obergrenze der Eingabe: 8 Zeichen plus Trennzeichen/Leerzeichen beim Einfügen. */
export const INVITATION_CODE_INPUT_MAX_LENGTH = 20;

/**
 * „Gruppe beitreten“ als Bottom Sheet (DIV-127, Backend DIV-125) in zwei Schritten:
 * 1. Code eingeben: lokal normalisiert und geprüft (formal ungültig → Feldfehler, kein Request, schont das Rate-Limit),
 *    dann Vorschau (`GroupInvitationService.previewInvitation`).
 * 2. Vorschau (Gruppe, Admin, Währung, Mitglieder) und Bestätigung; nur „Beitreten“ sendet `acceptInvitation`. Bei
 *    Erfolg übernimmt `GroupService.addJoinedGroup` die Gruppe (wird aktiv), Toast, Sheet schließt (`JOIN_SUCCESS_ROLE`).
 *
 * Fehler stehen im Sheet (`role="alert"`), der State bleibt unverändert; ungültig/abgelaufen beim Beitritt führt zurück
 * zu Schritt 1. Ausgang unbekannt (Status 0/5xx beim Beitritt): Liefert der nächste Versuch mit demselben Code „bereits
 * Mitglied“, werden Seitenleiste und Übersicht still nachgeladen (die Aufnahme war schon committet).
 *
 * Kontext (`isCurrent`, siehe `groupSelectGuard`): wird er ungültig, schließt das Sheet mit `JOIN_CONTEXT_LOST_ROLE`,
 * auch während des Beitritts. Antworten nach dem Schließen oder einer überholten Vorschau bewirken nichts. `saving`
 * erzeugt der Opener, damit `canDismiss` dasselbe Signal liest (groupJoinSheetModalOptions).
 */
@Component({
  selector: 'app-group-join-sheet',
  templateUrl: './group-join-sheet.component.html',
  styleUrls: ['./group-join-sheet.component.scss'],
  standalone: true,
  imports: [CommonModule, IonicModule, TranslateModule],
})
export class GroupJoinSheetComponent implements OnDestroy {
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

  readonly maxLength = INVITATION_CODE_INPUT_MAX_LENGTH;
  readonly step = signal<GroupJoinStep>('code');
  /** Eingabe, wie getippt; bleibt beim Zurück erhalten. */
  readonly code = signal('');
  /** Vorschau-Request läuft. */
  readonly checking = signal(false);
  readonly formatError = signal(false);
  readonly error = signal<JoinError | null>(null);
  readonly preview = signal<GroupInvitationPreviewDto | null>(null);
  /** Vorschau meldet `alreadyMember` oder der Beitritt lieferte 403: Hinweis statt „Beitreten“ (E7). */
  readonly alreadyMember = signal(false);

  /** „NOK (kr)“; eine dieser App-Version unbekannte Währung nur als Code. */
  readonly currencyLabel = computed(() => {
    const code = this.preview()?.currencyCode ?? '';
    return isSupportedCurrency(code) ? `${code} (${currencySymbol(code)})` : code;
  });

  /** Sheet ist geschlossen oder schließt: späte Antworten bewirken nichts. */
  private closed = false;
  /** Request-Generation der Vorschau: Zurück und neue Eingabe verwerfen eine laufende Vorschau. */
  private previewSeq = 0;
  /** Normalisierter Code der angezeigten Vorschau; mit ihm wird beigetreten. */
  private previewCode: string | null = null;
  /** Normalisierter Code des letzten Beitrittsversuchs mit unbekanntem Ausgang (Status 0/5xx). */
  private unknownOutcomeCode: string | null = null;

  constructor() {
    effect(() => {
      // isCurrent liest session() und hasNoGroups(): Logout, Nutzerwechsel bzw. 0-Gruppen-Zustand schließen das Sheet
      if (this.isCurrent && !this.isCurrent()) this.closeContextLost();
    });
  }

  ngOnDestroy(): void {
    this.closed = true;
  }

  onCodeInput(event: Event): void {
    const value = (event as CustomEvent<{ value?: string | null }>).detail?.value ?? '';
    this.code.set(value);
    this.formatError.set(false);
    this.error.set(null);
    this.invalidatePreview();
  }

  async checkCode(): Promise<void> {
    if (this.closed || this.checking() || this.saving() || this.step() !== 'code') return;
    const normalized = normalizeInvitationCode(this.code());
    this.error.set(null);
    if (!normalized) {
      this.formatError.set(true);
      return;
    }
    this.formatError.set(false);
    this.unknownOutcomeCode = null;
    const seq = ++this.previewSeq;
    this.checking.set(true);
    const result = await this.invitationService.previewInvitation(formatInvitationCode(normalized),
      { isCurrent: this.isCurrent });
    if (seq !== this.previewSeq || this.closed) return;
    this.checking.set(false);
    // Kontext erneut prüfen: Er kann zwischen Auflösen des Promise und dieser Fortsetzung ungültig geworden sein, bevor
    // der Kontext-Effect das Sheet geschlossen hat (Codex-Implementierungsreview F-002)
    if (result.status === 'stale' || !this.isCurrent()) return;
    if (result.status === 'error') {
      this.error.set(joinError(result.error, 'preview'));
      return;
    }
    this.preview.set(result.preview);
    this.previewCode = normalized;
    this.alreadyMember.set(result.preview.alreadyMember);
    this.step.set('preview');
  }

  /** Zurück zur Codeeingabe; die Eingabe bleibt. */
  back(): void {
    if (this.closed || this.saving()) return;
    this.invalidatePreview();
    this.unknownOutcomeCode = null;
    this.preview.set(null);
    this.previewCode = null;
    this.alreadyMember.set(false);
    this.error.set(null);
    this.step.set('code');
  }

  async join(): Promise<void> {
    const code = this.previewCode;
    if (this.closed || this.saving() || this.step() !== 'preview' || !code || this.alreadyMember()) return;
    this.error.set(null);
    this.saving.set(true);
    const result = await this.invitationService.acceptInvitation(formatInvitationCode(code), { isCurrent: this.isCurrent });
    // zuerst zurücksetzen: canDismiss liest dasselbe Signal und würde das Schließen nach Erfolg sonst blockieren
    this.saving.set(false);
    // Kontext erneut prüfen (wie in checkCode, F-002): keine Gruppe einer beendeten Sitzung übernehmen oder speichern
    if (this.closed || result.status === 'stale' || !this.isCurrent()) return;

    if (result.status === 'ok') {
      this.unknownOutcomeCode = null;
      this.groupService.addJoinedGroup(result.group);
      this.alertService.showToast(this.translate.instant('groups.join.joined', { group: result.group.name }));
      this.closed = true;
      await this.modalCtrl.dismiss(undefined, JOIN_SUCCESS_ROLE, this.modalId);
      return;
    }

    const error = joinError(result.error, 'join');
    if (isUnknownJoinOutcome(result.error)) {
      this.unknownOutcomeCode = code;
      this.error.set(error);
      return;
    }
    const afterUnknownOutcome = this.unknownOutcomeCode === code;
    this.unknownOutcomeCode = null;
    switch (error.kind) {
      case 'invalid':
      case 'expired':
        this.back();
        this.error.set(error);
        break;
      case 'already_member':
        this.alreadyMember.set(true);
        // Ein früherer Versuch hatte einen unbekannten Ausgang: Die Aufnahme ist offenbar committet, Gruppe nachladen
        if (afterUnknownOutcome) this.groupService.reloadAfterConfirmedJoin();
        break;
      default:
        this.error.set(error);
    }
  }

  /** X, Abbrechen, Schließen; während des Beitritts gesperrt (canDismiss). */
  close(): void {
    if (this.closed || this.saving()) return;
    this.modalCtrl.dismiss(undefined, 'cancel', this.modalId);
  }

  private invalidatePreview(): void {
    this.previewSeq++;
    this.checking.set(false);
  }

  private closeContextLost(): void {
    if (this.closed) return;
    this.closed = true;
    this.modalCtrl.dismiss(undefined, JOIN_CONTEXT_LOST_ROLE, this.modalId);
  }
}
