import { Group } from 'src/app/model/group';
import { GroupOverview } from 'src/app/groupoverview/model/group-overview';

/** Eintrag des Gruppen-Auswahl-Sheets (DIV-116). */
export interface GroupSelectItem {
  group: Group;
  name: string;
  /** Wie im Seitenmenü: Gruppe mit Mitgliedern → `people-outline`, sonst `person-outline` (Gruppen haben keinen Typ). */
  icon: 'people-outline' | 'person-outline';
  active: boolean;
}

/**
 * Einträge des Gruppen-Auswahl-Sheets in der Reihenfolge der Seitenmenü-Liste (`groupsSideNav`). Die Mitgliederzahl
 * kommt aus der Gruppenübersicht; fehlt der Eintrag dort (noch nicht geladen), zählt die Gruppe als ohne Mitglieder.
 */
export function groupSelectItems(groups: Group[], overview: GroupOverview[], activeGroupId: number): GroupSelectItem[] {
  const memberCounts = new Map(overview.map(entry => [entry.id, entry.memberCount]));
  return groups.map(group => ({
    group,
    name: group.name,
    icon: (memberCounts.get(group.id) ?? 0) > 0 ? 'people-outline' : 'person-outline',
    active: group.id === activeGroupId,
  }));
}
