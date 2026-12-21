import { HttpTestingController } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { ComponentFixture, fakeAsync, flushMicrotasks, TestBed } from '@angular/core/testing';
import { IonicModule } from '@ionic/angular';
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

  function configure(stored: Partial<Record<APP_UPDATE_STORAGE, unknown>> = {}) {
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

  it('Aufhebung der Sperre: genau ein connect, Resync und Nachsenden', fakeAsync(() => {
    configure();
    start();
    login();
    answerConfig(LOCK);
    socket.connect.calls.reset();
    groups.getGroupsForSideNav.calls.reset();
    shopping.retryPendingCompletions.calls.reset();

    void appUpdate.check();
    settle();
    answerConfig(null);

    expect(socket.connect).toHaveBeenCalledTimes(1);
    expect(shopping.retryPendingCompletions).toHaveBeenCalled();
    expect(groups.getGroupsForSideNav).toHaveBeenCalledWith(jasmine.objectContaining({ silent: true }));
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
});
