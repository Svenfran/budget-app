import { Group } from 'src/app/model/group';
import { GroupOverview } from 'src/app/groupoverview/model/group-overview';

/** Gruppen-Icon: Gruppe mit Mitgliedern → `people-outline`, sonst `person-outline` (Gruppen haben keinen Typ). */
export type GroupIcon = 'people-outline' | 'person-outline';

/**
 * Icon-Regel für Gruppen (DIV-116/127), gemeinsam für Auswahl-Sheet, Seitenmenü und Header-Chip: `memberCount` aus der
 * Gruppenübersicht (Mitglieder ohne Owner); unbekannt (Übersicht noch nicht geladen) zählt wie ohne Mitglieder.
 */
export function groupIcon(memberCount: number | null | undefined): GroupIcon {
  return (memberCount ?? 0) > 0 ? 'people-outline' : 'person-outline';
}

/** Eintrag des Gruppen-Auswahl-Sheets (DIV-116). */
export interface GroupSelectItem {
  group: Group;
  name: string;
  /** Wie im Seitenmenü und im Header-Chip, siehe `groupIcon`. */
  icon: GroupIcon;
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
    icon: groupIcon(memberCounts.get(group.id)),
    active: group.id === activeGroupId,
  }));
}
