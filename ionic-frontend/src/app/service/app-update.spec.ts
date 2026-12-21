import { fakeAsync, flushMicrotasks } from '@angular/core/testing';
import { AndroidAppConfigDto } from '../model/app-config-dto';
import {
  evaluateUpdate, installedVersionCode, LatestValueWriter, parseAndroidConfig, parseAppConfig, resumeCheckDue,
} from './app-update';

const android = (overrides: Partial<AndroidAppConfigDto> = {}): AndroidAppConfigDto => ({
  latestVersion: '0.2.0', latestVersionCode: 12, minSupportedVersionCode: 10,
  downloadUrl: 'https://example.org/download', ...overrides,
});

describe('app-update (DIV-153)', () => {

  describe('installedVersionCode', () => {
    it('liest den versionCode einer nativen App', () => {
      expect(installedVersionCode({ kind: 'native', version: '0.1.2', build: '10' })).toBe(10);
    });

    it('liefert null im Browser und bei nicht lesbarer Version', () => {
      expect(installedVersionCode({ kind: 'web' })).toBeNull();
      expect(installedVersionCode({ kind: 'unavailable' })).toBeNull();
    });

    it('liefert null für nicht-numerische, negative, leere oder 0-Codes', () => {
      for (const build of ['10a', '-1', '', '0', '1.5', ' 10', '99999999999999999999']) {
        expect(installedVersionCode({ kind: 'native', version: '0.1.2', build })).withContext(build).toBeNull();
      }
    });
  });

  describe('evaluateUpdate – Grenzwerte (min 10, latest 12)', () => {
    const config = android();

    it('Code < min → Pflichtupdate', () => {
      expect(evaluateUpdate(9, config)).toBe('required');
    });

    it('min ≤ Code < latest → optional', () => {
      expect(evaluateUpdate(10, config)).toBe('optional');
      expect(evaluateUpdate(11, config)).toBe('optional');
    });

    it('Code ≥ latest → kein Hinweis', () => {
      expect(evaluateUpdate(12, config)).toBe('none');
      expect(evaluateUpdate(13, config)).toBe('none');
    });

    it('vergleicht numerisch, nicht lexikografisch', () => {
      expect(evaluateUpdate(9, android({ minSupportedVersionCode: 10, latestVersionCode: 100 }))).toBe('required');
      expect(evaluateUpdate(20, android({ minSupportedVersionCode: 10, latestVersionCode: 100 }))).toBe('optional');
    });

    it('android null (Update-Management aus) → kein Hinweis', () => {
      expect(evaluateUpdate(1, null)).toBe('none');
    });
  });

  describe('parseAppConfig / parseAndroidConfig', () => {
    it('übernimmt eine gültige Konfiguration', () => {
      expect(parseAppConfig({ backendVersion: '0.2.0', android: android() })).toEqual({ valid: true, android: android() });
    });

    it('android null ist gültig', () => {
      expect(parseAppConfig({ backendVersion: '0.2.0', android: null })).toEqual({ valid: true, android: null });
    });

    it('min = latest ist gültig', () => {
      expect(parseAndroidConfig(android({ minSupportedVersionCode: 12 })).valid).toBeTrue();
    });

    it('lehnt ungültige Antworten ab', () => {
      const invalid: unknown[] = [
        null, undefined, 'text', {}, { backendVersion: '0.2.0' },
        { android: 'x' },
        { android: android({ latestVersionCode: 0 }) },
        { android: android({ minSupportedVersionCode: -1 }) },
        { android: android({ latestVersionCode: 1.5 }) },
        { android: { ...android(), latestVersionCode: '12' } },
        { android: android({ minSupportedVersionCode: 13 }) },
        { android: android({ latestVersion: ' ' }) },
        { android: { ...android(), latestVersion: undefined } },
        { android: android({ downloadUrl: 'http://example.org/download' }) },
        { android: android({ downloadUrl: 'kein link' }) },
        { android: { ...android(), downloadUrl: undefined } },
      ];
      invalid.forEach((body, i) => expect(parseAppConfig(body)).withContext(`Fall ${i}`).toEqual({ valid: false }));
    });
  });

  describe('resumeCheckDue', () => {
    const hour = 3600000;

    it('prüft sofort ohne bisherige erfolgreiche Prüfung oder nach einem Fehler', () => {
      expect(resumeCheckDue(null, 1000, hour, false)).toBeTrue();
      expect(resumeCheckDue(1000, 1001, hour, true)).toBeTrue();
    });

    it('drosselt auf das Intervall seit der letzten erfolgreichen Prüfung', () => {
      expect(resumeCheckDue(1000, 1000 + hour - 1, hour, false)).toBeFalse();
      expect(resumeCheckDue(1000, 1000 + hour, hour, false)).toBeTrue();
    });
  });

  describe('LatestValueWriter', () => {
    let resolvers: Array<{ value: number; resolve: () => void; reject: (e: unknown) => void }>;
    let writer: LatestValueWriter<number>;

    beforeEach(() => {
      resolvers = [];
      writer = new LatestValueWriter<number>(value => new Promise<void>((resolve, reject) =>
        resolvers.push({ value, resolve, reject })), 'Test');
      spyOn(console, 'warn');
    });

    it('schreibt nach einem laufenden Write nur noch den neuesten Wert', fakeAsync(() => {
      writer.submit(1);
      writer.submit(2);
      writer.submit(3);
      writer.submit(4);
      expect(resolvers.map(r => r.value)).toEqual([1]);

      resolvers[0].resolve();
      flushMicrotasks();
      expect(resolvers.map(r => r.value)).toEqual([1, 4]);

      resolvers[1].resolve();
      flushMicrotasks();
      expect(resolvers.length).toBe(2);
    }));

    it('ein abgelehnter Write blockiert keine späteren und bleibt nicht unbehandelt', fakeAsync(() => {
      writer.submit(1);
      resolvers[0].reject(new Error('kaputt'));
      flushMicrotasks();
      expect(console.warn).toHaveBeenCalled();

      writer.submit(2);
      expect(resolvers.map(r => r.value)).toEqual([1, 2]);
    }));
  });
});
