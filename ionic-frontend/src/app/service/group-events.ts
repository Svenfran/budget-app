import { ChangeGroupOwnerDto } from '../groupmembers/model/change-group-owner-dto';
import { User } from '../auth/user';
import { GroupMember, GroupMembers } from '../groupmembers/model/groupmembers-dto';
import { GroupOverview } from '../groupoverview/model/group-overview';
import { UserDto } from '../model/user-dto';

/*
 * Zustandsänderungen der Gruppen durch WebSocket-Events (DIV-36), als pure Funktionen.
 * Unbekannte Gruppen ändern nichts und werfen nicht.
 */

/**
 * `startDate` als optionales Feld eines neu gebildeten Gruppenobjekts (DIV-133): nur, wenn vorhanden – ein Key mit
 * `undefined` (Backend vor DIV-132, gespeicherte Gruppe von vor dem Update) soll nicht in State und Storage landen.
 */
export function startDateField(startDate: string | undefined): { startDate?: string } {
  return startDate ? { startDate } : {};
}

/** Payload von `update-group` (Backend `GroupDto`); `currencyCode` fehlt nur bei einem Backend vor DIV-77. */
export interface GroupUpdateEvent {
  id: number;
  name: string;
  currencyCode?: string;
}

/**
 * Übernimmt Name und Währung für die Gruppe mit `data.id` (Seitenleiste oder Übersicht; DIV-77). Fehlt `currencyCode`
 * im Payload, bleibt die bisherige Währung. Eine noch unbekannte Gruppe ändert nichts – deshalb lädt der Nutzer nach
 * der eigenen Aufnahme still neu (`isOwnMembershipEvent`, D8).
 */
export function applyGroupUpdate<T extends { id: number; name: string; currencyCode?: string }>(groups: T[], data: GroupUpdateEvent): T[] {
  return groups.map(group => group.id === data.id
    ? { ...group, name: data.name, ...(data.currencyCode ? { currencyCode: data.currencyCode } : {}) }
    : group);
}

/**
 * Neuer Mitgliederstand einer Gruppe (Antwort von Hinzufügen/Entfernen bzw. dessen WebSocket-Event, DIV-80) in der
 * geladenen Mitgliederliste – nur, wenn sie zur betroffenen Gruppe gehört. Übernimmt den vollständigen Stand (kein
 * Delta) inkl. der Mitgliedschaftsbeginne (DIV-135), ein doppeltes Event ändert daher nichts mehr.
 */
export function applyMembersChange(groupMembers: GroupMembers, data: GroupMembers): GroupMembers {
  if (groupMembers.id !== data.id) return groupMembers;
  return {
    ...groupMembers,
    ownerName: data.ownerName,
    ownerId: data.ownerId,
    ownerMembershipStart: data.ownerMembershipStart,
    members: data.members,
  };
}

/** Payload von `add-group-member`/`remove-group-member` (Backend `GroupMembersDto` mit `updatedMember`). */
export interface GroupMembersEvent extends GroupMembers {
  dateCreated: Date;
  /** Gruppenwährung (DIV-77, aus `GroupSideNavDto`). */
  currencyCode: string;
  /** Fachlicher Gruppenbeginn `"YYYY-MM-DD"` (DIV-132/133, aus `GroupSideNavDto`). */
  startDate?: string;
  updatedMember: UserDto;
}

/**
 * Betrifft ein `add-group-member`-Event den angemeldeten Nutzer selbst (DIV-77, D8)? Dann lädt die App Seitenleiste und
 * Übersicht still neu: Das Payload kann eine veraltete Währung tragen, und ein `update-group` kann vor der Aufnahme
 * eingetroffen und mangels bekannter Gruppe ignoriert worden sein.
 */
export function isOwnMembershipEvent(data: Pick<GroupMembersEvent, 'updatedMember'>, user: Pick<User, 'id'> | undefined): boolean {
  return !!user && data.updatedMember?.id === user.id;
}

/**
 * Soll ein `add-group-member`- oder `remove-group-member`-Event Übersicht und Ausgaben über `memberUpdated` neu laden
 * (DIV-135, R2 Kap. 15; Entfernen: Phase 6b)? Nur für die aktive Gruppe und nicht beim eigenen Event (die eigene Aufnahme
 * lädt Seitenleiste und Übersicht still, D8; die eigene Entfernung bestimmt die aktive Gruppe neu). Ein Beitritt kann
 * rückwirkend sein, ein Entfernen beendet eine Mitgliedschaft – beides ändert die Aufteilung bzw. Anzeige der Ausgaben.
 */
