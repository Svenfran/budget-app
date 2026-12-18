import { formatDisplayDate, groupMinDay, isoDayOf, isValidIsoDay, toIsoDay, utcToday } from './iso-day';

// Verschoben aus filter-sheet/cart-filter-form.spec.ts (DIV-70 Phase 4); feste lokale Daten, nie das aktuelle.
describe('iso-day', () => {
  it('formatDisplayDate: ISO-Tag → dd.MM.yyyy', () => {
    expect(formatDisplayDate('2025-06-05')).toBe('05.06.2025');
  });

  it('isoDayOf: Tagesanteil eines ion-datetime-Werts ohne Zeitzonenverschiebung', () => {
    expect(isoDayOf('2025-06-05')).toBe('2025-06-05');
    expect(isoDayOf('2025-06-05T23:59:00')).toBe('2025-06-05');
    expect(isoDayOf('2025-06-05T00:30:00+02:00')).toBe('2025-06-05');
  });

  it('toIsoDay: lokaler Kalendertag, zweistellig aufgefüllt', () => {
    expect(toIsoDay(new Date(2025, 0, 5, 23, 59))).toBe('2025-01-05');
  });

  // DIV-133 (E3, T32/T34): Untergrenze aus dem fachlichen Gruppenbeginn, als Kalendertag ohne Verschiebung (beide CI-Zonen)
  describe('groupMinDay', () => {
    // UTC-Mitternacht: westlich von UTC lokal noch der Vortag – darf den Beginn nicht verschieben
    const dateCreated = new Date('2026-12-20T00:30:00Z');

    it('übernimmt startDate unverändert als Kalendertag', () => {
      expect(groupMinDay({ startDate: '2026-12-01', dateCreated })).toBe('2026-12-01');
    });

    it('auch mehrere Jahre zurück (Pflichtszenario 10.4, Variante)', () => {
      expect(groupMinDay({ startDate: '2019-01-01', dateCreated })).toBe('2019-01-01');
    });

    it('ohne startDate (gespeicherte Gruppe von vor dem Update, Backend vor DIV-132): lokaler Tag von dateCreated wie bisher', () => {
      const created = new Date(2025, 0, 1, 12, 0);
      expect(groupMinDay({ dateCreated: created })).toBe('2025-01-01');
      expect(groupMinDay({ startDate: undefined, dateCreated: created })).toBe('2025-01-01');
    });

    it('kein ISO-Tag (unerwartetes Format): Rückfall auf dateCreated statt eines ungültigen minDate', () => {
      const created = new Date(2025, 0, 1, 12, 0);
      expect(groupMinDay({ startDate: '2026-12-01T00:00:00Z', dateCreated: created })).toBe('2025-01-01');
    });
  });

  // DIV-135: Mitgliedschaftsbeginn und Konflikt-Details nur als echter Kalendertag
  describe('isValidIsoDay', () => {
    it('akzeptiert echte Kalendertage inkl. 29.02. im Schaltjahr', () => {
      expect(isValidIsoDay('2026-10-01')).toBeTrue();
      expect(isValidIsoDay('2028-02-29')).toBeTrue();
      expect(isValidIsoDay('2000-02-29')).toBeTrue();
      expect(isValidIsoDay('2026-12-31')).toBeTrue();
    });

    it('lehnt unmögliche Tage ab, statt sie wie Date überlaufen zu lassen', () => {
      expect(isValidIsoDay('2026-02-29')).toBeFalse();
      expect(isValidIsoDay('2100-02-29')).toBeFalse();
      expect(isValidIsoDay('2026-02-31')).toBeFalse();
      expect(isValidIsoDay('2026-04-31')).toBeFalse();
      expect(isValidIsoDay('2026-13-01')).toBeFalse();
      expect(isValidIsoDay('2026-00-10')).toBeFalse();
      expect(isValidIsoDay('2026-10-00')).toBeFalse();
    });

    it('lehnt andere Formen und Nicht-Strings ab', () => {
      expect(isValidIsoDay('2026-1-1')).toBeFalse();
      expect(isValidIsoDay('2026-10-01T00:00:00Z')).toBeFalse();
      expect(isValidIsoDay('')).toBeFalse();
      expect(isValidIsoDay(null)).toBeFalse();
      expect(isValidIsoDay(undefined)).toBeFalse();
      expect(isValidIsoDay(20261001)).toBeFalse();
    });
  });

  // DIV-133, verschoben aus group-form.ts (DIV-135, D3): UTC-Tag der Geräteuhr, unabhängig von der lokalen Zone
  describe('utcToday', () => {
    it('liefert den UTC-Tag eines Instants', () => {
      expect(utcToday(new Date('2026-12-12T23:30:00Z'))).toBe('2026-12-12');
      expect(utcToday(new Date('2026-12-13T01:00:00Z'))).toBe('2026-12-13');
    });
  });
});
