import { Init } from 'src/app/constants/default-values';
import { GroupMembers } from 'src/app/groupmembers/model/groupmembers-dto';
import { labelText, labelTextFor, memberLabels, membersOfGroup, nameKey, NamedUser } from './member-label';

/**
 * DIV-124: Zusatz „(#id)“ nur bei Namensgleichheit. Gemeinsame Testmatrix mit
 * `spring-backend/.../helper/export/ExportUserNamesSpec.groovy` – Fälle und Erwartungen auf beiden Seiten identisch halten.
 */
describe('memberLabels (DIV-124)', () => {
  const people = (entries: [number, string][]): NamedUser[] => entries.map(([id, userName]) => ({ id, userName }));
  /** Labels als Text je ID, in Einfügereihenfolge. */
  const texts = (entries: [number, string][]) =>
    [...memberLabels(people(entries)).entries()].map(([id, label]) => [id, labelText(label)]);

  describe('gemeinsame Testmatrix mit ExportUserNamesSpec', () => {
    it('ohne Kollision bleiben die Namen unverändert, die Reihenfolge bleibt erhalten', () => {
      expect(texts([[3, 'Cleo'], [1, 'Anna'], [2, 'Ben']])).toEqual([[3, 'Cleo'], [1, 'Anna'], [2, 'Ben']]);
    });

    it('leere Eingabe ergibt ein leeres Ergebnis', () => {
      expect(memberLabels([]).size).toBe(0);
    });

    it('zwei gleiche Namen bekommen beide ihre ID, ein anderer Name bleibt ohne Zusatz', () => {
      expect(texts([[17, 'Anna'], [18, 'Anna'], [20, 'Ben']])).toEqual([[17, 'Anna (#17)'], [18, 'Anna (#18)'], [20, 'Ben']]);
    });

    it('drei gleichnamige IDs bekommen jeweils ihre eigene ID', () => {
      expect(texts([[17, 'Anna'], [18, 'Anna'], [19, 'Anna']]))
        .toEqual([[17, 'Anna (#17)'], [18, 'Anna (#18)'], [19, 'Anna (#19)']]);
    });

    const kollisionen: [string, string][] = [
      ['klein mit Leerzeichen', 'anna '],
      ['NBSP an beiden Rändern', ' Anna '],
      ['Em Space vorn', ' Anna'],
      ['BOM vorn', '﻿Anna'],
      ['Tab und Zeilenumbruch', '\tAnna\n'],
    ];
    kollisionen.forEach(([fall, zweiter]) => {
      it(`Groß-/Kleinschreibung und Leerraum am Rand zählen nicht (${fall}): Kollision mit 'Anna'`, () => {
        expect(texts([[1, 'Anna'], [2, zweiter]])).toEqual([[1, 'Anna (#1)'], [2, `${zweiter} (#2)`]]);
      });
    });

    const keineKollision: [string, string][] = [
      ['Leerzeichen innen', 'An na'],
      ['NEL U+0085 am Rand', '\u0085Anna\u0085'],
    ];
    keineKollision.forEach(([fall, zweiter]) => {
      it(`keine Kollision bei innerem Leerraum oder NEL am Rand (${fall})`, () => {
        expect(texts([[1, 'Anna'], [2, zweiter]])).toEqual([[1, 'Anna'], [2, zweiter]]);
      });
    });

    const locale: [string, string, string, boolean][] = [
      ["'I' / 'i'", 'I', 'i', true],
      ['U+0130 (İ) / \'i\'', 'İ', 'i', false],
    ];
    locale.forEach(([fall, erster, zweiter, kollision]) => {
      it(`Kleinschreibung ohne Locale: ${fall} kollidiert: ${kollision}`, () => {
        const labels = memberLabels(people([[1, erster], [2, zweiter]]));

        expect(labels.get(1)!.suffix !== '').toBe(kollision);
        expect(labels.get(2)!.suffix !== '').toBe(kollision);
      });
    });

    it('ein Name, der wie ein Label aussieht, wird trotzdem unterscheidbar', () => {
      expect(texts([[17, 'Anna'], [18, 'Anna'], [19, 'Anna (#17)']]))
        .toEqual([[17, 'Anna (#17) (#17)'], [18, 'Anna (#18)'], [19, 'Anna (#17) (#19)']]);
    });

    it('zwei gelöschte Nutzer (gleiches übersetztes Label) bekommen beide ihre ID', () => {
      expect(texts([[5, 'Nutzer gelöscht'], [6, 'Nutzer gelöscht'], [7, 'Anna']]))
        .toEqual([[5, 'Nutzer gelöscht (#5)'], [6, 'Nutzer gelöscht (#6)'], [7, 'Anna']]);
    });

    it('alle Labels sind eindeutig – auch bei mehrfach verschachtelten Label-Namen', () => {
      const labels = memberLabels(people([[1, 'A'], [2, 'A'], [3, 'A (#1)'], [4, 'A (#1) (#1)'], [5, 'a (#1) (#3)']]));

      expect(new Set([...labels.values()].map(label => nameKey(labelText(label)))).size).toBe(5);
    });
  });

  describe('nur im Frontend', () => {
    it('gleiche ID doppelt: kein Zusatz, der erste Eintrag gewinnt', () => {
      expect(texts([[1, 'Anna'], [1, 'Ben']])).toEqual([[1, 'Anna']]);
    });

    // F-006: der Profilname kommt zuerst und verdrängt den veralteten Namen aus der Mitgliederliste
    it('veraltete Quelle: Profil „Anna“ vor altem Mitgliedsnamen „Ben“ → das andere Mitglied „Ben“ bleibt ohne Zusatz', () => {
      const labels = memberLabels(people([[7, 'Anna'], [7, 'Ben'], [8, 'Ben']]));

      expect(labelText(labels.get(7)!)).toBe('Anna');
      expect(labelText(labels.get(8)!)).toBe('Ben');
    });

    it('verglichen wird der Anzeigename: Marker „REMOVED“ wird über display entfernt', () => {
      const display = (name: string) => name.endsWith(' REMOVED') ? name.slice(0, -' REMOVED'.length) : name;

      const labels = memberLabels(people([[1, 'Anna'], [2, 'Anna REMOVED']]), display);

      expect(labels.get(1)).toEqual({ name: 'Anna', suffix: ' (#1)' });
      expect(labels.get(2)).toEqual({ name: 'Anna', suffix: ' (#2)' });
    });

    it('Name und Zusatz getrennt, labelText setzt sie zusammen', () => {
      const label = memberLabels(people([[1, 'Anna'], [2, 'Anna']])).get(2)!;

      expect(label).toEqual({ name: 'Anna', suffix: ' (#2)' });
      expect(labelText(label)).toBe('Anna (#2)');
    });

    it('labelTextFor: ohne Eintrag der Anzeigename ohne Zusatz', () => {
      const labels = memberLabels(people([[1, 'Anna'], [2, 'Anna']]));

      expect(labelTextFor(labels, { id: 2, userName: 'Anna' })).toBe('Anna (#2)');
      expect(labelTextFor(labels, { id: 9, userName: 'DELETED' }, () => 'Nutzer gelöscht')).toBe('Nutzer gelöscht');
    });
  });

  // F-010: nur die Mitgliederliste der angezeigten Gruppe zählt
  describe('membersOfGroup', () => {
    const wg: GroupMembers = {
      id: 3, name: 'WG', ownerId: 1, ownerName: 'Anna', members: [{ id: 2, userName: 'Ben' }],
    };

    it('passende Gruppe: Owner zuerst, dann die Mitglieder', () => {
      expect(membersOfGroup(wg, 3)).toEqual([{ id: 1, userName: 'Anna' }, { id: 2, userName: 'Ben' }]);
    });

    it('Liste einer anderen Gruppe (z. B. nach Gruppenwechsel) → leer', () => {
      expect(membersOfGroup(wg, 4)).toEqual([]);
    });

    it('Platzhalter vor dem Laden → leer', () => {
      expect(membersOfGroup(Init.DEFAULT_GROUP_MEMBERS, 3)).toEqual([]);
    });

    it('fremde Mitgliederliste fließt nicht in die Labels ein: kein Zusatz durch ein Mitglied einer anderen Gruppe', () => {
      const andereGruppe: GroupMembers = { ...wg, id: 4, members: [{ id: 17, userName: 'Anna' }] };
      const ersteller = [{ id: 18, userName: 'Anna' }];

      const labels = memberLabels([...membersOfGroup(andereGruppe, 3), ...ersteller]);

      expect(labelText(labels.get(18)!)).toBe('Anna');
      expect(labels.has(17)).toBeFalse();
    });
  });
});
