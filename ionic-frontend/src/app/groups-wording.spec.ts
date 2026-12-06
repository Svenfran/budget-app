import de from 'src/assets/i18n/de.json';
import en from 'src/assets/i18n/en.json';
import es from 'src/assets/i18n/es.json';

type Lang = 'de' | 'en' | 'es';
const translations: Record<Lang, object> = { de, en, es };

/** Wert eines Punkt-Schlüssels (`groups.title`); `undefined`, wenn er fehlt. */
function text(lang: Lang, key: string): unknown {
  return key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], translations[lang]);
}

/** Alle Texte unterhalb eines Teilbaums als `[Schlüssel, Text]`. */
function texts(node: unknown, prefix: string): [string, string][] {
  return Object.entries(node as Record<string, unknown>).reduce<[string, string][]>((all, [key, value]) =>
    all.concat(typeof value === 'object' && value !== null ? texts(value, `${prefix}${key}.`) : [[`${prefix}${key}`, String(value)]]), []);
}

/**
 * Einheitliche Gruppen-Navigation (DIV-129, AK6/AK8, E4/E5a): „Gruppe erstellen“ statt „hinzufügen“, „Gruppen verwalten“,
 * „Personen einladen“ statt „Mitglieder hinzufügen“ – in Seitenmenü, Auswahl-Sheet, Formular-Titel und Gruppenverwaltung.
 * Das englische Seitenmenü steht in Sentence Case.
 */
describe('Wording der Gruppen-Navigation (DIV-129)', () => {
  const expected: Record<string, Record<Lang, string>> = {
    'groups.title': { de: 'Gruppen verwalten', en: 'Manage groups', es: 'Gestionar grupos' },
    'groups.form_sheet.title_create': { de: 'Gruppe erstellen', en: 'Create group', es: 'Crear grupo' },
    'groups.select_sheet.create': { de: 'Gruppe erstellen', en: 'Create group', es: 'Crear grupo' },
    'groups.menu.members_hint': {
      de: 'Mitglieder anzeigen, Admin festlegen und Personen einladen',
      en: 'Show members, set the admin and invite people',
      es: 'Ver miembros, definir el administrador e invitar personas',
    },
    'navigation.groups.all': { de: 'Meine Gruppen', en: 'My groups', es: 'Mis grupos' },
    'navigation.groups.create': { de: 'Gruppe erstellen', en: 'Create group', es: 'Crear grupo' },
    'navigation.groups.join': { de: 'Gruppe beitreten', en: 'Join group', es: 'Unirse a un grupo' },
    'navigation.groups.edit': { de: 'Gruppen verwalten', en: 'Manage groups', es: 'Gestionar grupos' },
  };

  /** Direktes Hinzufügen gibt es nicht mehr; „Kategorie hinzufügen“ liegt außerhalb dieser Teilbäume. */
  const addWording: Record<Lang, RegExp> = { de: /hinzufüg/i, en: /\badd\b/i, es: /añadir|agregar/i };

  for (const lang of ['de', 'en', 'es'] as Lang[]) {
    describe(lang, () => {
      it('Zieltexte für Titel, Formular, Auswahl-Sheet, Kontextmenü-Hinweis und Seitenmenü', () => {
        for (const [key, values] of Object.entries(expected)) {
          expect(text(lang, key)).withContext(key).toBe(values[lang]);
        }
      });

      it('„Gruppe erstellen“ ist in Seitenmenü, Auswahl-Sheet und Formular-Titel exakt gleich', () => {
        const create = text(lang, 'navigation.groups.create');
        expect(text(lang, 'groups.select_sheet.create')).toBe(create);
        expect(text(lang, 'groups.form_sheet.title_create')).toBe(create);
      });

      it('kein „hinzufügen“ in groups.* und navigation.groups.*', () => {
        const hits = [...texts(text(lang, 'groups'), 'groups.'), ...texts(text(lang, 'navigation.groups'), 'navigation.groups.')]
          .filter(([, value]) => addWording[lang].test(value));
        expect(hits).toEqual([]);
      });
    });
  }

  it('en: Seitenmenü in Sentence Case – nach dem ersten Wort keine Großbuchstaben (außer Überschriften)', () => {
    const exceptions: string[] = []; // Eigennamen, falls einmal nötig
    const capitalizedLater = texts(text('en', 'navigation'), 'navigation.')
      .filter(([key]) => !key.endsWith('.header'))
      .filter(([, value]) => value.split(/\s+/).slice(1).some(word => /^[A-Z]/.test(word) && !exceptions.includes(word)));
    expect(capitalizedLater).toEqual([]);
  });
});
