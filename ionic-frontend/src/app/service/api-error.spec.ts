import { apiErrorCode, apiErrorDetails, apiErrorUserId } from './api-error';

describe('api-error', () => {
  const withBody = (error: unknown) => ({ status: 400, error });

  describe('apiErrorCode', () => {
    it('liest den Code aus dem JSON-Fehlerbody', () => {
      expect(apiErrorCode(withBody({ code: 'INCORRECT_PASSWORD', message: 'Incorrect password' }))).toBe('INCORRECT_PASSWORD');
    });

    it('wertet nur den Code aus, nicht den Text', () => {
      expect(apiErrorCode(withBody({ code: 'INCORRECT_PASSWORD', message: 'geänderter Text' }))).toBe('INCORRECT_PASSWORD');
    });

    [
      { name: 'Text-Body (Legacy-Format)', body: 'Incorrect password' },
      { name: 'JSON ohne Code (Spring-Standardfehler)', body: { status: 500, error: 'Internal Server Error' } },
      { name: 'Code ist kein String', body: { code: 42 } },
      { name: 'null-Body', body: null },
      { name: 'ProgressEvent (Netzwerkfehler)', body: new ProgressEvent('error') },
      { name: 'Blob (Export)', body: new Blob(['{"code":"X"}']) },
    ].forEach(c => {
      it(`liefert null bei ${c.name}`, () => {
        expect(apiErrorCode(withBody(c.body))).toBeNull();
      });
    });

    it('liefert null ohne Fehlerobjekt', () => {
      expect(apiErrorCode(null)).toBeNull();
      expect(apiErrorCode(undefined)).toBeNull();
      expect(apiErrorCode('boom')).toBeNull();
    });
  });

  describe('apiErrorUserId', () => {
    it('liest details.userId', () => {
      expect(apiErrorUserId(withBody({ code: 'DATE_NOT_WITHIN_MEMBERSHIP', details: { userId: 42 } }))).toBe(42);
    });

    [
      { name: 'ohne details', body: { code: 'DATE_NOT_WITHIN_MEMBERSHIP' } },
      { name: 'userId kein Number', body: { code: 'DATE_NOT_WITHIN_MEMBERSHIP', details: { userId: '42' } } },
      { name: 'details kein Objekt', body: { code: 'DATE_NOT_WITHIN_MEMBERSHIP', details: 42 } },
      { name: 'Text-Body', body: 'Date purchased is not within membership period' },
      { name: 'null-Body', body: null },
    ].forEach(c => {
      it(`liefert null ${c.name}`, () => {
        expect(apiErrorUserId(withBody(c.body))).toBeNull();
      });
    });
  });

  // DIV-135: Konflikt-Details beim Erstellen einer Einladung
  describe('apiErrorDetails', () => {
    it('liefert details als Objekt, auch mit null-Werten', () => {
      expect(apiErrorDetails(withBody({ code: 'INVITATION_SETTINGS_CONFLICT', details: { costShareStart: null } })))
        .toEqual({ costShareStart: null });
    });

    [
      { name: 'ohne details', body: { code: 'INVITATION_SETTINGS_CONFLICT' } },
      { name: 'details ist kein Objekt', body: { code: 'X', details: '2026-01-01' } },
      { name: 'details ist ein Array', body: { code: 'X', details: [1] } },
      { name: 'details ist null', body: { code: 'X', details: null } },
      { name: 'Text-Body', body: 'Conflict' },
      { name: 'ProgressEvent', body: new ProgressEvent('error') },
      { name: 'null-Body', body: null },
    ].forEach(c => {
      it(`liefert null bei ${c.name}`, () => {
        expect(apiErrorDetails(withBody(c.body))).toBeNull();
      });
    });

    it('liefert null ohne Fehlerobjekt', () => {
      expect(apiErrorDetails(null)).toBeNull();
      expect(apiErrorDetails(undefined)).toBeNull();
    });
  });
});
