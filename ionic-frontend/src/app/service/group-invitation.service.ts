import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { environment } from 'src/environments/environment';
import { isValidIsoDay } from '../domains/cartlist/iso-day';
import { ActiveCostShare, CreateInvitationRequest, GroupInvitationDto } from '../groupoverview/model/group-invitation-dto';
import { GroupInvitationPreviewDto } from '../groupoverview/model/group-invitation-preview-dto';
import { JoinedGroupDto } from '../groupoverview/model/joined-group-dto';
import { API_ERROR_CODES, apiErrorCode, apiErrorDetails } from './api-error';
import { GroupService } from './group.service';

/** Optionen der Einladungs-Requests (DIV-126). */
export interface InvitationRequestOptions {
  /**
   * Wird beim Eintreffen der Antwort geprüft (Erfolg wie Fehler); `false` = überholt (Sheet zu, Sitzung oder
   * Admin-Rolle weg, neuerer Request gestartet) → Ergebnis `stale` ohne jede Wirkung. Standard: dieselbe
   * Anmelde-Sitzung wie beim Start (`GroupService.sessionGuard()`).
   */
  isCurrent?: () => boolean;
}

/** Ergebnis von `getActiveInvitation`: `invitation: null` = keine aktive Einladung (204). */
export type InvitationLoadResult =
  | { status: 'ok'; invitation: GroupInvitationDto | null }
  | { status: 'error' }
  | { status: 'stale' };

/**
 * Ergebnis von `createInvitation`: die neue oder bereits aktive Einladung. Nur mit Request (DIV-135): `conflict` = aktiver
 * Code mit anderer Einstellung (409, Ersetzen nur ausdrücklich), `invalid_start` = Modus/Datum ungültig (400).
 */
export type InvitationCreateResult =
  | { status: 'ok'; invitation: GroupInvitationDto }
  | { status: 'conflict'; active: ActiveCostShare }
  | { status: 'invalid_start' }
  | { status: 'error' }
  | { status: 'stale' };

export type InvitationRevokeResult = 'ok' | 'error' | 'stale';

/**
 * Ergebnis von `previewInvitation` (DIV-127). `error` trägt die Fehlerantwort unverändert, damit das Beitritts-Sheet sie
 * über `joinError` (Code bzw. Status) auswerten kann.
 */
export type InvitationPreviewResult =
  | { status: 'ok'; preview: GroupInvitationPreviewDto }
  | { status: 'error'; error: unknown }
  | { status: 'stale' };

/** Ergebnis von `acceptInvitation` (DIV-127): die beigetretene Gruppe unverändert inkl. Owner (`userDto`). */
export type InvitationAcceptResult =
  | { status: 'ok'; group: JoinedGroupDto }
  | { status: 'error'; error: unknown }
  | { status: 'stale' };

/**
 * Einladungscodes (Backend DIV-125):
 * - Admin (DIV-126): Code einer Gruppe lesen, erstellen, widerrufen – nur der Gruppenadmin; das Backend prüft
 *   verbindlich (403 sonst). Fehlercodes werden bewusst nicht ausgewertet: jeder Fehler ergibt `error`.
 * - Beitreten (DIV-127): Vorschau und Beitritt per Code für jeden angemeldeten Nutzer; `error` trägt die Fehlerantwort
 *   für die Auswertung im Beitritts-Sheet (`joinError`).
 *
 * Kein eigener State: Den Einladungsstatus hält das Mitglieder-Sheet, die Vorschau das Beitritts-Sheet; die Übernahme
 * der beigetretenen Gruppe macht `GroupService.addJoinedGroup`. Die Methoden weisen nie zurück und zeigen **keine
 * Toasts** – die Sheets melden Fehler erst, nachdem sie geprüft haben, dass das Ergebnis noch zu ihrem Kontext gehört.
 */
@Injectable({
  providedIn: 'root'
})
export class GroupInvitationService {

  private readonly groupsUrl = `${environment.apiBaseUrl}/api/groups`;
  private readonly invitationsUrl = `${environment.apiBaseUrl}/api/invitations`;

  constructor(private http: HttpClient, private groupService: GroupService) {}

  /** Aktive Einladung der Gruppe; 204 (keine, abgelaufen) ergibt `invitation: null`. */
  getActiveInvitation(groupId: number, options: InvitationRequestOptions = {}): Promise<InvitationLoadResult> {
    const isCurrent = options.isCurrent ?? this.groupService.sessionGuard();
    return new Promise(resolve => this.http
      .get<GroupInvitationDto | null>(this.invitationUrl(groupId))
      .subscribe({
        next: (invitation) => resolve(isCurrent() ? { status: 'ok', invitation: invitation ?? null } : { status: 'stale' }),
        error: (err) => {
          console.error('Error loading group invitation:', err);
          resolve(isCurrent() ? { status: 'error' } : { status: 'stale' });
        },
      }));
  }

