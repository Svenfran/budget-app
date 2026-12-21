import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { IonicModule } from '@ionic/angular';
import { TranslateModule } from '@ngx-translate/core';
import { ionicReady } from 'src/testing/ionic-ready';
import { aGroup, aLoggedInUser } from 'src/testing/test-data';
import { authServiceStub, provideServiceTesting, storageServiceFake, appUpdateServiceFake } from 'src/testing/test-providers';
import { AppUpdateService } from 'src/app/service/app-update.service';
import { AppComponent } from './app.component';
import { AuthService } from './auth/auth.service';
import { INIT_VALUES } from './constants/default-values';
import { ShoppinglistService } from './domains/shoppinglist/service/shoppinglist.service';
import { CategoryService } from './service/category.service';
import { GroupService } from './service/group.service';
import { HealthCheckService } from './service/healthcheck.service';
import { LanguageService } from './service/language.service';
import { StorageService } from './service/storage.service';
import { ThemeService } from './service/theme.service';
import { WebSocketService } from './service/websocket.service';

/**
 * Seitenmenü, nur die Gruppen-Navigation (DIV-129, E5b): Liste „Meine Gruppen (n)“ standardmäßig eingeklappt, Chevron
 * nach unten (eingeklappt) bzw. oben (aufgeklappt), Aktionen Erstellen, Beitreten, Verwalten unabhängig vom Listenstatus.
 *
 * `initializeApp` ist gestubbt: Back-Button, Auth-Subscription, WebSocket, Resync und Keyboard-Listener starten nicht.
 * Die übrigen Services sind minimale Fakes (nur was Konstruktor und Template lesen), GroupService ist echt (HTTP
 * gemockt). Keine Theme- oder Layout-Prüfung: Dark/Light bleibt die manuelle Prüfung auf dem Gerät.
 */
describe('AppComponent – Seitenmenü Gruppen (DIV-129)', () => {
  let fixture: ComponentFixture<AppComponent>;

  const el = (): HTMLElement => fixture.nativeElement;
  const toggle = () => el().querySelector('ion-item.menu-groups-toggle') as HTMLElement;
  const chevrons = () => Array.from(toggle().querySelectorAll('ion-icon')).map(icon => icon.getAttribute('name'));
  const groupEntries = () => Array.from(el().querySelectorAll('ion-item.sub-item'));
  const actions = () => ['menu-create-group', 'menu-join-group', 'menu-manage-groups']
    .map(cls => el().querySelector(`ion-item.${cls}`) as HTMLElement | null);

  async function render() {
    fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    await ionicReady(el());
  }

  async function tapToggle() {
    toggle().click();
    fixture.detectChanges();
    await ionicReady(el());
  }

  beforeEach(() => {
    spyOn(AppComponent.prototype, 'initializeApp').and.resolveTo();
    TestBed.configureTestingModule({
      imports: [IonicModule.forRoot(), TranslateModule],
      declarations: [AppComponent],
      providers: [
        ...provideServiceTesting(),
        { provide: AppUpdateService, useValue: appUpdateServiceFake() },
        { provide: AuthService, useValue: authServiceStub(aLoggedInUser()) },
        { provide: StorageService, useValue: storageServiceFake() },
        { provide: HealthCheckService, useValue: { backendStatus: signal(INIT_VALUES.HEALTH_UP) } },
        { provide: WebSocketService, useValue: {} },
        { provide: ThemeService, useValue: {} },
        { provide: ShoppinglistService, useValue: {} },
        { provide: CategoryService, useValue: {} },
        { provide: LanguageService, useValue: {} },
      ],
    });
    TestBed.inject(GroupService).groupsSideNav.set([aGroup({ name: 'WG' }), aGroup({ name: 'Urlaub' })]);
  });

  afterEach(() => fixture?.destroy());

  it('Standardzustand: Liste eingeklappt, keine Gruppen-Einträge, Chevron nach unten, „Meine Gruppen (2)“', async () => {
    await render();

    expect(groupEntries().length).toBe(0);
    expect(chevrons()).toEqual(['chevron-down']);
    expect(toggle().querySelector('ion-label')!.textContent!.trim()).toBe('navigation.groups.all (2)');
  });

  it('Tipp auf den Toggle: Gruppen sichtbar mit Chevron nach oben; erneuter Tipp klappt ein, Chevron nach unten', async () => {
    await render();

    await tapToggle();
    expect(groupEntries().map(item => item.textContent!.trim())).toEqual(['WG', 'Urlaub']);
    expect(chevrons()).toEqual(['chevron-up']);

    await tapToggle();
    expect(groupEntries().length).toBe(0);
    expect(chevrons()).toEqual(['chevron-down']);
  });

  for (const zustand of ['eingeklappt', 'aufgeklappt']) {
    it(`Aktionen ${zustand}: Erstellen, Beitreten, Verwalten in dieser Reihenfolge, mit Icons und Texten wie im Auswahl-Sheet`, async () => {
      await render();
      if (zustand === 'aufgeklappt') await tapToggle();

      const [create, join, manage] = actions();
      expect([create, join, manage].every(item => item !== null)).toBeTrue();
      expect(create!.compareDocumentPosition(join!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(join!.compareDocumentPosition(manage!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect([create, join, manage].map(item => item!.querySelector('ion-icon')!.getAttribute('name')))
        .toEqual(['add', 'enter-outline', 'settings-outline']);
      expect([create, join, manage].map(item => item!.querySelector('ion-label')!.textContent!.trim()))
        .toEqual(['navigation.groups.create', 'navigation.groups.join', 'navigation.groups.edit']);
    });
  }

  it('kein Eintrag zum direkten Hinzufügen per E-Mail (Regression AK1/AK8)', async () => {
    await render();
    await tapToggle();

    const menuText = el().querySelector('ion-menu')!.textContent!;
    expect(menuText).not.toContain('add_member');
    expect(menuText.toLowerCase()).not.toContain('email');
    expect(el().querySelector('ion-menu ion-icon[name="person-add-outline"]')).toBeNull();
  });
});
