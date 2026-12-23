import { HttpTestingController } from '@angular/common/http/testing';
import { fakeAsync, flushMicrotasks, TestBed, tick } from '@angular/core/testing';
import { environment } from 'src/environments/environment';
import { provideServiceTesting, storageServiceFake } from 'src/testing/test-providers';
import { APP_UPDATE_STORAGE, INIT_NUMBERS } from '../constants/default-values';
import { AndroidAppConfigDto } from '../model/app-config-dto';
import { APP_INFO, InstalledAppInfo } from './app-info';
import { AppUpdateService, UpdateCheckResult } from './app-update.service';
import { StorageService } from './storage.service';

const configUrl = `${environment.apiBaseUrl}/api/app/config`;
const NATIVE_10: InstalledAppInfo = { kind: 'native', version: '0.1.2', build: '10' };

const android = (overrides: Partial<AndroidAppConfigDto> = {}): AndroidAppConfigDto => ({
  latestVersion: '0.2.0', latestVersionCode: 11, minSupportedVersionCode: 1,
  downloadUrl: 'https://example.org/download', ...overrides,
});
/** Pflichtupdate für Code 10. */
const LOCK = android({ latestVersionCode: 11, minSupportedVersionCode: 11 });

/** Von außen auflösbares Promise (verzögerter Speicherzugriff). */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

