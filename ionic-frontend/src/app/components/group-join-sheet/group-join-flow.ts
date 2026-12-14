import { computed, Signal, signal, WritableSignal } from '@angular/core';
import { isSupportedCurrency } from 'src/app/constants/currency';
import { GroupInvitationPreviewDto } from 'src/app/groupoverview/model/group-invitation-preview-dto';
import { JoinedGroupDto } from 'src/app/groupoverview/model/joined-group-dto';
import { currencySymbol } from 'src/app/pipe/scientific.pipe';
import { GroupInvitationService } from 'src/app/service/group-invitation.service';
import { GroupService } from 'src/app/service/group.service';
import { formatInvitationCode, normalizeInvitationCode } from './invitation-code';
import { isUnknownJoinOutcome, JoinError, joinError } from './join-error';

export type GroupJoinStep = 'code' | 'preview';

/** Großzügige Obergrenze der Eingabe: 8 Zeichen plus Trennzeichen/Leerzeichen beim Einfügen. */
export const INVITATION_CODE_INPUT_MAX_LENGTH = 20;

export interface GroupJoinFlowOptions {
  invitationService: Pick<GroupInvitationService, 'previewInvitation' | 'acceptInvitation'>;
  groupService: Pick<GroupService, 'reloadAfterConfirmedJoin'>;
  /** Kontext des Hosts (Sheet: `groupSelectGuard`, Ersteinrichtung: `sessionGuard`); wird unverändert an die Requests gereicht. */
  isCurrent: () => boolean;
  /** Beitritt läuft; geteiltes Signal des Hosts (Sheet: `canDismiss`, Ersteinrichtung: Sperre der ganzen Seite). */
  saving: WritableSignal<boolean>;
  /**
   * Beitritt erfolgreich. `saving` ist dann schon zurückgesetzt; was danach gesperrt bleibt, entscheidet der Host (das
   * Sheet entsperrt vor `dismiss()`, die Ersteinrichtung bis zum Navigationsergebnis).
   */
  onJoined: (group: JoinedGroupDto) => void | Promise<void>;
  /**
   * Nur Ersteinrichtung (DIV-128, Variante B): „bereits Mitglied“ aus Vorschau oder Beitritt heißt dort immer veralteter
   * lokaler Stand – der Host gleicht ab. Ohne Hook gilt das Sheet-Verhalten: nachladen nur, wenn ein vorheriger
   * Beitrittsversuch mit demselben Code einen unbekannten Ausgang hatte.
   */
  onAlreadyMember?: () => void;
  /**
   * Eine erfolgreiche Beitrittsantwort derselben Sitzung auch nach `detach()` übernehmen (`onJoined`). Sheet: `false`
   * (eine Antwort nach dem Schließen bewirkt nichts), Ersteinrichtung: `true` (DIV-128, Review F-002).
   */
  applyJoinAfterDetach?: boolean;
}

/**
 * Ablauf „Gruppe beitreten“ per Einladungscode (DIV-127, herausgelöst in DIV-128), gemeinsam für das Bottom Sheet und
 * die Ersteinrichtung. Ohne UI-Abhängigkeit (kein Modal, kein Toast); eine Instanz pro Darstellung.
 * 1. Code eingeben: lokal normalisiert und geprüft (formal ungültig → Feldfehler, kein Request, schont das Rate-Limit),
 *    dann Vorschau (`GroupInvitationService.previewInvitation`).
 * 2. Vorschau und Bestätigung; nur `join()` sendet `acceptInvitation`, Erfolg geht an `onJoined`.
 *
 * Fehler landen in `error`, State ändert der Flow nicht; ungültig/abgelaufen beim Beitritt führt zurück zu Schritt 1.
 * Ausgang unbekannt (Status 0/5xx beim Beitritt): Liefert der nächste Versuch mit demselben Code „bereits Mitglied“,
 * wird nachgeladen (die Aufnahme war schon committet).
 *
 * `detach()`: Die Darstellung ist weg; ab dann ändert der Flow keine Anzeige mehr (siehe `applyJoinAfterDetach`).
 */
export class GroupJoinFlow {
  readonly step = signal<GroupJoinStep>('code');
  /** Eingabe, wie getippt; bleibt beim Zurück und beim Zurücksetzen erhalten. */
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

