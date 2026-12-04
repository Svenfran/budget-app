import { aGroup, aGroupOverview } from 'src/testing/test-data';
import { groupIcon, groupSelectItems } from './group-select-items';

// Gemeinsame Icon-Regel für Auswahl-Sheet, Seitenmenü und Header-Chip (DIV-127); deckt damit auch die Seitenmenü-
// Icons ab (AppComponent hat keine Spec)
describe('groupIcon (DIV-127)', () => {
  it('Gruppe ohne weitere Mitglieder → person-outline', () => {
    expect(groupIcon(0)).toBe('person-outline');
  });

  it('Gruppe mit Mitgliedern → people-outline', () => {
    expect(groupIcon(1)).toBe('people-outline');
    expect(groupIcon(12)).toBe('people-outline');
  });

  it('Mitgliederzahl unbekannt (Übersicht noch nicht geladen) → person-outline', () => {
    expect(groupIcon(undefined)).toBe('person-outline');
    expect(groupIcon(null)).toBe('person-outline');
  });
});

describe('groupSelectItems (DIV-116)', () => {
  const haushalt = aGroup({ name: 'Haushalt' });
  const eigene = aGroup({ name: 'Eigene Ausgaben' });
  const reise = aGroup({ name: 'Reisekasse' });

  it('Reihenfolge wie die Seitenmenü-Liste, aktive Gruppe markiert (AK2)', () => {
    const items = groupSelectItems([haushalt, eigene, reise], [], eigene.id);

    expect(items.map(item => item.name)).toEqual(['Haushalt', 'Eigene Ausgaben', 'Reisekasse']);
    expect(items.map(item => item.active)).toEqual([false, true, false]);
    expect(items[1].group).toBe(eigene);
  });

  it('Icon nach Mitgliederzahl aus der Gruppenübersicht wie im Seitenmenü (E1)', () => {
    const overview = [
      aGroupOverview({ id: haushalt.id, memberCount: 2 }),
      aGroupOverview({ id: eigene.id, memberCount: 0 }),
    ];

    const items = groupSelectItems([haushalt, eigene, reise], overview, haushalt.id);

    expect(items.map(item => item.icon)).toEqual(['people-outline', 'person-outline', 'person-outline']);
  });

  it('keine aktive Gruppe in der Liste (z. B. Platzhalter): nichts markiert', () => {
    expect(groupSelectItems([haushalt], [], -1).some(item => item.active)).toBeFalse();
  });

  it('leere Gruppenliste: keine Einträge', () => {
    expect(groupSelectItems([], [aGroupOverview()], haushalt.id)).toEqual([]);
  });
});
