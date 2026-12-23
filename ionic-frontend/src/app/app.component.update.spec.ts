import { HttpTestingController } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { ComponentFixture, fakeAsync, flushMicrotasks, TestBed } from '@angular/core/testing';
import { AlertController, IonicModule, Platform } from '@ionic/angular';
import { Provider } from '@angular/core';
import { App } from '@capacitor/app';
import { BehaviorSubject, Subject } from 'rxjs';
import { environment } from 'src/environments/environment';
import { aGroup, aLoggedInUser } from 'src/testing/test-data';
import { authServiceStub, provideServiceTesting, storageServiceFake } from 'src/testing/test-providers';
import { AppComponent } from './app.component';
import { AuthService } from './auth/auth.service';
import { User } from './auth/user';
import { APP_UPDATE_STORAGE, INIT_VALUES } from './constants/default-values';
import { ShoppinglistService } from './domains/shoppinglist/service/shoppinglist.service';
import { AndroidAppConfigDto } from './model/app-config-dto';
import { APP_INFO } from './service/app-info';
import { AlertService } from './service/alert.service';
import { OPEN_EXTERNAL_URL } from './service/external-url';
import { alertServiceSpy } from 'src/testing/test-providers';
import { AppUpdateService } from './service/app-update.service';
import { CategoryService } from './service/category.service';
import { GroupService } from './service/group.service';
import { HealthCheckService } from './service/healthcheck.service';
import { StorageService } from './service/storage.service';
import { ThemeService } from './service/theme.service';
import { WebSocketService } from './service/websocket.service';

/**
 * Start-, Login-, Resume- und Reconnect-Ablauf der Update-Sperre (DIV-153, Codex-Review 1 F-002/F-003, Review 2 F-001).
 * Anders als `app.component.spec.ts` läuft `initializeApp()` echt; das Template ist leer, WebSocket, Einkaufslisten,
 * Gruppen, Health und Theme sind Fakes, `AppUpdateService` ist echt (HTTP gemockt, In-Memory-Speicher, App-Info Code 10).
 * Die Capacitor-Listener werden nicht ausgelöst: Resume ruft die Handler-Methode direkt auf.
 */