export function shouldRefetchAfterMembershipEvent(data: Pick<GroupMembersEvent, 'id' | 'updatedMember'>,
                                                  user: Pick<User, 'id'> | undefined, activeGroupId: number): boolean {
  return !isOwnMembershipEvent(data, user) && data.id === activeGroupId;
}

/**
 * Unterscheiden sich zwei Mitgliederstände fachlich (DIV-135, Resync)? Verglichen wird die Menge der Paare
 * (Mitglieds-ID, Beginn der aktuellen Mitgliedschaft) inkl. Owner sowie die Owner-ID – unabhängig von der Reihenfolge;
 * `undefined` und `null` gelten als gleich (Beginn unbekannt). Gleiche IDs mit anderem Beginn (Austritt und Wiedereintritt)
 * sind eine Änderung. Namen zählen nicht (sie ändern keine Salden).
 */
export function membershipStartsChanged(previous: GroupMembers, next: GroupMembers): boolean {
  if (previous.ownerId !== next.ownerId) return true;
  const before = membershipStarts(previous);
  const after = membershipStarts(next);
  if (before.size !== after.size) return true;
  for (const [id, start] of after) {
    if (!before.has(id) || before.get(id) !== start) return true;
  }
  return false;
}

function membershipStarts(groupMembers: GroupMembers): Map<number, string | null> {
  const starts = new Map<number, string | null>([[groupMembers.ownerId, groupMembers.ownerMembershipStart ?? null]]);
  groupMembers.members.forEach(member => starts.set(member.id, member.membershipStart ?? null));
  return starts;
}

/**
 * Mitglied hinzugefügt (Event, DIV-80): Wurde der Nutzer selbst aufgenommen, kommt die Gruppe in die Übersicht
 * (nicht doppelt, falls sie schon da ist); sonst ändert sich nur die Mitgliederzahl.
 */
export function applyMemberAddedToOverview(groups: GroupOverview[], data: GroupMembersEvent, userId?: number): GroupOverview[] {
  if (data.updatedMember.id === userId && !groups.some(group => group.id === data.id)) {
    return [...groups, {
      id: data.id,
      name: data.name,
      dateCreated: data.dateCreated,
      ownerName: data.ownerName,
      ownerId: data.ownerId,
      memberCount: data.members.length,
      currencyCode: data.currencyCode,
      ...startDateField(data.startDate),
      // hasBookings bleibt unbekannt (undefined): das Sheet fragt beim Währungswechsel vorsorglich nach
    }];
  }
  return withMemberCount(groups, data);
}

/** Mitglied entfernt (Event, DIV-80): eigene Entfernung nimmt die Gruppe heraus, sonst nur die Mitgliederzahl. */
export function applyMemberRemovedFromOverview(groups: GroupOverview[], data: GroupMembersEvent, userId?: number): GroupOverview[] {
  if (data.updatedMember.id === userId) return groups.filter(group => group.id !== data.id);
  return withMemberCount(groups, data);
}

/** Owner-Wechsel in der Übersicht: Name und ID des neuen Admins (DIV-80). */
export function applyOwnerChangeToOverview(groups: GroupOverview[], data: ChangeGroupOwnerDto): GroupOverview[] {
  return groups.map(group => group.id === data.groupId
    ? { ...group, ownerName: data.newOwner.userName, ownerId: data.newOwner.id }
    : group);
}

function withMemberCount(groups: GroupOverview[], data: GroupMembers): GroupOverview[] {
  return groups.map(group => group.id === data.id ? { ...group, memberCount: data.members.length } : group);
}

/**
 * Owner-Wechsel in der geladenen Mitgliederliste – nur, wenn sie zur betroffenen Gruppe gehört. Der neue Owner verlässt
 * die Mitglieder, der bisherige wird mit seiner User-ID (`ownerId`) Mitglied. Ist der neue Owner bereits Owner (Resync
 * lieferte schon den neuen Stand oder das Event kommt doppelt), bleibt die Liste unverändert.
 * DIV-135 (D2): Das Backend beginnt für beide Personen einen neuen Zeitraum ab dem Wechsel; weder Event noch Antwort
 * tragen ihn, und die App rät ihn nicht. Beide bleiben deshalb ohne Beginn, bis die Liste neu geladen wird.
 */
export function applyOwnerChange(groupMembers: GroupMembers, data: ChangeGroupOwnerDto): GroupMembers {
  if (groupMembers.id !== data.groupId || groupMembers.ownerId === data.newOwner.id) return groupMembers;
  const previousOwner: GroupMember = { id: groupMembers.ownerId, userName: groupMembers.ownerName };
  return {
    ...groupMembers,
    ownerName: data.newOwner.userName,
    ownerId: data.newOwner.id,
    ownerMembershipStart: null,
    members: [...groupMembers.members.filter(member => member.id !== data.newOwner.id), previousOwner],
  };
}
