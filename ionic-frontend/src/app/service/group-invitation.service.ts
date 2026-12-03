import { HttpClient } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { environment } from 'src/environments/environment';
import { GroupInvitationDto } from '../groupoverview/model/group-invitation-dto';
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
 * Einladungscode einer Gruppe verwalten (DIV-126, Backend DIV-125): Status lesen, erstellen, widerrufen – nur der
 * Gruppenadmin; das Backend prüft verbindlich (403 sonst).
 *
 * Kein eigener State: Den Einladungsstatus hält das Mitglieder-Sheet, weil er nur dort erscheint und nicht live
 * synchronisiert wird. Die Methoden weisen nie zurück und zeigen **keine Toasts** – das Sheet meldet Fehler erst, nachdem
 * es geprüft hat, dass das Ergebnis noch zu seinem Kontext gehört. Fehlercodes werden bewusst nicht ausgewertet: jeder
 * Fehler ergibt `error`.
 */
@Injectable({
  providedIn: 'root'
})
export class GroupInvitationService {

  private readonly groupsUrl = `${environment.apiBaseUrl}/api/groups`;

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

  private invitationUrl(groupId: number): string {
    return `${this.groupsUrl}/${groupId}/invitation`;
  }
}
