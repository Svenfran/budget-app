import { HttpClient } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { environment } from 'src/environments/environment';
import { GroupInvitationDto } from '../groupoverview/model/group-invitation-dto';
import { GroupInvitationPreviewDto } from '../groupoverview/model/group-invitation-preview-dto';
import { JoinedGroupDto } from '../groupoverview/model/joined-group-dto';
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

/** Ergebnis von `createInvitation`: die neue oder bereits aktive Einladung. */
export type InvitationCreateResult =
  | { status: 'ok'; invitation: GroupInvitationDto }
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

  /** Erstellt eine Einladung (201) oder liefert die bereits aktive (200); eine abgelaufene ersetzt das Backend. */
  createInvitation(groupId: number, options: InvitationRequestOptions = {}): Promise<InvitationCreateResult> {
    const isCurrent = options.isCurrent ?? this.groupService.sessionGuard();
    return new Promise(resolve => this.http
      .post<GroupInvitationDto>(this.invitationUrl(groupId), null)
      .subscribe({
        next: (invitation) => resolve(isCurrent() ? { status: 'ok', invitation } : { status: 'stale' }),
        error: (err) => {
          console.error('Error creating group invitation:', err);
          resolve(isCurrent() ? { status: 'error' } : { status: 'stale' });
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
   * übernimmt der Aufrufer über `GroupService.addJoinedGroup`, nur bei `ok`.
   */
  acceptInvitation(code: string, options: InvitationRequestOptions = {}): Promise<InvitationAcceptResult> {
    const isCurrent = options.isCurrent ?? this.groupService.sessionGuard();
    return new Promise(resolve => this.http
      .post<JoinedGroupDto>(`${this.invitationsUrl}/accept`, { code })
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