  /**
   * Erstellt eine Einladung (201) oder liefert die bereits aktive (200); eine abgelaufene ersetzt das Backend.
   * Ohne `request` wie bisher ohne Body (Legacy: ein aktiver Code kommt unverändert zurück, auch ein rückwirkender). Mit
   * `request` (DIV-135) gilt die Einstellung: gleiche → 200 mit bestehendem Code, abweichende ohne `replaceExisting` →
   * `conflict`, ungültige → `invalid_start`.
   */
  createInvitation(groupId: number, request?: CreateInvitationRequest,
                   options: InvitationRequestOptions = {}): Promise<InvitationCreateResult> {
    const isCurrent = options.isCurrent ?? this.groupService.sessionGuard();
    return new Promise(resolve => this.http
      .post<GroupInvitationDto>(this.invitationUrl(groupId), request ?? null)
      .subscribe({
        next: (invitation) => resolve(isCurrent() ? { status: 'ok', invitation } : { status: 'stale' }),
        error: (err) => {
          console.error('Error creating group invitation:', err);
          resolve(isCurrent() ? createError(err) : { status: 'stale' });
        },
      }));
  }

  /** Widerruft die offene Einladung (204, auch wenn keine offen war). */
  revokeInvitation(groupId: number, options: InvitationRequestOptions = {}): Promise<InvitationRevokeResult> {
    const isCurrent = options.isCurrent ?? this.groupService.sessionGuard();
    return new Promise(resolve => this.http
      .delete<void>(this.invitationUrl(groupId))
      .subscribe({
        next: () => resolve(isCurrent() ? 'ok' : 'stale'),
        error: (err) => {
          console.error('Error revoking group invitation:', err);
          resolve(isCurrent() ? 'error' : 'stale');
        },
      }));
  }

  /**
   * Vorschau der Gruppe zu einem Code (`POST /api/invitations/preview`, Code nur im Body). Erwartet den normalisierten
   * Code im Anzeigeformat (`formatInvitationCode`); das Backend normalisiert zusätzlich selbst.
   */
  previewInvitation(code: string, options: InvitationRequestOptions = {}): Promise<InvitationPreviewResult> {
    const isCurrent = options.isCurrent ?? this.groupService.sessionGuard();
    return new Promise(resolve => this.http
      .post<GroupInvitationPreviewDto>(`${this.invitationsUrl}/preview`, { code })
      .subscribe({
        next: (preview) => resolve(isCurrent() ? { status: 'ok', preview } : { status: 'stale' }),
        error: (error) => {
          console.error('Error previewing group invitation:', error);
          resolve(isCurrent() ? { status: 'error', error } : { status: 'stale' });
        },
      }));
  }

  /**
   * Beitritt zur Gruppe des Codes (`POST /api/invitations/accept`). Ändert keinen State – die beigetretene Gruppe
   * übernimmt der Aufrufer über `GroupService.addJoinedGroup`, nur bei `ok`. `confirmedCostShareStart` (DIV-135) nur,
   * wenn die Vorschau eine Bestätigung verlangt: der dort angezeigte Beginn, unverändert.
   */
  acceptInvitation(code: string, confirmedCostShareStart?: string,
                   options: InvitationRequestOptions = {}): Promise<InvitationAcceptResult> {
    const isCurrent = options.isCurrent ?? this.groupService.sessionGuard();
    const body = confirmedCostShareStart !== undefined ? { code, confirmedCostShareStart } : { code };
    return new Promise(resolve => this.http
      .post<JoinedGroupDto>(`${this.invitationsUrl}/accept`, body)
      .subscribe({
        next: (group) => resolve(isCurrent() ? { status: 'ok', group } : { status: 'stale' }),
        error: (error) => {
          console.error('Error accepting group invitation:', error);
          resolve(isCurrent() ? { status: 'error', error } : { status: 'stale' });
        },
      }));
  }

  private invitationUrl(groupId: number): string {
    return `${this.groupsUrl}/${groupId}/invitation`;
  }
}

/** Fehler beim Erstellen (DIV-135): nur die beiden Einstellungs-Codes werden unterschieden, alles andere ist `error`. */
function createError(err: unknown): InvitationCreateResult {
  const status = err instanceof HttpErrorResponse ? err.status : null;
  const code = apiErrorCode(err);
  if (status === 409 && code === API_ERROR_CODES.INVITATION_SETTINGS_CONFLICT) {
    return { status: 'conflict', active: activeCostShare(apiErrorDetails(err)) };
  }
  if (status === 400 && code === API_ERROR_CODES.INVITATION_COST_SHARE_START_INVALID) return { status: 'invalid_start' };
  return { status: 'error' };
}

/**
 * Einstellung des aktiven Codes aus den Konflikt-Details (F-003): bekannt nur, wenn `costShareStart` als eigener Key da ist
 * und `null` oder ein echter Kalendertag ist. Fehlende oder kaputte Details → unbekannt, nie „ab Beitritt“.
 */
function activeCostShare(details: Record<string, unknown> | null): ActiveCostShare {
  if (!details || !Object.prototype.hasOwnProperty.call(details, 'costShareStart')) return { known: false };
  const value = details['costShareStart'];
  if (value === null) return { known: true, costShareStart: null };
  return isValidIsoDay(value) ? { known: true, costShareStart: value } : { known: false };
}
