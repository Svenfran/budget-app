import { DEFAULT_USE_CASE, nameAfterSelection, USE_CASES, useCaseText } from './use-cases';

// DIV-114: Anwendungsfälle und Vorbelegung des Gruppennamens (pure Funktionen)
describe('Anwendungsfälle der Ersteinrichtung', () => {
  it('bietet Eigene Ausgaben, Haushalt und Reisekasse in dieser Reihenfolge an, Haushalt ist vorausgewählt', () => {
    expect(USE_CASES.map(useCase => useCase.key)).toEqual(['own', 'household', 'travel']);
    expect(DEFAULT_USE_CASE).toBe('household');
  });

  it('bildet die i18n-Schlüssel je Anwendungsfall', () => {
    expect(useCaseText('travel', 'default_name')).toBe('onboarding.start.use_cases.travel.default_name');
    expect(useCaseText('own', 'title')).toBe('onboarding.start.use_cases.own.title');
  });

  describe('nameAfterSelection', () => {
    it('setzt bei leerem Feld den neuen Vorschlag', () => {
      expect(nameAfterSelection('', 'Haushalt', 'Reisekasse')).toBe('Reisekasse');
      expect(nameAfterSelection('   ', 'Haushalt', 'Reisekasse')).toBe('Reisekasse');
    });

    it('ersetzt den unveränderten Vorschlag der vorherigen Karte', () => {
      expect(nameAfterSelection('Haushalt', 'Haushalt', 'Reisekasse')).toBe('Reisekasse');
    });

    it('wertet Leerzeichen am Rand nicht als Änderung', () => {
      expect(nameAfterSelection(' Haushalt ', 'Haushalt', 'Reisekasse')).toBe('Reisekasse');
    });

    it('behält einen selbst eingegebenen Namen', () => {
      expect(nameAfterSelection('WG Lindenstraße', 'Haushalt', 'Reisekasse')).toBe('WG Lindenstraße');
      expect(nameAfterSelection('Haushalt 2', 'Haushalt', 'Reisekasse')).toBe('Haushalt 2');
    });
  });
});
