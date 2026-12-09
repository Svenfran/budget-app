import { REFERENCE_DATE } from 'src/testing/test-data';
import { toIsoDay } from 'src/app/domains/cartlist/iso-day';
import {
  currencyOptions, GROUP_NAME_MAX_LENGTH, groupForm, GroupFormGroup, needsCurrencyConfirmation, startDateEcho, toGroup, utcToday,
} from './group-form';

describe('group-form (DIV-80)', () => {
  describe('groupForm', () => {
    it('ist mit einem Namen gültig und übernimmt den Startwert', () => {
      const form = groupForm('Haushalt');

      expect(form.valid).toBeTrue();
      expect(form.getRawValue()).toEqual({ name: 'Haushalt', currencyCode: 'EUR', startMode: 'today', startDate: null });
    });

    it('leer oder nur Leerzeichen ist ungültig (required)', () => {
      for (const name of ['', '   ']) {
        const form = groupForm(name);

        expect(form.controls.name.errors).toEqual({ required: true });
      }
    });

    it('höchstens GROUP_NAME_MAX_LENGTH Zeichen', () => {
      expect(groupForm('a'.repeat(GROUP_NAME_MAX_LENGTH)).valid).toBeTrue();
      expect(groupForm('a'.repeat(GROUP_NAME_MAX_LENGTH + 1)).controls.name.errors?.['maxlength']).toBeTruthy();
    });
  });

  describe('toGroup', () => {
    it('neue Gruppe: getrimmter Name, Platzhalter-ID und aktuelles Datum', () => {
      jasmine.clock().install();
      jasmine.clock().mockDate(REFERENCE_DATE);
      try {
        expect(toGroup({ name: '  Verein  ', currencyCode: 'USD' }))
          .toEqual({ id: REFERENCE_DATE.getTime(), name: 'Verein', dateCreated: REFERENCE_DATE, currencyCode: 'USD' });
      } finally {
        jasmine.clock().uninstall();
      }
    });

    it('bestehende Gruppe: ID und Gründungsdatum bleiben, Name getrimmt', () => {
      const existing = { id: 7, dateCreated: new Date('2024-01-01T00:00:00Z') };

      expect(toGroup({ name: ' WG neu ', currencyCode: 'EUR' }, existing))
        .toEqual({ id: 7, name: 'WG neu', dateCreated: existing.dateCreated, currencyCode: 'EUR' });
    });
  });

  // DIV-77: Währung
  describe('Währung', () => {
    it('neue Gruppe: EUR vorausgewählt; Bearbeiten: Währung der Gruppe; fehlend oder kein ISO-Code: EUR', () => {
      expect(groupForm('Neu').controls.currencyCode.value).toBe('EUR');
      expect(groupForm('WG', 'CHF').controls.currencyCode.value).toBe('CHF');
      expect(groupForm('WG', undefined).controls.currencyCode.value).toBe('EUR');
      ['', 'usd', 'EURO', 'E1R'].forEach(code => expect(groupForm('WG', code).controls.currencyCode.value).toBe('EUR'));
    });

    it('dieser App-Version unbekannte Währung (z. B. später eingeführt) bleibt beim Bearbeiten erhalten', () => {
      const form = groupForm('WG', 'JPY');

      expect(form.controls.currencyCode.value).toBe('JPY');
      expect(toGroup(form.getRawValue(), { id: 7, dateCreated: new Date(0) }).currencyCode).toBe('JPY');
      expect(needsCurrencyConfirmation({ currencyCode: 'JPY', hasBookings: true }, form.getRawValue())).toBeFalse();
    });

    it('currencyOptions: alle unterstützten Währungen; eine unbekannte aktuelle am Ende ohne Namen', () => {
      const standard = currencyOptions('EUR');
      expect(standard.map(o => o.code)).toEqual(['EUR', 'USD', 'GBP', 'CHF', 'CAD', 'AUD', 'MXN', 'BRL', 'PLN', 'CZK', 'NOK', 'SEK']);
      expect(standard.every(o => o.known)).toBeTrue();
      expect(currencyOptions()).toEqual(standard);

      const mitUnbekannter = currencyOptions('JPY');
      expect(mitUnbekannter.length).toBe(13);
      expect(mitUnbekannter[12]).toEqual({ code: 'JPY', symbol: '¥', known: false });
    });

    ([
      { fall: 'Währung geändert, Buchungen', hasBookings: true, code: 'USD', erwartet: true },
      { fall: 'Währung geändert, hasBookings unbekannt (Live-Event)', hasBookings: undefined, code: 'USD', erwartet: true },
      { fall: 'Währung geändert, keine Buchungen', hasBookings: false, code: 'USD', erwartet: false },
      { fall: 'Währung unverändert, Buchungen', hasBookings: true, code: 'EUR', erwartet: false },
    ] as const).forEach(({ fall, hasBookings, code, erwartet }) => {
      it(`needsCurrencyConfirmation: ${fall} → ${erwartet}`, () => {
        expect(needsCurrencyConfirmation({ currencyCode: 'EUR', hasBookings }, { currencyCode: code })).toBe(erwartet);
      });
    });

    it('needsCurrencyConfirmation: beim Anlegen (keine Gruppe) nie', () => {
      expect(needsCurrencyConfirmation(undefined, { currencyCode: 'USD' })).toBeFalse();
    });
  });

  // DIV-133: fachlicher Gruppenbeginn beim Anlegen
  describe('Gruppenbeginn', () => {
    afterEach(() => jasmine.clock().uninstall());

    /** Uhr auf einen UTC-Zeitpunkt stellen; die Fälle sind so gewählt, dass sie in jeder Gerätezone gelten. */
    function clockAt(iso: string) {
      jasmine.clock().uninstall();
      jasmine.clock().install();
      jasmine.clock().mockDate(new Date(iso));
    }

    function customForm(startDate: string | null): GroupFormGroup {
      const form = groupForm('WG');
      form.controls.startMode.setValue('custom');
      form.controls.startDate.setValue(startDate);
      return form;
    }

    it('„Ab heute“ (Standard): gültig, toGroup ohne Key startDate (AC1)', () => {
      const form = groupForm('WG');

      expect(form.controls.startMode.value).toBe('today');
      expect(form.valid).toBeTrue();
      expect('startDate' in toGroup(form.getRawValue())).toBeFalse();
    });

    it('früheres Datum wird unverändert gesendet, auch mehrere Jahre zurück', () => {
      clockAt('2026-12-20T12:00:00Z');

      expect(toGroup(customForm('2026-12-01').getRawValue()).startDate).toBe('2026-12-01');
      expect(toGroup(customForm('2019-01-01').getRawValue()).startDate).toBe('2019-01-01');
    });

    it('Bearbeiten sendet nie startDate', () => {
      const form = customForm('2019-01-01');

      expect('startDate' in toGroup(form.getRawValue(), { id: 7, dateCreated: new Date(0) })).toBeFalse();
    });

    it('ein ausdrücklich gewählter lokaler heutiger Tag wird nicht in „Ab heute“ umgewandelt', () => {
      clockAt('2026-12-20T12:00:00Z');
      const today = toIsoDay(new Date());

      expect(toGroup(customForm(today).getRawValue()).startDate).toBe(today);
    });

    it('UTC-Grenze östlich: lokal schon 21.12., UTC noch 20.12. → 20.12. gültig, 21.12. Zukunft', () => {
      clockAt('2026-12-20T23:30:00Z');

      expect(utcToday()).toBe('2026-12-20');
      expect(customForm('2026-12-20').valid).toBeTrue();
      expect(customForm('2026-12-21').errors).toEqual({ startDateFuture: true });
    });

    it('UTC-Grenze westlich: lokal noch 20.12., UTC schon 21.12. → 21.12. gültig, 22.12. Zukunft', () => {
      clockAt('2026-12-21T01:00:00Z');

      expect(utcToday()).toBe('2026-12-21');
      expect(customForm('2026-12-21').valid).toBeTrue();
      expect(customForm('2026-12-22').errors).toEqual({ startDateFuture: true });
    });

    it('Fehler liegen auf der Gruppe: ohne Datum startDateRequired, Zukunft startDateFuture', () => {
      clockAt('2026-12-20T12:00:00Z');
      const ohne = customForm(null);
      const zukunft = customForm('2026-12-21');

      expect(ohne.errors).toEqual({ startDateRequired: true });
      expect(zukunft.errors).toEqual({ startDateFuture: true });
      expect(ohne.controls.startDate.errors).toBeNull();
      expect(zukunft.controls.startDate.errors).toBeNull();
    });

    it('UTC-Mitternacht: ein Zukunftsdatum wird nach updateValueAndValidity ohne Eingabe gültig', () => {
      clockAt('2026-12-20T23:00:00Z');
      const form = customForm('2026-12-21');
      expect(form.errors).toEqual({ startDateFuture: true });

      jasmine.clock().mockDate(new Date('2026-12-21T00:30:00Z'));
      form.updateValueAndValidity();

      expect(form.valid).toBeTrue();
      expect(toGroup(form.getRawValue()).startDate).toBe('2026-12-21');
    });

    [
      { fall: 'leeres Datum', startDate: null },
      { fall: 'Zukunftsdatum', startDate: '2026-12-21' },
    ].forEach(({ fall, startDate }) => {
      it(`Moduswechsel auf „Ab heute“ macht das Formular sofort gültig (${fall})`, () => {
        clockAt('2026-12-20T12:00:00Z');
        const form = customForm(startDate);
        expect(form.invalid).toBeTrue();

        form.controls.startMode.setValue('today');

        expect(form.valid).toBeTrue();
        expect(form.errors).toBeNull();
        expect('startDate' in toGroup(form.getRawValue())).toBeFalse();
      });
    });

    it('startDateEcho: ok, missing (fehlt oder null), differs', () => {
      expect(startDateEcho(undefined, {})).toBe('ok');
      expect(startDateEcho(undefined, { startDate: '2026-12-20' })).toBe('ok');
      expect(startDateEcho('2026-12-01', { startDate: '2026-12-01' })).toBe('ok');
      expect(startDateEcho('2026-12-01', {})).toBe('missing');
      expect(startDateEcho('2026-12-01', { startDate: null as unknown as string })).toBe('missing');
      expect(startDateEcho('2026-12-01', { startDate: '2026-12-20' })).toBe('differs');
    });
  });
});
