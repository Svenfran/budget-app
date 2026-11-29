import { HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { HttpTestingController, TestRequest } from '@angular/common/http/testing';
import { fakeAsync, flushMicrotasks, TestBed } from '@angular/core/testing';
import { ReactiveFormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { IonicModule, LoadingController, ModalController, ToastController } from '@ionic/angular';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { of, throwError, TimeoutError } from 'rxjs';
import { alertServiceSpy, authServiceStub, provideServiceTesting, storageServiceFake } from 'src/testing/test-providers';
import { AlertService } from '../service/alert.service';
import { LanguageService } from '../service/language.service';
import { StorageService } from '../service/storage.service';
import { AuthPage } from './auth.page';
import { AuthResponseData, AuthService, SessionEndedError } from './auth.service';
import { GroupService, RegistrationTarget } from '../service/group.service';
import { OnboardingService } from '../onboarding/service/onboarding.service';
import { PasswordResetModalComponent } from './password-reset-modal/password-reset-modal.component';
import { environment } from 'src/environments/environment';

// Fehlerzweig von authenticate(): welcher Alert erscheint (Texte per i18n-Key, TranslateService ohne Loader)
describe('AuthPage – Fehler bei Login', () => {
  let page: AuthPage;
  let auth: jasmine.SpyObj<AuthService>;
  let alerts: jasmine.SpyObj<AlertService>;
  const loading = jasmine.createSpyObj<HTMLIonLoadingElement>('Loading', ['present', 'dismiss']);

  beforeEach(() => {
    auth = authServiceStub(null);
    alerts = alertServiceSpy();
    TestBed.configureTestingModule({
      declarations: [AuthPage],
      imports: [IonicModule.forRoot(), ReactiveFormsModule, TranslateModule],
      providers: [
        ...provideServiceTesting(),
        { provide: AuthService, useValue: auth },
        { provide: AlertService, useValue: alerts },
        { provide: StorageService, useValue: storageServiceFake() },
        { provide: LoadingController, useValue: { create: () => Promise.resolve(loading) } },
        { provide: LanguageService, useValue: { currentLang: 'de', setLanguage: () => undefined } },
      ],
    });
    page = TestBed.createComponent(AuthPage).componentInstance;
  });

  function loginFailsWith(error: Partial<HttpErrorResponse>) {
    auth.login.and.returnValue(throwError(() => error));
    page.authenticate('', 'anna@divvy.test', 'geheim123');
    flushMicrotasks();
  }

  it('verworfene Anmeldung (Logout bzw. anderer Login dazwischen): kein Alert, keine Navigation (Review F-001)', fakeAsync(() => {
    const navigate = spyOn(TestBed.inject(Router), 'navigateByUrl').and.resolveTo(true);
    auth.login.and.returnValue(throwError(() => new SessionEndedError()));

    page.authenticate('', 'anna@divvy.test', 'geheim123');
    flushMicrotasks();

    expect(alerts.showErrorAlert).not.toHaveBeenCalled();
    expect(alerts.showAlertSeverUnavailable).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(loading.dismiss).toHaveBeenCalled();
  }));

  it('keine Antwort im Zeitbudget (TimeoutError): wie Status 0 nur der Server-Alert', fakeAsync(() => {
    auth.login.and.returnValue(throwError(() => new TimeoutError()));

    page.authenticate('', 'anna@divvy.test', 'geheim123');
    flushMicrotasks();

    expect(alerts.showAlertSeverUnavailable).toHaveBeenCalledTimes(1);
    expect(alerts.showErrorAlert).not.toHaveBeenCalled();
  }));

  it('Server nicht erreichbar (Status 0): nur der Server-Alert, kein zweiter Fehler-Alert', fakeAsync(() => {
    loginFailsWith({ status: 0, error: null });

    expect(alerts.showAlertSeverUnavailable).toHaveBeenCalledTimes(1);
    expect(alerts.showErrorAlert).not.toHaveBeenCalled();
  }));

  it('fehlende DeviceId (400, DEVICE_ID_REQUIRED): Fehler-Alert mit der Meldung aus authErrorMessageKey', fakeAsync(() => {
    // Fehlercode-Vertrag X3 (DIV-108)
    loginFailsWith({ status: 400, error: { code: 'DEVICE_ID_REQUIRED', message: 'DeviceId is required' } });

    expect(alerts.showErrorAlert).toHaveBeenCalledOnceWith(
      'alerts.authenticate.error_messages.header_login',
      'alerts.authenticate.error_messages.message_device_id_missing');
    expect(alerts.showAlertSeverUnavailable).not.toHaveBeenCalled();
  }));

  it('falsches Passwort (403): Fehler-Alert mit Hinweis auf die vorübergehende Sperre', fakeAsync(() => {
    loginFailsWith({ status: 403, error: '' });

    expect(alerts.showErrorAlert).toHaveBeenCalledOnceWith(
      'alerts.authenticate.error_messages.header_login',
      'alerts.authenticate.error_messages.message_invalid_credentials');
  }));

  // Login-Rate-Limit (DIV-64): Body exakt wie in AuthenticationControllerApiSpec, Retry-After in Sekunden
  it('429 mit Retry-After: Fehler-Alert mit der Restzeit in Minuten', fakeAsync(() => {
    const instant = spyOn(TestBed.inject(TranslateService), 'instant').and.callThrough();

    loginFailsWith({ status: 429, error: 'Too many login attempts', headers: new HttpHeaders({ 'Retry-After': '540' }) });

    expect(instant).toHaveBeenCalledWith('alerts.authenticate.error_messages.message_too_many_attempts_wait', { minutes: 9 });
    expect(alerts.showErrorAlert).toHaveBeenCalledOnceWith(
      'alerts.authenticate.error_messages.header_login',
      'alerts.authenticate.error_messages.message_too_many_attempts_wait');
  }));

  it('429 ohne lesbaren Retry-After: allgemeine 429-Meldung', fakeAsync(() => {
    loginFailsWith({ status: 429, error: 'Too many login attempts', headers: new HttpHeaders() });

    expect(alerts.showErrorAlert).toHaveBeenCalledOnceWith(
      'alerts.authenticate.error_messages.header_login',
      'alerts.authenticate.error_messages.message_too_many_attempts');
  }));
});

// Passwort-Reset Schritt 1 (DIV-121, Review 1 F-004): die Ladeanzeige bleibt bis zur Antwort und schließt auf jedem
// Ausgang; echter UserprofileService gegen HttpTestingController
describe('AuthPage – Passwort-Reset anfordern', () => {
  let page: AuthPage;
  let alerts: jasmine.SpyObj<AlertService>;
  let http: HttpTestingController;
  let loading: jasmine.SpyObj<HTMLIonLoadingElement>;
  let modal: jasmine.SpyObj<HTMLIonModalElement>;
  let modalCreate: jasmine.Spy;
  /** Ergebnis, mit dem das Reset-Modal schließt (undefined = Abbruch). */
  let modalResult: { success: boolean } | undefined;
  const requestUrl = `${environment.apiBaseUrl}/api/auth/password-reset/request`;

  beforeEach(() => {
    alerts = alertServiceSpy();
    loading = jasmine.createSpyObj<HTMLIonLoadingElement>('Loading', ['present', 'dismiss']);
    loading.present.and.resolveTo();
    loading.dismiss.and.resolveTo(true);
    modalResult = undefined;
    modal = jasmine.createSpyObj<HTMLIonModalElement>('Modal', ['present', 'onWillDismiss']);
    modal.present.and.resolveTo();
    modal.onWillDismiss.and.callFake(() => Promise.resolve({ data: modalResult, role: undefined }) as never);
    modalCreate = jasmine.createSpy('create').and.resolveTo(modal);
    TestBed.configureTestingModule({
      declarations: [AuthPage],
      imports: [IonicModule.forRoot(), ReactiveFormsModule, TranslateModule],
      providers: [
        ...provideServiceTesting(),
        { provide: AuthService, useValue: authServiceStub(null) },
        { provide: AlertService, useValue: alerts },
        { provide: StorageService, useValue: storageServiceFake() },
        { provide: LoadingController, useValue: { create: () => Promise.resolve(loading) } },
        { provide: ModalController, useValue: { create: modalCreate } },
        { provide: LanguageService, useValue: { currentLang: 'de', setLanguage: () => undefined } },
      ],
    });
    page = TestBed.createComponent(AuthPage).componentInstance;
    page.ngOnInit(); // Login-Formular
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  function anfordern(): TestRequest {
    page.requestPasswordReset('anna@divvy.test');
    flushMicrotasks();
    const req = http.expectOne(requestUrl);
    expect(loading.present).toHaveBeenCalledTimes(1);
    expect(loading.dismiss).not.toHaveBeenCalled();
    return req;
  }

  it('202: Ladeanzeige bis zur Antwort, danach das Reset-Modal mit der Adresse', fakeAsync(() => {
    anfordern().flush(null, { status: 202, statusText: 'Accepted' });
    flushMicrotasks();

    expect(loading.dismiss).toHaveBeenCalledTimes(1);
    expect(modalCreate).toHaveBeenCalledOnceWith(jasmine.objectContaining({
      component: PasswordResetModalComponent, componentProps: { email: 'anna@divvy.test' }, cssClass: 'password-reset-modal',
    }));
    expect(modal.present).toHaveBeenCalledTimes(1);
  }));

  it('Modal mit Erfolg geschlossen: E-Mail im Login-Formular, Passwortfeld leer, Hinweis zur Anmeldung', fakeAsync(() => {
    modalResult = { success: true };
    page.form.patchValue({ userEmail: 'alt@divvy.test', password: 'altes-pw' });
    page.onSwitchAuthMode(); // Registrierung: nach dem Reset zurück zum Login

    anfordern().flush(null, { status: 202, statusText: 'Accepted' });
    flushMicrotasks();

    expect(page.isLogin).toBeTrue();
    expect(page.form.value.userEmail).toBe('anna@divvy.test');
    expect(page.form.value.password).toBe('');
    expect(alerts.showErrorAlert).toHaveBeenCalledOnceWith(
      'alerts.reset_password.success.header', 'alerts.reset_password.success.message');
  }));

  it('Modal abgebrochen: Login-Formular unverändert, kein Hinweis', fakeAsync(() => {
    page.form.patchValue({ userEmail: 'alt@divvy.test', password: 'altes-pw' });

    anfordern().flush(null, { status: 202, statusText: 'Accepted' });
    flushMicrotasks();

    expect(modal.present).toHaveBeenCalledTimes(1);
    expect(page.form.value.userEmail).toBe('alt@divvy.test');
    expect(page.form.value.password).toBe('altes-pw');
    expect(alerts.showErrorAlert).not.toHaveBeenCalled();
  }));

  [
    { name: '400 INVALID_EMAIL', fail: (req: TestRequest) => req.flush({ code: 'INVALID_EMAIL', message: 'Invalid Email' }, { status: 400, statusText: 'Bad Request' }), key: 'error_invalid_email' },
    { name: '429 mit Retry-After', fail: (req: TestRequest) => req.flush('Too many password reset attempts', { status: 429, statusText: 'Too Many Requests', headers: { 'Retry-After': '600' } }), key: 'error_too_many_requests_wait' },
    { name: 'Status 0 (Netzwerk)', fail: (req: TestRequest) => req.error(new ProgressEvent('error')), key: 'error_generic' },
  ].forEach(c => {
    it(`${c.name}: Ladeanzeige schließt, nur der Fehlerhinweis, kein Modal`, fakeAsync(() => {
      c.fail(anfordern());

      expect(loading.dismiss).toHaveBeenCalledTimes(1);
      expect(modalCreate).not.toHaveBeenCalled();
      expect(alerts.showErrorAlert).toHaveBeenCalledOnceWith(
        `alerts.reset_password.${c.key}.header`, `alerts.reset_password.${c.key}.message`);
    }));
  });
});

// DIV-113: Nach der Registrierung direkt ins Onboarding (keine Erfolgsseite), abgesichert gegen Sitzungswechsel und
// eine schon gelieferte Gruppenzugehörigkeit (registrationGuard); Login unverändert zur Übersicht.
describe('AuthPage – erfolgreiche Anmeldung (DIV-113)', () => {
  let page: AuthPage;
  let auth: jasmine.SpyObj<AuthService>;
  let navigate: jasmine.Spy;
  let groupService: { registrationGuard: jasmine.Spy; navigateInOnboarding: jasmine.Spy };
  let onboarding: { markWelcomePending: jasmine.Spy };
  let target: RegistrationTarget;
  const loading = jasmine.createSpyObj<HTMLIonLoadingElement>('Loading', ['present', 'dismiss']);
  const response = { id: 42, name: 'Neu', email: 'neu@divvy.test' } as AuthResponseData;

  beforeEach(() => {
    target = 'welcome';
    auth = authServiceStub(null);
    auth.register.and.returnValue(of(response));
    auth.login.and.returnValue(of(response));
    groupService = {
      registrationGuard: jasmine.createSpy('registrationGuard').and.callFake(() => () => target),
      navigateInOnboarding: jasmine.createSpy('navigateInOnboarding'),
    };
    onboarding = { markWelcomePending: jasmine.createSpy('markWelcomePending').and.resolveTo(true) };
    TestBed.configureTestingModule({
      declarations: [AuthPage],
      imports: [IonicModule.forRoot(), ReactiveFormsModule, TranslateModule],
      providers: [
        ...provideServiceTesting(),
        { provide: AuthService, useValue: auth },
        { provide: AlertService, useValue: alertServiceSpy() },
        { provide: StorageService, useValue: storageServiceFake() },
        { provide: LoadingController, useValue: { create: () => Promise.resolve(loading) } },
        { provide: LanguageService, useValue: { currentLang: 'de', setLanguage: () => undefined } },
        { provide: ToastController, useValue: { create: () => Promise.resolve({ present: () => Promise.resolve() }) } },
        { provide: GroupService, useValue: groupService },
        { provide: OnboardingService, useValue: onboarding },
      ],
    });
    page = TestBed.createComponent(AuthPage).componentInstance;
    navigate = spyOn(TestBed.inject(Router), 'navigateByUrl').and.resolveTo(true);
  });

  function register() {
    page.isLogin = false;
    page.authenticate('Neu', 'neu@divvy.test', 'geheim123');
    flushMicrotasks();
  }

  it('Registrierung: merkt das Willkommen für den neuen Nutzer und öffnet es direkt (nicht die Übersicht)', fakeAsync(() => {
    register();

    expect(onboarding.markWelcomePending).toHaveBeenCalledOnceWith(42);
    expect(groupService.navigateInOnboarding).toHaveBeenCalledOnceWith('/onboarding/welcome');
    expect(navigate).not.toHaveBeenCalled();
  }));

  it('Registrierung: Speichern des Status scheitert → trotzdem zum Willkommen', fakeAsync(() => {
    onboarding.markWelcomePending.and.resolveTo(false);

    register();

    expect(groupService.navigateInOnboarding).toHaveBeenCalledOnceWith('/onboarding/welcome');
  }));

  it('Registrierung: erster Gruppenabruf lieferte schon eine Mitgliedschaft → normaler Einstieg, kein Willkommen', fakeAsync(() => {
    target = 'app';

    register();

    expect(navigate).toHaveBeenCalledOnceWith('/domains/tabs/overview', { replaceUrl: true });
    expect(groupService.navigateInOnboarding).not.toHaveBeenCalled();
  }));

  it('Registrierung: Sitzung gewechselt bzw. Austritt schon navigiert → keine Navigation', fakeAsync(() => {
    target = 'none';

    register();

    expect(navigate).not.toHaveBeenCalled();
    expect(groupService.navigateInOnboarding).not.toHaveBeenCalled();
  }));

  it('Registrierung: das Ziel wird erst nach dem Speichern des Status ausgewertet', fakeAsync(() => {
    let settle!: (stored: boolean) => void;
    onboarding.markWelcomePending.and.returnValue(new Promise<boolean>(resolve => settle = resolve));

    register();
    expect(groupService.navigateInOnboarding).not.toHaveBeenCalled();

    target = 'app';
    settle(true);
    flushMicrotasks();

    expect(navigate).toHaveBeenCalledOnceWith('/domains/tabs/overview', { replaceUrl: true });
    expect(groupService.navigateInOnboarding).not.toHaveBeenCalled();
  }));

  it('Login: unverändert zur Übersicht, kein Willkommensstatus', fakeAsync(() => {
    page.isLogin = true;
    page.authenticate('', 'anna@divvy.test', 'geheim123');
    flushMicrotasks();

    expect(navigate).toHaveBeenCalledOnceWith('/domains/tabs/overview', { replaceUrl: true });
    expect(onboarding.markWelcomePending).not.toHaveBeenCalled();
    expect(groupService.navigateInOnboarding).not.toHaveBeenCalled();
  }));
});