describe('AppComponent – Update-Sperre und Sync (DIV-153)', () => {
  const configUrl = `${environment.apiBaseUrl}/api/app/config`;
  const LOCK: AndroidAppConfigDto = {
    latestVersion: '0.2.0', latestVersionCode: 11, minSupportedVersionCode: 11, downloadUrl: 'https://example.org/download',
  };

  let http: HttpTestingController;
  let storage: StorageService;
  let user$: BehaviorSubject<User | null>;
  let socket: {
    connect: jasmine.Spy; disconnect: jasmine.Spy; reconnectNow: jasmine.Spy; subscribe: jasmine.Spy;
    isConnected: jasmine.Spy; reconnected$: Subject<void>;
  };
  let shopping: jasmine.SpyObj<ShoppinglistService>;
  let groups: jasmine.SpyObj<GroupService>;
  let component: AppComponent;
  let fixture: ComponentFixture<AppComponent>;
  let appUpdate: AppUpdateService;

  function configure(stored: Partial<Record<APP_UPDATE_STORAGE, unknown>> = {}, extra: Provider[] = []) {
    storage = storageServiceFake();
    Object.entries(stored).forEach(([key, value]) => void storage.setItem(key, value));
    user$ = new BehaviorSubject<User | null>(null);
    const auth = authServiceStub(null);
    (Object.getOwnPropertyDescriptor(auth, 'user')!.get as jasmine.Spy).and.returnValue(user$);
    socket = {
      connect: jasmine.createSpy('connect').and.resolveTo(),
      disconnect: jasmine.createSpy('disconnect').and.resolveTo(),
      reconnectNow: jasmine.createSpy('reconnectNow'),
      subscribe: jasmine.createSpy('subscribe'),
      isConnected: jasmine.createSpy('isConnected').and.returnValue(false),
      reconnected$: new Subject<void>(),
    };
    shopping = jasmine.createSpyObj<ShoppinglistService>('ShoppinglistService',
      ['retryPendingCompletions', 'getShoppingListsWithItems']);
    groups = jasmine.createSpyObj<GroupService>('GroupService',
      ['getGroupsForSideNav', 'getGroupsForOverview', 'resyncGroupMembers', 'sessionGuard']);
    groups.sessionGuard.and.returnValue(() => true);
    Object.assign(groups, {
      groupsSideNav: signal([]), groupOverviewList: signal([]), groupMembers: signal(null),
      activeGroup: signal(aGroup({ id: 1 })),
    });

    fixture = undefined as unknown as ComponentFixture<AppComponent>;
    TestBed.configureTestingModule({
      imports: [IonicModule.forRoot()],
      declarations: [AppComponent],
      providers: [
        ...provideServiceTesting(),
        { provide: StorageService, useValue: storage },
        { provide: APP_INFO, useValue: Promise.resolve({ kind: 'native', version: '0.1.2', build: '10' }) },
        { provide: AuthService, useValue: auth },
        { provide: WebSocketService, useValue: socket },
        { provide: ShoppinglistService, useValue: shopping },
        { provide: GroupService, useValue: groups },
        { provide: HealthCheckService, useValue: { backendStatus: signal(INIT_VALUES.HEALTH_UP), getHealthStatus: jasmine.createSpy() } },
        { provide: ThemeService, useValue: jasmine.createSpyObj<ThemeService>('ThemeService', ['init']) },
        { provide: CategoryService, useValue: {} },
        ...extra,
      ],
    });
    TestBed.overrideTemplate(AppComponent, '');
    http = TestBed.inject(HttpTestingController);
    appUpdate = TestBed.inject(AppUpdateService);
  }

  /** Komponente erzeugen (startet initializeApp) und Restore/Effects abarbeiten. */
  function start() {
    fixture = TestBed.createComponent(AppComponent);
    component = fixture.componentInstance;
    settle();
  }

  /** Promises abarbeiten und Change Detection laufen lassen (die Komponenten-Effects laufen nur dort). */
  function settle() {
    for (let i = 0; i < 3; i++) {
      flushMicrotasks();
      fixture?.detectChanges();
    }
  }

  function answerConfig(android: AndroidAppConfigDto | null) {
    http.expectOne(configUrl).flush({ backendVersion: '0.2.0', android });
    settle();
  }

  function failConfig() {
    http.expectOne(configUrl).error(new ProgressEvent('error'));
    settle();
  }

  function login(user: User = aLoggedInUser()) {
    user$.next(user);
    settle();
  }

  function resume() {
    (component as unknown as { onResume(): void }).onResume();
    settle();
  }

  // Web-Implementierung des App-Plugins einmal außerhalb von fakeAsync laden (lazy Chunk, sonst Timeout im fakeAsync)
  beforeAll(async () => (await App.addListener('resume', () => undefined)).remove());

  beforeEach(() => spyOn(console, 'warn'));

  afterEach(() => {
    // fakeAsync lässt am Ende offene Timer ablaufen (10-s-Timeout): solche Requests sind dann abgebrochen
    http.match(configUrl).filter(req => !req.cancelled).forEach(req => req.flush({ backendVersion: '0.2.0', android: null }));
    http.verify();
  });

  it('Start ohne gespeicherte Sperre: Login verbindet wie bisher', fakeAsync(() => {
    configure();
    start();
    login();

    expect(socket.connect).toHaveBeenCalledTimes(1);
    answerConfig(null);
    expect(socket.connect).toHaveBeenCalledTimes(1);
  }));

  it('gespeicherte Sperre beim Start: kein connect, auch nicht nach Login', fakeAsync(() => {
    configure({ [APP_UPDATE_STORAGE.CONFIG]: LOCK });
    start();
    login();

    expect(appUpdate.state().kind).toBe('required');
    expect(socket.connect).not.toHaveBeenCalled();
  }));

  it('Sperre im laufenden Betrieb: trennt; Nutzerwechsel trennt, verbindet aber nicht neu', fakeAsync(() => {
    configure();
    start();
    login();
    answerConfig(LOCK);

    expect(socket.disconnect).toHaveBeenCalledTimes(1);

    login({ ...aLoggedInUser(), id: 999 });
    expect(socket.disconnect).toHaveBeenCalledTimes(2);
    expect(socket.connect).toHaveBeenCalledTimes(1);
  }));

  it('Resume während der Sperre: Update-Prüfung, aber kein Reconnect, kein Nachsenden, kein Resync', fakeAsync(() => {
    configure({ [APP_UPDATE_STORAGE.CONFIG]: LOCK });
    start();
    login();
    failConfig(); // Startprüfung scheitert → Resume prüft sofort
    shopping.retryPendingCompletions.calls.reset();

    resume();

    http.expectOne(configUrl).flush({ backendVersion: '0.2.0', android: LOCK });
    settle();
    expect(socket.reconnectNow).not.toHaveBeenCalled();
    expect(shopping.retryPendingCompletions).not.toHaveBeenCalled();
    expect(groups.getGroupsForSideNav).toHaveBeenCalledTimes(1); // nur der Login-Load, kein Resync
  }));

  it('Resume ohne Login prüft auch', fakeAsync(() => {
    configure();
    start();
    failConfig();

    resume();

    http.expectOne(configUrl).flush({ backendVersion: '0.2.0', android: null });
    settle();
    expect(appUpdate.checkPending()).toBeFalse();
  }));

  it('Reconnect prüft nur, wenn die letzte Prüfung fehlschlug', fakeAsync(() => {
    configure();
    start();
    login();
    answerConfig(null);

    socket.reconnected$.next();
    settle();
    http.expectNone(configUrl);

    void appUpdate.check();
    settle();
    failConfig();

    socket.reconnected$.next();
    settle();
    http.expectOne(configUrl).flush({ backendVersion: '0.2.0', android: null });
    settle();
  }));

  /** Hebt die Sperre per Prüfung auf; danach meldet der (Fake-)Socket den ersten Connect als `reconnected$`. */
  function liftLockAndConnect() {
    socket.connect.calls.reset();
    groups.getGroupsForSideNav.calls.reset();
    shopping.retryPendingCompletions.calls.reset();
    void appUpdate.check();
    settle();
    answerConfig(null);
  }

  function socketConnects() {
    socket.isConnected.and.returnValue(true);
    socket.reconnected$.next();
    settle();
  }

  it('Aufhebung der Sperre: genau ein connect mit Resync nach dem Connect, Nachsenden sofort', fakeAsync(() => {
    configure();
    start();
    login();
    answerConfig(LOCK);

    liftLockAndConnect();

    expect(socket.connect).toHaveBeenCalledOnceWith(jasmine.any(Function), { reportFirstConnect: true });
    expect(shopping.retryPendingCompletions).toHaveBeenCalled();
    expect(groups.getGroupsForSideNav).withContext('Resync erst nach dem Connect (F-003)').not.toHaveBeenCalled();

    socketConnects();
    expect(groups.getGroupsForSideNav).toHaveBeenCalledOnceWith(jasmine.objectContaining({ silent: true }));
  }));

  it('Login während einer gespeicherten Sperre: Aufhebung holt den Resync nach (Codex-Review F-001)', fakeAsync(() => {
    configure({ [APP_UPDATE_STORAGE.CONFIG]: LOCK });
    start();
    login();
    expect(socket.connect).not.toHaveBeenCalled();

    liftLockAndConnect();
    expect(socket.connect).toHaveBeenCalledOnceWith(jasmine.any(Function), { reportFirstConnect: true });

    socketConnects();
    expect(groups.getGroupsForSideNav).toHaveBeenCalledOnceWith(jasmine.objectContaining({ silent: true }));
  }));

  it('Nutzerwechsel während der Sperre: Aufhebung verbindet einmal für den neuen Nutzer und resynct (F-001)', fakeAsync(() => {
    configure();
    start();
    login();
    answerConfig(LOCK);
    login({ ...aLoggedInUser(), id: 999 });

    liftLockAndConnect();
    expect(socket.connect).toHaveBeenCalledOnceWith(jasmine.any(Function), { reportFirstConnect: true });

    socketConnects();
    expect(groups.getGroupsForSideNav).toHaveBeenCalledOnceWith(jasmine.objectContaining({ silent: true }));
  }));

  it('Login noch vor dem Restore, Restore ohne Sperre: normaler connect ohne zusätzlichen Resync', fakeAsync(() => {
    configure();
    let release!: (value: unknown) => void;
    const original = storage.getItem.bind(storage);
    const pending = new Promise<unknown>(resolve => release = resolve);
    spyOn(storage, 'getItem').and.callFake(<T>(key: string) =>
      (key === APP_UPDATE_STORAGE.CONFIG ? pending : original<T>(key)) as Promise<T | null>);
    start();
    login();
    groups.getGroupsForSideNav.calls.reset();

    release(null);
    settle();

    expect(socket.connect).toHaveBeenCalledOnceWith(jasmine.any(Function), { reportFirstConnect: false });
    expect(groups.getGroupsForSideNav).not.toHaveBeenCalled();
  }));

  describe('verzögerter Restore (Codex-Review 2 F-001)', () => {
    let release: (value: unknown) => void;

    function delayConfigRead() {
      const original = storage.getItem.bind(storage);
      const pending = new Promise<unknown>(resolve => release = resolve);
      spyOn(storage, 'getItem').and.callFake(<T>(key: string) =>
        (key === APP_UPDATE_STORAGE.CONFIG ? pending : original<T>(key)) as Promise<T | null>);
    }

    it('mit gespeicherter Sperre: bis zur Auflösung kein connect, danach Pflichtzustand und weiter kein connect', fakeAsync(() => {
      configure();
      delayConfigRead();
      start();
      login();
      expect(socket.connect).not.toHaveBeenCalled();

      release(LOCK);
      settle();
      expect(appUpdate.state().kind).toBe('required');
      expect(socket.connect).not.toHaveBeenCalled();
    }));

    it('ohne Sperre: connect erst nach der Auflösung', fakeAsync(() => {
      configure();
      delayConfigRead();
      start();
      login();
      expect(socket.connect).not.toHaveBeenCalled();

      release(null);
      settle();
      expect(socket.connect).toHaveBeenCalledTimes(1);
    }));

    it('hängender Restore und nicht erreichbare Config: kein connect; gelungene Prüfung ohne Sperre: connect', fakeAsync(() => {
      configure();
      delayConfigRead();
      start();
      login();
      failConfig();
      expect(socket.connect).not.toHaveBeenCalled();

      void appUpdate.check();
      settle();
      answerConfig(null);
      expect(socket.connect).toHaveBeenCalledTimes(1);
    }));

    it('Restore wirft: wie ohne Sperre', fakeAsync(() => {
      configure();
      spyOn(storage, 'getItem').and.rejectWith(new Error('Preferences kaputt'));
      start();
      login();
      expect(socket.connect).toHaveBeenCalledTimes(1);
    }));
  });
  describe('Pflichtscreen, optionaler Dialog und Back-Taste (Phase 3)', () => {
    const OPTIONAL_11: AndroidAppConfigDto = { ...LOCK, minSupportedVersionCode: 1 };
    const OPTIONAL_12: AndroidAppConfigDto = { ...OPTIONAL_11, latestVersion: '0.3.0', latestVersionCode: 12 };

    interface FakeAlert {
      opts: { buttons: { text: string; handler: () => unknown }[] };
      present: jasmine.Spy; dismiss: jasmine.Spy; onDidDismiss: jasmine.Spy;
    }
    let alerts: FakeAlert[];
    let open: jasmine.Spy;
    let toasts: jasmine.SpyObj<AlertService>;

    function configureUi(stored: Partial<Record<APP_UPDATE_STORAGE, unknown>> = {}) {
      alerts = [];
      const alertCtrl = {
        create: jasmine.createSpy('create').and.callFake(async (opts: FakeAlert['opts']) => {
          let dismissed!: () => void;
          const didDismiss = new Promise<void>(resolve => dismissed = resolve);
          const alert: FakeAlert = {
            opts,
            present: jasmine.createSpy('present').and.resolveTo(),
            dismiss: jasmine.createSpy('dismiss').and.callFake(async () => { dismissed(); return true; }),
            onDidDismiss: jasmine.createSpy('onDidDismiss').and.returnValue(didDismiss),
          };
          alerts.push(alert);
          return alert;
        }),
      };
      open = jasmine.createSpy('openExternalUrl').and.resolveTo(true);
      toasts = alertServiceSpy();
      configure(stored, [
        { provide: AlertController, useValue: alertCtrl },
        { provide: OPEN_EXTERNAL_URL, useValue: open },
        { provide: AlertService, useValue: toasts },
      ]);
    }

    const button = (alert: FakeAlert, text: string) => alert.opts.buttons.find(b => b.text === text)!;
    const later = (alert: FakeAlert) => button(alert, 'app_update.action.later');
    const update = (alert: FakeAlert) => button(alert, 'app_update.action.update');

    it('optional: Dialog erscheint; „Später" stellt die Version zurück', fakeAsync(() => {
      configureUi();
      start();
      answerConfig(OPTIONAL_11);

      expect(alerts.length).toBe(1);
      expect(alerts[0].present).toHaveBeenCalled();
      later(alerts[0]).handler();
      settle();

      expect(appUpdate.autoPrompt()).toBeNull();
      let stored: unknown;
      void storage.getItem(APP_UPDATE_STORAGE.DEFERRED_CODE).then(value => stored = value);
      settle();
      expect(stored).toBe(11);
    }));

    it('optional: „Jetzt aktualisieren" öffnet die URL; scheitert das, Toast und kein Zurückstellen', fakeAsync(() => {
      configureUi();
      start();
      answerConfig(OPTIONAL_11);
      open.and.resolveTo(false);
      const defer = spyOn(appUpdate, 'defer').and.callThrough();

      update(alerts[0]).handler();
      settle();

      expect(open).toHaveBeenCalledOnceWith(LOCK.downloadUrl);
      expect(toasts.showToast).toHaveBeenCalledWith('app_update.open_failed');
      expect(defer).not.toHaveBeenCalled();
    }));

    it('offener Dialog: gleiche Konfiguration erneut → bleibt offen, kein zweiter', fakeAsync(() => {
      configureUi();
      start();
      answerConfig(OPTIONAL_11);

      void appUpdate.check();
      settle();
      answerConfig({ ...OPTIONAL_11 });

      expect(alerts.length).toBe(1);
      expect(alerts[0].dismiss).not.toHaveBeenCalled();
    }));

    it('offener Dialog 11 → kein Update: schließt, kein neuer', fakeAsync(() => {
      configureUi();
      start();
      answerConfig(OPTIONAL_11);

      void appUpdate.check();
      settle();
      answerConfig(null);

      expect(alerts[0].dismiss).toHaveBeenCalled();
      expect(alerts.length).toBe(1);
    }));

    it('offener Dialog 11 → Pflicht: schließt, Pflichtzustand', fakeAsync(() => {
      configureUi();
      start();
      answerConfig(OPTIONAL_11);

      void appUpdate.check();
      settle();
      answerConfig(LOCK);

      expect(alerts[0].dismiss).toHaveBeenCalled();
      expect(alerts.length).toBe(1);
      expect(component.updateState().kind).toBe('required');
    }));

    it('offener Dialog 11 → 12: alter schließt, neuer für 12; verspätete Buttons des alten wirken nur auf 11', fakeAsync(() => {
      configureUi();
      start();
      answerConfig(OPTIONAL_11);
      void appUpdate.check();
      settle();
      answerConfig(OPTIONAL_12);

      expect(alerts[0].dismiss).toHaveBeenCalled();
      expect(alerts.length).toBe(2);
      const defer = spyOn(appUpdate, 'defer').and.callThrough();

      update(alerts[0]).handler();
      later(alerts[0]).handler();
      settle();

      expect(open).not.toHaveBeenCalled();
      expect(defer).toHaveBeenCalledOnceWith(11);
    }));

    it('manuelle Prüfung (Phase 4): Dialog erscheint trotz „Später"', fakeAsync(() => {
      configureUi();
      start();
      answerConfig(OPTIONAL_11);
      later(alerts[0]).handler();
      void alerts[0].dismiss();
      settle();

      appUpdate.promptManually();
      settle();

      expect(alerts.length).toBe(2);
      expect(alerts[1].present).toHaveBeenCalled();
    }));

    it('manuelle Prüfung bei offenem Dialog: kein zweiter, und nach dem Schließen keiner von selbst', fakeAsync(() => {
      configureUi();
      start();
      answerConfig(OPTIONAL_11);

      appUpdate.promptManually();
      settle();
      expect(alerts.length).toBe(1);
      expect(appUpdate.autoPrompt()).toBeNull();

      void alerts[0].dismiss();
      settle();
      void appUpdate.check();
      settle();
      answerConfig({ ...OPTIONAL_11 });
      expect(alerts.length).toBe(1);
    }));

    it('Pflichtscreen: „Jetzt aktualisieren" öffnet die URL; scheitert das, Hinweis und Screen bleibt', fakeAsync(() => {
      configureUi({ [APP_UPDATE_STORAGE.CONFIG]: LOCK });
      start();
      open.and.resolveTo(false);

      void component.onRequiredUpdate();
      settle();

      expect(open).toHaveBeenCalledOnceWith(LOCK.downloadUrl);
      expect(component.requiredHint()).toBe('open_failed');
      expect(component.updateState().kind).toBe('required');
      expect(alerts.length).toBe(0);
      answerConfig(LOCK);
    }));

    it('Pflichtscreen: „Erneut prüfen" ohne Sperre blendet aus; Fehler zeigt den Hinweis', fakeAsync(() => {
      configureUi({ [APP_UPDATE_STORAGE.CONFIG]: LOCK });
      start();
      failConfig();

      void component.onRequiredRecheck();
      settle();
      expect(component.rechecking()).toBeTrue();
      failConfig();
      expect(component.requiredHint()).toBe('recheck_failed');
      expect(component.rechecking()).toBeFalse();

      void component.onRequiredRecheck();
      settle();
      answerConfig(null);
      expect(component.updateState().kind).toBe('none');
      expect(component.requiredHint()).toBeNull();
    }));

    it('Back-Taste: bei Sperre beendet sie die App, sonst gibt sie weiter', fakeAsync(() => {
      configureUi({ [APP_UPDATE_STORAGE.CONFIG]: LOCK });
      const subscribe = spyOn(TestBed.inject(Platform).backButton, 'subscribeWithPriority').and.callThrough();
      start();
      const exit = spyOn(component as unknown as { exitApp(): void }, 'exitApp');
      const handler = subscribe.calls.all().find(c => c.args[0] === 1000)!.args[1] as (next: () => void) => void;
      const next = jasmine.createSpy('processNext');

      handler(next);
      expect(exit).toHaveBeenCalledTimes(1);
      expect(next).not.toHaveBeenCalled();

      answerConfig(null);
      handler(next);
      expect(exit).toHaveBeenCalledTimes(1);
      expect(next).toHaveBeenCalledTimes(1);
    }));
  });
});