  /** Darstellung ist weg: späte Antworten ändern keine Anzeige. */
  private detached = false;
  /** Request-Generation der Vorschau: Zurück und neue Eingabe verwerfen eine laufende Vorschau. */
  private previewSeq = 0;
  /** Normalisierter Code der angezeigten Vorschau; mit ihm wird beigetreten. */
  private previewCode: string | null = null;
  /** Normalisierter Code des letzten Beitrittsversuchs mit unbekanntem Ausgang (Status 0/5xx). */
  private unknownOutcomeCode: string | null = null;

  /** Beitritt läuft (nur lesend; das Signal gehört dem Host). */
  readonly saving: Signal<boolean>;

  constructor(private readonly options: GroupJoinFlowOptions) {
    this.saving = options.saving.asReadonly();
  }

  get isDetached(): boolean {
    return this.detached;
  }

  onCodeInput(value: string): void {
    if (this.detached) return;
    this.code.set(value);
    this.formatError.set(false);
    this.error.set(null);
    this.invalidatePreview();
  }

  async checkCode(): Promise<void> {
    const { isCurrent, saving, invitationService } = this.options;
    if (this.detached || this.checking() || saving() || this.step() !== 'code') return;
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
    const result = await invitationService.previewInvitation(formatInvitationCode(normalized), { isCurrent });
    if (seq !== this.previewSeq || this.detached) return;
    this.checking.set(false);
    // Kontext erneut prüfen: Er kann zwischen Auflösen des Promise und dieser Fortsetzung ungültig geworden sein, bevor
    // der Host reagiert hat (DIV-127, Codex-Implementierungsreview F-002)
    if (result.status === 'stale' || !isCurrent()) return;
    if (result.status === 'error') {
      this.error.set(joinError(result.error, 'preview'));
      return;
    }
    this.preview.set(result.preview);
    this.previewCode = normalized;
    this.alreadyMember.set(result.preview.alreadyMember);
    this.step.set('preview');
    if (result.preview.alreadyMember) this.options.onAlreadyMember?.();
  }

  /** Zurück zur Codeeingabe; die Eingabe bleibt. */
  back(): void {
    if (this.detached || this.options.saving()) return;
    this.invalidatePreview();
    this.unknownOutcomeCode = null;
    this.preview.set(null);
    this.previewCode = null;
    this.alreadyMember.set(false);
    this.error.set(null);
    this.step.set('code');
  }

  /**
   * Zurück zu Schritt 1 ohne jede Meldung (Optionswechsel in der Ersteinrichtung, DIV-128): verwirft Vorschau und
   * laufende Prüfung, Request- und Formatfehler; die Eingabe bleibt. Während des Beitritts ohne Wirkung.
   */
  reset(): void {
    if (this.detached || this.options.saving()) return;
    this.back();
    this.formatError.set(false);
  }

  /** Die Darstellung ist weg (Sheet zerstört, Seite verlassen). Endgültig; eine neue Darstellung bekommt einen neuen Flow. */
  detach(): void {
    this.detached = true;
  }

  async join(): Promise<void> {
    const { isCurrent, saving, invitationService } = this.options;
    const code = this.previewCode;
    if (this.detached || saving() || this.step() !== 'preview' || !code || this.alreadyMember()) return;
    this.error.set(null);
    saving.set(true);
    const result = await invitationService.acceptInvitation(formatInvitationCode(code), undefined, { isCurrent });
    // zuerst zurücksetzen: canDismiss des Sheets liest dasselbe Signal und würde das Schließen nach Erfolg sonst blockieren
    saving.set(false);
    // Kontext erneut prüfen (wie in checkCode): keine Gruppe einer beendeten Sitzung übernehmen oder speichern
    if (result.status === 'stale' || !isCurrent()) return;

    if (result.status === 'ok') {
      if (this.detached && !this.options.applyJoinAfterDetach) return;
      this.unknownOutcomeCode = null;
      await this.options.onJoined(result.group);
      return;
    }

    if (this.detached) return;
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
        if (this.options.onAlreadyMember) {
          this.options.onAlreadyMember();
        } else if (afterUnknownOutcome) {
          // Ein früherer Versuch hatte einen unbekannten Ausgang: Die Aufnahme ist offenbar committet, Gruppe nachladen
          this.options.groupService.reloadAfterConfirmedJoin();
        }
        break;
      default:
        this.error.set(error);
    }
  }

  private invalidatePreview(): void {
    this.previewSeq++;
    this.checking.set(false);
  }
}