describe('AppUpdateService (DIV-153)', () => {
  let service: AppUpdateService;
  let http: HttpTestingController;
  let storage: StorageService;

  /** Speicher vorbelegen (in-memory Fake), dann Service mit gegebener App-Info erzeugen. */
  function setup(info: InstalledAppInfo = NATIVE_10, stored: Partial<Record<APP_UPDATE_STORAGE, unknown>> = {}) {
    storage = storageServiceFake();
    Object.entries(stored).forEach(([key, value]) => void storage.setItem(key, value));
    TestBed.configureTestingModule({
      providers: [
        ...provideServiceTesting(),
        { provide: StorageService, useValue: storage },
        { provide: APP_INFO, useValue: Promise.resolve(info) },
      ],
    });
    service = TestBed.inject(AppUpdateService);
    http = TestBed.inject(HttpTestingController);
  }

  /** Startet eine Prüfung und gibt den ausstehenden Request zurück. */
  function startCheck(): { result: () => UpdateCheckResult | undefined; req: ReturnType<HttpTestingController['expectOne']> } {
    let result: UpdateCheckResult | undefined;
    service.check().then(r => result = r);
    flushMicrotasks();
    const req = http.expectOne(configUrl);
    return { result: () => result, req };
  }

  function respond(body: unknown): UpdateCheckResult | undefined {
    const { result, req } = startCheck();
    expect(req.request.method).toBe('GET');
    req.flush(body as object | null);
    flushMicrotasks();
    return result();
  }

  async function storedConfig(): Promise<unknown> {
    return storage.getItem(APP_UPDATE_STORAGE.CONFIG);
  }

  beforeEach(() => spyOn(console, 'warn'));

  afterEach(() => http.verify());

  describe('Prüfung', () => {
    it('optional: Zustand, Ziel und gespeicherte Konfiguration', fakeAsync(() => {
      setup();
      expect(respond({ backendVersion: '0.2.0', android: android() })).toBe('optional');

      expect(service.state()).toEqual({ kind: 'optional', installedCode: 10, target: android() });
      expect(service.resolved()).toBeTrue();
      expect(service.checkPending()).toBeFalse();
      expect(service.syncBlocked()).toBeFalse();
      let saved: unknown;
      storedConfig().then(v => saved = v);
      flushMicrotasks();
      expect(saved).toEqual(android());
    }));

    it('Pflichtupdate sperrt den Sync', fakeAsync(() => {
      setup();
      expect(respond({ backendVersion: '0.2.0', android: LOCK })).toBe('required');
      expect(service.syncBlocked()).toBeTrue();
    }));

    it('android null: kein Hinweis und gespeichert null', fakeAsync(() => {
      setup(NATIVE_10, { [APP_UPDATE_STORAGE.CONFIG]: LOCK });
      expect(respond({ backendVersion: '0.2.0', android: null })).toBe('none');
      expect(service.state().kind).toBe('none');
      let saved: unknown = 'unverändert';
      storedConfig().then(v => saved = v);
      flushMicrotasks();
      expect(saved).toBeNull();
    }));

    it('Fehler und ungültige Antwort: Zustand bleibt, nur checkPending', fakeAsync(() => {
      setup();
      respond({ backendVersion: '0.2.0', android: LOCK });

      const failed = startCheck();
      failed.req.flush('kaputt', { status: 500, statusText: 'Server Error' });
      flushMicrotasks();
      expect(failed.result()).toBe('error');
      expect(service.state().kind).toBe('required');
      expect(service.checkPending()).toBeTrue();

      expect(respond({ backendVersion: '0.2.0', android: android({ minSupportedVersionCode: 99 }) })).toBe('error');
      expect(service.state().kind).toBe('required');
    }));

    it('ein Fehler leitet nie ein Pflichtupdate ab und klärt den Start nicht', fakeAsync(() => {
      setup();
      expect(respond({ unerwartet: true })).toBe('error');
      expect(service.state().kind).toBe('unknown');
      expect(service.resolved()).toBeFalse();
    }));

    it('Timeout nach APP_CONFIG_TIMEOUT_MS zählt als Fehler', fakeAsync(() => {
      setup();
      const { result, req } = startCheck();
      tick(INIT_NUMBERS.APP_CONFIG_TIMEOUT_MS);
      flushMicrotasks();
      expect(req.cancelled).toBeTrue();
      expect(result()).toBe('error');
      expect(service.checkPending()).toBeTrue();
    }));

    it('gleichzeitige Prüfungen teilen sich einen Request', fakeAsync(() => {
      setup();
      const results: UpdateCheckResult[] = [];
      service.check().then(r => results.push(r));
      service.check().then(r => results.push(r));
      flushMicrotasks();
      http.expectOne(configUrl).flush({ backendVersion: '0.2.0', android: null });
      flushMicrotasks();
      expect(results).toEqual(['none', 'none']);
    }));

    it('Browser: keine Prüfung, kein Request, nie gesperrt', fakeAsync(() => {
      setup({ kind: 'web' });
      let result: UpdateCheckResult | undefined;
      service.check().then(r => result = r);
      service.restore();
      flushMicrotasks();
      http.expectNone(configUrl);
      expect(result).toBe('skipped');
      expect(service.state().kind).toBe('none');
      expect(service.syncBlocked()).toBeFalse();
    }));

    it('nicht lesbare Version: wie Browser', fakeAsync(() => {
      setup({ kind: 'unavailable' });
      service.restore();
      flushMicrotasks();
      expect(service.syncBlocked()).toBeFalse();
    }));
  });

  describe('Restore', () => {
    it('gespeicherte Sperre gilt sofort (auch offline)', fakeAsync(() => {
      setup(NATIVE_10, { [APP_UPDATE_STORAGE.CONFIG]: LOCK });
      expect(service.syncBlocked()).toBeTrue();
      service.restore();
      flushMicrotasks();
      expect(service.state()).toEqual({ kind: 'required', installedCode: 10, target: LOCK });
      expect(service.resolved()).toBeTrue();
      expect(service.syncBlocked()).toBeTrue();
    }));

    it('nach Installation der neuen APK greift die gespeicherte Sperre nicht mehr', fakeAsync(() => {
      setup({ kind: 'native', version: '0.2.0', build: '11' }, { [APP_UPDATE_STORAGE.CONFIG]: LOCK });
      service.restore();
      flushMicrotasks();
      expect(service.state().kind).toBe('none');
      expect(service.syncBlocked()).toBeFalse();
    }));

    it('nichts gespeichert, null oder ungültig: keine Sperre, Start geklärt', fakeAsync(() => {
      for (const stored of [undefined, null, { kaputt: true }, android({ downloadUrl: 'http://x' })]) {
        TestBed.resetTestingModule();
        setup(NATIVE_10, stored === undefined ? {} : { [APP_UPDATE_STORAGE.CONFIG]: stored });
        service.restore();
        flushMicrotasks();
        expect(service.state().kind).withContext(JSON.stringify(stored)).toBe('none');
        expect(service.syncBlocked()).withContext(JSON.stringify(stored)).toBeFalse();
      }
    }));

    it('Lesefehler zählt als nichts gespeichert', fakeAsync(() => {
      setup();
      spyOn(storage, 'getItem').and.rejectWith(new Error('Preferences kaputt'));
      service.restore();
      flushMicrotasks();
      expect(service.state().kind).toBe('none');
      expect(service.syncBlocked()).toBeFalse();
      expect(service.deferredLoaded()).toBeTrue();
    }));

    it('hängender Restore: gesperrt, auch nach Fehler; eine gelungene Prüfung gibt frei', fakeAsync(() => {
      setup();
      spyOn(storage, 'getItem').and.returnValue(new Promise(() => undefined));
      service.restore();
      flushMicrotasks();
      expect(service.syncBlocked()).toBeTrue();

      const failed = startCheck();
      failed.req.error(new ProgressEvent('error'));
      flushMicrotasks();
      expect(service.syncBlocked()).toBeTrue();

      respond({ backendVersion: '0.2.0', android: null });
      expect(service.syncBlocked()).toBeFalse();
    }));
  });

  describe('Vorrang Server vor Restore (Codex-Review 3 F-001)', () => {
    let configRead: ReturnType<typeof deferred<unknown>>;

    function setupDelayedRestore(stored: unknown) {
      setup();
      configRead = deferred<unknown>();
      const original = storage.getItem.bind(storage);
      spyOn(storage, 'getItem').and.callFake(<T>(key: string) =>
        (key === APP_UPDATE_STORAGE.CONFIG ? configRead.promise : original<T>(key)) as Promise<T | null>);
      service.restore();
      flushMicrotasks();
      return stored;
    }

    function savedConfig(): unknown {
      let saved: unknown = 'nichts';
      (storage.getItem as jasmine.Spy).and.callThrough();
      storedConfig().then(v => saved = v);
      flushMicrotasks();
      return saved;
    }

    it('gespeicherte Sperre, Server null zuerst: Restore danach ändert nichts', fakeAsync(() => {
      const stored = setupDelayedRestore(LOCK);
      respond({ backendVersion: '0.2.0', android: null });
      configRead.resolve(stored);
      flushMicrotasks();

      expect(service.state().kind).toBe('none');
      expect(service.syncBlocked()).toBeFalse();
      expect(savedConfig()).toBeNull();
    }));

    it('gespeicherte Sperre, Restore zuerst: erst gesperrt, dann vom Server aufgehoben', fakeAsync(() => {
      const stored = setupDelayedRestore(LOCK);
      configRead.resolve(stored);
      flushMicrotasks();
      expect(service.state().kind).toBe('required');

      respond({ backendVersion: '0.2.0', android: null });
      expect(service.state().kind).toBe('none');
      expect(service.syncBlocked()).toBeFalse();
      expect(savedConfig()).toBeNull();
    }));

    it('nichts gespeichert, Server-Sperre zuerst: Sperre bleibt nach spätem Restore', fakeAsync(() => {
      setupDelayedRestore(null);
      respond({ backendVersion: '0.2.0', android: LOCK });
      configRead.resolve(null);
      flushMicrotasks();

      expect(service.state().kind).toBe('required');
      expect(service.syncBlocked()).toBeTrue();
      expect(savedConfig()).toEqual(LOCK);
    }));
  });

  describe('Speichern (Codex-Review 4 F-001)', () => {
    it('abgelehnter Write: Zustand korrekt, ein späteres Ergebnis wird trotzdem gespeichert', fakeAsync(() => {
      setup();
      const original = storage.setItem.bind(storage);
      const setItem = spyOn(storage, 'setItem').and.rejectWith(new Error('voll'));
      respond({ backendVersion: '0.2.0', android: LOCK });
      expect(service.state().kind).toBe('required');
      expect(console.warn).toHaveBeenCalledWith('App-Konfiguration nicht gespeichert', jasmine.any(Error));

      setItem.and.callFake(original);
      respond({ backendVersion: '0.2.0', android: null });
      let saved: unknown = 'nichts';
      storedConfig().then(v => saved = v);
      flushMicrotasks();
      expect(saved).toBeNull();
    }));

    it('mehrere Ergebnisse während eines laufenden Writes: danach genau ein Write mit dem neuesten', fakeAsync(() => {
      setup();
      const writes: Array<{ value: unknown; done: () => void }> = [];
      spyOn(storage, 'setItem').and.callFake(<T>(_key: string, value: T) =>
        new Promise<void>(resolve => writes.push({ value, done: resolve })));

      respond({ backendVersion: '0.2.0', android: LOCK });
      respond({ backendVersion: '0.2.0', android: android() });
      respond({ backendVersion: '0.2.0', android: null });
      respond({ backendVersion: '0.2.0', android: android({ latestVersionCode: 12 }) });
      expect(writes.map(w => w.value)).toEqual([LOCK]);

      writes[0].done();
      flushMicrotasks();
      expect(writes.map(w => w.value)).toEqual([LOCK, android({ latestVersionCode: 12 })]);
    }));
  });

  describe('Auslöser', () => {
    it('Resume prüft ohne bisherige Prüfung sofort, danach erst nach 1 h', fakeAsync(() => {
      setup();
      service.checkOnResume();
      flushMicrotasks();
      http.expectOne(configUrl).flush({ backendVersion: '0.2.0', android: null });
      flushMicrotasks();

      tick(INIT_NUMBERS.APP_UPDATE_CHECK_INTERVAL_MS - 1);
      service.checkOnResume();
      flushMicrotasks();
      http.expectNone(configUrl);

      tick(1);
      service.checkOnResume();
      flushMicrotasks();
      http.expectOne(configUrl).flush({ backendVersion: '0.2.0', android: null });
      flushMicrotasks();
      expect(service.checkPending()).toBeFalse();
    }));

    it('nach einer gescheiterten Prüfung prüfen Resume und Reconnect sofort', fakeAsync(() => {
      setup();
      service.checkIfPending();
      flushMicrotasks();
      http.expectNone(configUrl);

      respond({ backendVersion: '0.2.0', android: null });
      const failed = startCheck();
      failed.req.error(new ProgressEvent('error'));
      flushMicrotasks();

      service.checkIfPending();
      flushMicrotasks();
      http.expectOne(configUrl).error(new ProgressEvent('error'));
      flushMicrotasks();

      service.checkOnResume();
      flushMicrotasks();
      http.expectOne(configUrl).flush({ backendVersion: '0.2.0', android: null });
      flushMicrotasks();
      expect(service.checkPending()).toBeFalse();
    }));
  });

  describe('Zurückstellen (Codex-Review 5 F-001)', () => {
    it('manuelle Anforderung: Dialog trotz Zurückstellung und schon gezeigtem Dialog, bis er gezeigt ist', fakeAsync(() => {
      setup(NATIVE_10, { [APP_UPDATE_STORAGE.DEFERRED_CODE]: 11 });
      service.restore();
      flushMicrotasks();
      respond({ backendVersion: '0.2.0', android: android() });
      service.markPrompted(11);
      expect(service.autoPrompt()).toBeNull();

      service.promptManually();
      expect(service.autoPrompt()).toEqual(android());

      service.markPrompted(11);
      expect(service.autoPrompt()).toBeNull();
      expect(service.deferredCode()).withContext('Zurückstellung bleibt').toBe(11);
    }));

    it('manuelle Anforderung ohne optionales Update oder für eine ersetzte Zielversion: kein Dialog', fakeAsync(() => {
      setup();
      service.restore();
      flushMicrotasks();
      respond({ backendVersion: '0.2.0', android: null });
      service.promptManually();
      expect(service.autoPrompt()).toBeNull();

      respond({ backendVersion: '0.2.0', android: android() });
      service.defer(11);
      service.promptManually();
      respond({ backendVersion: '0.2.0', android: android({ latestVersionCode: 12, minSupportedVersionCode: 12 }) });
      expect(service.state().kind).toBe('required');
      expect(service.autoPrompt()).toBeNull();
    }));

    it('optional ohne Zurückstellung: automatischer Dialog einmal pro Zielversion', fakeAsync(() => {
      setup();
      service.restore();
      flushMicrotasks();
      respond({ backendVersion: '0.2.0', android: android() });
      expect(service.autoPrompt()).toEqual(android());

      service.markPrompted(11);
      expect(service.autoPrompt()).toBeNull();

      respond({ backendVersion: '0.2.0', android: android({ latestVersionCode: 12 }) });
      expect(service.autoPrompt()?.latestVersionCode).toBe(12);
    }));

    it('vor dem Lesen der Zurückstellung kein automatischer Dialog; zurückgestellte Version bleibt still', fakeAsync(() => {
      setup(NATIVE_10, { [APP_UPDATE_STORAGE.DEFERRED_CODE]: 11 });
      const deferredRead = deferred<unknown>();
      const original = storage.getItem.bind(storage);
      spyOn(storage, 'getItem').and.callFake(<T>(key: string) =>
        (key === APP_UPDATE_STORAGE.DEFERRED_CODE ? deferredRead.promise : original<T>(key)) as Promise<T | null>);
      service.restore();
      flushMicrotasks();

      respond({ backendVersion: '0.2.0', android: android() });
      expect(service.deferredLoaded()).toBeFalse();
      expect(service.autoPrompt()).toBeNull();

      deferredRead.resolve(11);
      flushMicrotasks();
      expect(service.autoPrompt()).toBeNull();
    }));

    it('höhere Zielversion: Dialog erst nach dem Lesen der Zurückstellung', fakeAsync(() => {
      setup();
      const deferredRead = deferred<unknown>();
      const original = storage.getItem.bind(storage);
      spyOn(storage, 'getItem').and.callFake(<T>(key: string) =>
        (key === APP_UPDATE_STORAGE.DEFERRED_CODE ? deferredRead.promise : original<T>(key)) as Promise<T | null>);
      service.restore();
      flushMicrotasks();

      respond({ backendVersion: '0.2.0', android: android({ latestVersionCode: 12 }) });
      expect(service.autoPrompt()).toBeNull();

      deferredRead.resolve(11);
      flushMicrotasks();
      expect(service.autoPrompt()?.latestVersionCode).toBe(12);
    }));

    it('Lesefehler der Zurückstellung: wie nicht zurückgestellt', fakeAsync(() => {
      setup();
      const original = storage.getItem.bind(storage);
      spyOn(storage, 'getItem').and.callFake(<T>(key: string) =>
        (key === APP_UPDATE_STORAGE.DEFERRED_CODE ? Promise.reject(new Error('kaputt')) : original<T>(key)) as Promise<T | null>);
      service.restore();
      flushMicrotasks();
      respond({ backendVersion: '0.2.0', android: android() });
      expect(service.autoPrompt()).toEqual(android());
    }));

    it('defer speichert den Code; ein älterer überschreibt keinen neueren', fakeAsync(() => {
      setup();
      service.restore();
      flushMicrotasks();
      respond({ backendVersion: '0.2.0', android: android() });

      service.defer(11);
      expect(service.autoPrompt()).toBeNull();
      service.defer(10);
      expect(service.deferredCode()).toBe(11);
      let saved: unknown;
      storage.getItem(APP_UPDATE_STORAGE.DEFERRED_CODE).then(v => saved = v);
      flushMicrotasks();
      expect(saved).toBe(11);
    }));

    it('ein während des Lesens gesetztes neueres defer bleibt', fakeAsync(() => {
      setup(NATIVE_10, { [APP_UPDATE_STORAGE.DEFERRED_CODE]: 11 });
      const deferredRead = deferred<unknown>();
      const original = storage.getItem.bind(storage);
      spyOn(storage, 'getItem').and.callFake(<T>(key: string) =>
        (key === APP_UPDATE_STORAGE.DEFERRED_CODE ? deferredRead.promise : original<T>(key)) as Promise<T | null>);
      service.restore();
      flushMicrotasks();

      service.defer(12);
      deferredRead.resolve(11);
      flushMicrotasks();
      expect(service.deferredCode()).toBe(12);
    }));
  });
});
