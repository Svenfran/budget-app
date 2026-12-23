import { signal, WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { IonicModule, MenuController } from '@ionic/angular';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { AuthService } from '../auth/auth.service';
import { GroupService } from '../service/group.service';
import { LanguageService } from '../service/language.service';
import { ThemeService } from '../service/theme.service';
import { aLoggedInUser } from 'src/testing/test-data';
import { alertServiceSpy, AppUpdateServiceFake, appUpdateServiceFake, authServiceStub, provideServiceTesting } from 'src/testing/test-providers';
import { AlertService } from '../service/alert.service';
import { AppUpdateService, UpdateCheckResult } from '../service/app-update.service';
import { ionicReady } from 'src/testing/ionic-ready';
import { APP_INFO, InstalledAppInfo } from '../service/app-info';
import { UserprofilePage } from './userprofile.page';

// DIV-112 Phase 5: Dark Mode, Sprache und Abmelden im Profil – auch ohne Gruppe erreichbar (Seitenmenü dann gesperrt)
describe('UserprofilePage – Einstellungen und Abmelden (DIV-112)', () => {
  let fixture: ComponentFixture<UserprofilePage>;
  let auth: jasmine.SpyObj<AuthService>;
  let theme: { darkMode: WritableSignal<boolean>; setDarkMode: jasmine.Spy };
  let language: { currentLang: WritableSignal<string>; setLanguage: jasmine.Spy };
  let hasNoGroups: WritableSignal<boolean>;
  let navigate: jasmine.Spy;
  let appInfo: Promise<InstalledAppInfo>;

  const el = (): HTMLElement => fixture.nativeElement;
  const ionChange = (selector: string, detail: object) =>
    el().querySelector(selector)!.dispatchEvent(new CustomEvent('ionChange', { detail }));

  function render(noGroups = false) {
    hasNoGroups.set(noGroups);
    fixture = TestBed.createComponent(UserprofilePage);
    fixture.detectChanges();
  }

  beforeEach(() => {
    auth = authServiceStub(aLoggedInUser({ name: 'Anna' }));
    theme = { darkMode: signal(true), setDarkMode: jasmine.createSpy('setDarkMode') };
    language = { currentLang: signal('de'), setLanguage: jasmine.createSpy('setLanguage') };
    hasNoGroups = signal(false);
    appInfo = Promise.resolve({ kind: 'web' });
    TestBed.configureTestingModule({
      declarations: [UserprofilePage],
      imports: [IonicModule.forRoot(), TranslateModule],
      providers: [
        ...provideServiceTesting(),
        { provide: AuthService, useValue: auth },
        { provide: ThemeService, useValue: theme },
        { provide: LanguageService, useValue: language },
        { provide: GroupService, useValue: { hasNoGroups } },
        { provide: MenuController, useValue: jasmine.createSpyObj('MenuController', ['enable']) },
        { provide: APP_INFO, useFactory: () => appInfo },
      ],
    });
    navigate = spyOn(TestBed.inject(Router), 'navigateByUrl').and.resolveTo(true);
  });

  it('zeigt Dark Mode und Sprache mit dem aktuellen Stand', () => {
    render();

    expect((el().querySelector('.setting-dark-mode ion-toggle') as HTMLIonToggleElement).checked).toBeTrue();
    expect((el().querySelector('ion-segment.language-segment') as HTMLIonSegmentElement).value).toBe('de');
    expect(el().querySelectorAll('ion-segment-button').length).toBe(3);
  });

  it('Dark Mode umschalten übergibt die Wahl an den ThemeService', () => {
    render();

    ionChange('.setting-dark-mode ion-toggle', { checked: false });

    expect(theme.setDarkMode).toHaveBeenCalledOnceWith(false);
  });

  it('Sprache wechseln setzt die neue Sprache; die aktuelle erneut zu wählen bewirkt nichts', () => {
    render();

    ionChange('ion-segment.language-segment', { value: 'de' });
    expect(language.setLanguage).not.toHaveBeenCalled();

    ionChange('ion-segment.language-segment', { value: 'es' });
    expect(language.setLanguage).toHaveBeenCalledOnceWith('es');
  });

  it('„Abmelden“ meldet ab und führt zum Login', () => {
    render();

    (el().querySelector('ion-item.logout-item') as HTMLElement).click();

    expect(auth.logout).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledOnceWith('/auth', { replaceUrl: true });
  });

  it('ohne Gruppe: Abmelden steht in der Liste (kein eigener Footer mehr), Zurück fällt auf die Ersteinrichtung', () => {
    render(true);

    expect(el().querySelector('ion-footer')).toBeNull();
    expect(el().querySelector('ion-item.logout-item')).not.toBeNull();
    expect((el().querySelector('ion-back-button') as HTMLIonBackButtonElement).defaultHref).toBe('/onboarding/start');
  });

  it('mit Gruppe: Zurück ohne Verlauf fällt auf die Übersicht', () => {
    render(false);

    expect((el().querySelector('ion-back-button') as HTMLIonBackButtonElement).defaultHref).toBe('/domains/tabs/overview');
  });
});

// DIV-151: installierte App-Version in den Einstellungen (nativ, Browser, Fehler), Texte in de/en/es per i18n
describe('UserprofilePage – App-Version (DIV-151)', () => {
  let fixture: ComponentFixture<UserprofilePage>;
  let appInfo: Promise<InstalledAppInfo>;

  const versionText = (): string =>
    (fixture.nativeElement as HTMLElement).querySelector('ion-item.setting-app-version .setting-text')!.textContent!.trim();

  async function render(info: Promise<InstalledAppInfo>) {
    appInfo = info;
    fixture = TestBed.createComponent(UserprofilePage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  beforeEach(() => {
    TestBed.configureTestingModule({
      declarations: [UserprofilePage],
      imports: [IonicModule.forRoot(), TranslateModule],
      providers: [
        ...provideServiceTesting(),
        { provide: AuthService, useValue: authServiceStub(aLoggedInUser({ name: 'Anna' })) },
        { provide: ThemeService, useValue: { darkMode: signal(true), setDarkMode: () => undefined } },
        { provide: LanguageService, useValue: { currentLang: signal('de'), setLanguage: () => undefined } },
        { provide: GroupService, useValue: { hasNoGroups: signal(false) } },
        { provide: MenuController, useValue: jasmine.createSpyObj('MenuController', ['enable']) },
        { provide: APP_INFO, useFactory: () => appInfo },
      ],
    });
    const translate = TestBed.inject(TranslateService);
    translate.setTranslation('de', {
      user_profile: {
        app_version: 'App-Version {{version}} ({{build}})',
        app_version_web: 'App-Version: Browser',
        app_version_unavailable: 'App-Version nicht verfügbar',
      },
    }, true);
    translate.use('de');
  });

  it('nativ: zeigt versionName und versionCode der installierten App', async () => {
    await render(Promise.resolve({ kind: 'native', version: '0.1.0', build: '10' }));

    expect(versionText()).toBe('App-Version 0.1.0 (10)');
  });

  it('nativ im dev-Flavor: zeigt das -dev-Suffix', async () => {
    await render(Promise.resolve({ kind: 'native', version: '0.1.0-dev', build: '10' }));

    expect(versionText()).toBe('App-Version 0.1.0-dev (10)');
  });

  it('Browser: zeigt den Web-Hinweis ohne Versionsnummer', async () => {
    await render(Promise.resolve({ kind: 'web' }));

    expect(versionText()).toBe('App-Version: Browser');
  });

  it('nativ nicht lesbar: zeigt „nicht verfügbar“ statt des Web-Hinweises', async () => {
    await render(Promise.resolve({ kind: 'unavailable' }));

    expect(versionText()).toBe('App-Version nicht verfügbar');
  });

  it('vor dem Laden bleibt die Zeile leer (kein falscher Hinweis), danach erscheint die Version', async () => {
    let resolve!: (info: InstalledAppInfo) => void;
    await render(new Promise<InstalledAppInfo>(r => resolve = r));

    expect(versionText()).toBe('');

    resolve({ kind: 'native', version: '0.1.0', build: '10' });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(versionText()).toBe('App-Version 0.1.0 (10)');
  });
});

// Layout (DIV-112 Phase 5): Die Sprachzeile mit dem Segment ist nicht höher als die übrigen Einträge (Name, E-Mail …).
// Echtes Template; die Wurzel bekommt ion-page und eine feste Handygröße (siehe ionic-frontend/CLAUDE.md, Layout-Tests).
describe('UserprofilePage – Layout der Einstellungen (DIV-112)', () => {
  let fixture: ComponentFixture<UserprofilePage>;

  beforeEach(async () => {
    TestBed.configureTestingModule({
      declarations: [UserprofilePage],
      imports: [IonicModule.forRoot(), TranslateModule],
      providers: [
        ...provideServiceTesting(),
        { provide: AuthService, useValue: authServiceStub(aLoggedInUser({ name: 'Anna' })) },
        { provide: ThemeService, useValue: { darkMode: signal(true), setDarkMode: () => undefined } },
        { provide: LanguageService, useValue: { currentLang: signal('de'), setLanguage: () => undefined } },
        { provide: GroupService, useValue: { hasNoGroups: signal(false) } },
        { provide: MenuController, useValue: jasmine.createSpyObj('MenuController', ['enable']) },
        { provide: APP_INFO, useValue: Promise.resolve({ kind: 'native', version: '0.1.0', build: '10' }) },
      ],
    });
    fixture = TestBed.createComponent(UserprofilePage);
    const root = fixture.nativeElement as HTMLElement;
    root.classList.add('ion-page');
    root.style.cssText = 'position: fixed; top: 0; left: 0; width: 360px; height: 640px;';
    fixture.detectChanges();
    await ionicReady(root);
    await fixture.whenStable();
    fixture.detectChanges(); // App-Info geladen: Zeile „Nach Updates suchen" (DIV-153, nur nativ)
    await ionicReady(root);
    await new Promise(resolve => requestAnimationFrame(resolve));
  });

  afterEach(() => fixture.destroy());

  it('Sprachzeile so hoch wie die Zeile mit dem Namen; alle drei Sprachen liegen innerhalb der Zeile', () => {
    const root = fixture.nativeElement as HTMLElement;
    const height = (selector: string) => (root.querySelector(selector) as HTMLElement).getBoundingClientRect().height;
    const nameRow = height('ion-item');
    const languageRow = height('ion-item.setting-language');
    const darkModeRow = height('ion-item.setting-dark-mode');
    const item = (root.querySelector('ion-item.setting-language') as HTMLElement).getBoundingClientRect();

    expect(languageRow).withContext(`Sprache ${languageRow}px, Name ${nameRow}px, Dark Mode ${darkModeRow}px`)
      .toBeLessThanOrEqual(nameRow + 1);
    root.querySelectorAll('ion-segment-button').forEach(button => {
      const box = button.getBoundingClientRect();
      expect(box.right).withContext(`Button ${button.getAttribute('value')} rechts`).toBeLessThanOrEqual(item.right + 0.5);
      expect(box.width).withContext(`Button ${button.getAttribute('value')} Breite`).toBeGreaterThanOrEqual(44);
    });
  });

  // echte Texte statt Schlüssel: „Language“ (en) ist das längste Wort und wurde rechts abgeschnitten
  [
    { lang: 'de', text: 'Sprache' },
    { lang: 'en', text: 'Language' },
    { lang: 'es', text: 'Idioma' },
  ].forEach(({ lang, text }) => {
    it(`„${text}“ (${lang}) ist vollständig sichtbar und endet vor dem Segment`, async () => {
      const translate = TestBed.inject(TranslateService);
      translate.setTranslation(lang, { user_profile: { language: text } }, true);
      translate.use(lang);
      fixture.detectChanges();
      await new Promise(resolve => requestAnimationFrame(resolve));

      const root = fixture.nativeElement as HTMLElement;
      const label = root.querySelector('ion-item.setting-language .setting-text') as HTMLElement;
      const segment = (root.querySelector('ion-segment.language-segment') as HTMLElement).getBoundingClientRect();

      expect(label.textContent!.trim()).toBe(text);
      expect(label.scrollWidth).withContext('Text breiter als sein Platz (abgeschnitten)').toBeLessThanOrEqual(label.clientWidth + 1);
      expect(label.getBoundingClientRect().right).withContext('Text ragt unter das Segment').toBeLessThanOrEqual(segment.left + 0.5);
    });
  });

  it('Dark Mode, Sprache, App-Version, Update-Suche und Abmelden haben dieselbe Schriftfarbe und -größe wie Name und E-Mail', () => {
    const root = fixture.nativeElement as HTMLElement;
    const nameText = getComputedStyle(root.querySelector('ion-item ion-label p') as HTMLElement);

    root.querySelectorAll('.setting-text').forEach(element => {
      const style = getComputedStyle(element);
      expect(style.color).withContext(element.textContent!.trim()).toBe(nameText.color);
      expect(style.fontSize).withContext(element.textContent!.trim()).toBe(nameText.fontSize);
    });
    expect(root.querySelectorAll('.setting-text').length).toBe(5);
  });
});

describe('UserprofilePage – Nach Updates suchen (DIV-153)', () => {
  let fixture: ComponentFixture<UserprofilePage>;
  let appUpdate: AppUpdateServiceFake;
  let alerts: jasmine.SpyObj<AlertService>;
  let appInfo: Promise<InstalledAppInfo>;

  const item = () => (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>('ion-item.setting-check-update');

  async function render(info: InstalledAppInfo) {
    appInfo = Promise.resolve(info);
    fixture = TestBed.createComponent(UserprofilePage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const disabled = () => (item() as HTMLIonItemElement).disabled;

  /** Tippt auf „Nach Updates suchen" und wartet das Ergebnis ab. */
  async function tapWith(result: UpdateCheckResult) {
    let answer!: (value: UpdateCheckResult) => void;
    appUpdate.check.and.returnValue(new Promise(resolve => answer = resolve));
    item()!.click();
    fixture.detectChanges();
    expect(disabled()).withContext('gesperrt während der Prüfung').toBeTrue();
    expect(item()!.querySelector('ion-spinner')).not.toBeNull();
    answer(result);
    await fixture.whenStable();
    fixture.detectChanges();
  }

  beforeEach(() => {
    appUpdate = appUpdateServiceFake();
    alerts = alertServiceSpy();
    TestBed.configureTestingModule({
      declarations: [UserprofilePage],
      imports: [IonicModule.forRoot(), TranslateModule],
      providers: [
        ...provideServiceTesting(),
        { provide: AuthService, useValue: authServiceStub(aLoggedInUser({ name: 'Anna' })) },
        { provide: ThemeService, useValue: { darkMode: signal(true), setDarkMode: () => undefined } },
        { provide: LanguageService, useValue: { currentLang: signal('de'), setLanguage: () => undefined } },
        { provide: GroupService, useValue: { hasNoGroups: signal(false) } },
        { provide: MenuController, useValue: jasmine.createSpyObj('MenuController', ['enable']) },
        { provide: APP_INFO, useFactory: () => appInfo },
        { provide: AppUpdateService, useValue: appUpdate },
        { provide: AlertService, useValue: alerts },
      ],
    });
  });

  it('nicht im Browser', async () => {
    await render({ kind: 'web' });
    expect(item()).toBeNull();
  });

  it('nicht ohne lesbare Version', async () => {
    await render({ kind: 'unavailable' });
    expect(item()).toBeNull();
  });

  it('aktuell: Toast „auf dem neuesten Stand"', async () => {
    await render({ kind: 'native', version: '0.1.2', build: '10' });
    await tapWith('none');

    expect(appUpdate.check).toHaveBeenCalledTimes(1);
    expect(alerts.showToast).toHaveBeenCalledOnceWith('app_update.up_to_date');
    expect(disabled()).toBeFalse();
  });

  it('Fehler: Toast „Prüfung fehlgeschlagen"', async () => {
    await render({ kind: 'native', version: '0.1.2', build: '10' });
    await tapWith('error');

    expect(alerts.showToast).toHaveBeenCalledOnceWith('app_update.recheck_failed');
    expect(appUpdate.promptManually).not.toHaveBeenCalled();
  });

  it('optional: fordert den Dialog an (ignoriert die Zurückstellung), kein Toast', async () => {
    await render({ kind: 'native', version: '0.1.2', build: '10' });
    await tapWith('optional');

    expect(appUpdate.promptManually).toHaveBeenCalledTimes(1);
    expect(alerts.showToast).not.toHaveBeenCalled();
  });

  it('Pflicht: weder Toast noch Dialog – der Pflichtscreen erscheint von selbst', async () => {
    await render({ kind: 'native', version: '0.1.2', build: '10' });
    await tapWith('required');

    expect(appUpdate.promptManually).not.toHaveBeenCalled();
    expect(alerts.showToast).not.toHaveBeenCalled();
  });
});
