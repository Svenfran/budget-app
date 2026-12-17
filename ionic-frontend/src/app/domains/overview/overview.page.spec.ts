import { signal, WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpTestingController } from '@angular/common/http/testing';
import { FormsModule } from '@angular/forms';
import { Router, RouterModule } from '@angular/router';
import { IonicModule, ModalController } from '@ionic/angular';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { MonthNamePipe } from 'src/app/pipe/month-name.pipe';
import { ScientificCurrencyPipe } from 'src/app/pipe/scientific.pipe';
import { BehaviorSubject } from 'rxjs';
import { AuthService } from 'src/app/auth/auth.service';
import { User } from 'src/app/auth/user';
import { AlertService } from 'src/app/service/alert.service';
import { GroupService } from 'src/app/service/group.service';
import { StorageService } from 'src/app/service/storage.service';
import { aGroup, aGroupOverview, aLoggedInUser, REFERENCE_NOON } from 'src/testing/test-data';
import { GroupOverview } from 'src/app/groupoverview/model/group-overview';
import { fakeModal } from 'src/testing/fake-modal';
import {
  expectGroupNameEllipsis, expectPageTitleButton, expectPageTitleLayout, renderPageAt, useHeaderTranslations,
} from 'src/testing/page-title';
import { alertServiceSpy, authServiceStub, provideServiceTesting, storageServiceFake } from 'src/testing/test-providers';
import { CartService } from '../cartlist/service/cart.service';
import { OverviewPage } from './overview.page';
import { OverviewService } from './service/overview.service';
import { EmptyStateComponent } from 'src/app/components/empty-state/empty-state.component';
import { environment } from 'src/environments/environment';
import { Init } from 'src/app/constants/default-values';
import { SpendingsOverviewYearlyDto } from './model/spendings-overview-yearly-dto';
import { SpendingsOverviewDto } from './model/spendings-overview-dto';

// DIV-36: Lade-Effect der Übersicht (gleiche Struktur wie Shopping/Cartlist). Template ausgeblendet – geprüft wird nur
// die Effect-Logik, Diagramme und Darstellung sind nicht Gegenstand.
describe('OverviewPage – Neuladen nach Logout/Login', () => {
  let fixture: ComponentFixture<OverviewPage>;
  let groupService: GroupService;
  let session: BehaviorSubject<User | null>;
  let yearly: jasmine.Spy;
  let monthly: jasmine.Spy;

  beforeEach(() => {
    session = new BehaviorSubject<User | null>(null);
    const auth = authServiceStub(null);
    (Object.getOwnPropertyDescriptor(auth, 'user')!.get as jasmine.Spy).and.returnValue(session);
    yearly = jasmine.createSpy('getSpendingsOverviewYearly')
      .and.callFake((_group: unknown, _refresh: boolean, onComplete?: () => void) => onComplete?.());
    monthly = jasmine.createSpy('getSpendingsOverview');
    const overviewService = {
      spendingsOverview: signal(null), spendingsPerMonth: signal([]), spendingsTotalYearMonthly: signal(null),
      year: signal(null), spendingsOverviewYearly: signal(null), spendingsPerYear: signal([]),
      spendingsTotalYearYearly: signal(null), availableYears: signal([]),
      getSpendingsOverviewYearly: yearly, getSpendingsOverview: monthly,
    };
    TestBed.configureTestingModule({
      declarations: [OverviewPage],
      imports: [IonicModule.forRoot()],
      providers: [
        ...provideServiceTesting(),
        { provide: OverviewService, useValue: overviewService },
        { provide: CartService, useValue: { cartUpdated: signal(0) } },
        { provide: StorageService, useValue: storageServiceFake() },
        { provide: AuthService, useValue: auth },
        { provide: AlertService, useValue: alertServiceSpy() },
      ],
    });
    TestBed.overrideTemplate(OverviewPage, '');
    groupService = TestBed.inject(GroupService);
    session.next(aLoggedInUser({ id: 7 }));
    groupService.setActiveGroup(aGroup({ id: 1, name: 'WG' }));
    fixture = TestBed.createComponent(OverviewPage);
    fixture.detectChanges();
    yearly.calls.reset();
    monthly.calls.reset();
  });

  it('Logout und Login mit derselben Gruppe ohne Change Detection dazwischen (abgehängte View): genau ein Ladezyklus', () => {
    session.next(null);
    session.next(aLoggedInUser({ id: 7 }));
    groupService.setActiveGroup(aGroup({ id: 1, name: 'WG' }));
    fixture.detectChanges();

    // DIV-115: beide Anfragen eines Ladezyklus mit Abschluss-Callback und isCurrent (Generation, Gruppe, Sitzung)
    expect(yearly).toHaveBeenCalledOnceWith(jasmine.objectContaining({ id: 1 }), undefined, jasmine.any(Function),
      { isCurrent: jasmine.any(Function) });
    expect(monthly).toHaveBeenCalledOnceWith(jasmine.any(Number), jasmine.objectContaining({ id: 1 }), undefined,
      jasmine.any(Function), { isCurrent: jasmine.any(Function) });
  });
});

// DIV-79 Phase 2: zweizeiliger Header mit echtem Template (der Test oben blendet das Template aus). Der Gruppenname steht
// ungekürzt im DOM (früher getShortGroupName, jetzt nur CSS-Ellipsis); rechts bleibt nur das Jahres-Menü.
describe('OverviewPage – Header (DIV-79)', () => {
  const longName = 'Wohngemeinschaft Musterstraße 12';
  let fixture: ComponentFixture<OverviewPage>;
  let groupService: GroupService;
  const root = () => fixture.nativeElement as HTMLElement;
  const groupButton = () => root().querySelector('ion-title button.page-title') as HTMLButtonElement;

  beforeEach(() => {
    const overviewService = {
      // Gesamtwerte leer statt null: das echte Template liest die Nutzerzeilen
      spendingsOverview: signal(null), spendingsPerMonth: signal([]),
      spendingsTotalYearMonthly: signal({ sumTotalYear: 0, spendingsTotalUser: [] }),
      year: signal(null), spendingsOverviewYearly: signal(null), spendingsPerYear: signal([]),
      spendingsTotalYearYearly: signal({ sumTotalYear: 0, spendingsTotalUser: [] }), availableYears: signal([2025]),
      getSpendingsOverviewYearly: jasmine.createSpy('getSpendingsOverviewYearly')
        .and.callFake((_group: unknown, _refresh: boolean, onComplete?: () => void) => onComplete?.()),
      getSpendingsOverview: jasmine.createSpy('getSpendingsOverview'),
    };
    TestBed.configureTestingModule({
      declarations: [OverviewPage],
      imports: [IonicModule.forRoot(), FormsModule, TranslateModule, RouterModule, ScientificCurrencyPipe, MonthNamePipe],
      providers: [
        ...provideServiceTesting(),
        { provide: OverviewService, useValue: overviewService },
        { provide: CartService, useValue: { cartUpdated: signal(0) } },
        { provide: StorageService, useValue: storageServiceFake() },
        { provide: AuthService, useValue: authServiceStub(aLoggedInUser({ id: 7 })) },
        { provide: AlertService, useValue: alertServiceSpy() },
      ],
    });
    groupService = TestBed.inject(GroupService);
    groupService.setActiveGroup(aGroup({ id: 1, name: longName }));
    fixture = TestBed.createComponent(OverviewPage);
    fixture.detectChanges();
  });

  it('Titel und darunter der volle Gruppenname im Gruppen-Button (AC 1, 2)', () => {
    expect(root().querySelector('ion-title .page-title__text')!.textContent!.trim()).toBe('domains.overview.title');
    expect(groupButton().querySelector('.page-title__group-name')!.textContent!.trim()).toBe(longName);
  });

  // DIV-116: der Gruppen-Button öffnet die Gruppenauswahl (Bottom Sheet) statt zur Gruppenübersicht zu navigieren
  it('Tipp auf die Gruppe öffnet die Gruppenauswahl als Bottom Sheet, keine Navigation (DIV-116, AK1)', async () => {
    const navigate = spyOn(TestBed.inject(Router), 'navigateByUrl').and.resolveTo(true);
    const sheet = fakeModal();
    const create = spyOn(TestBed.inject(ModalController), 'create')
      .and.resolveTo(sheet as unknown as HTMLIonModalElement);

    try {
      expect(groupButton().getAttribute('aria-haspopup')).toBe('dialog');
      groupButton().click();
      await fixture.whenStable();

      expect(create).toHaveBeenCalledOnceWith(
        jasmine.objectContaining({ cssClass: jasmine.arrayContaining(['group-select-sheet']) }));
      expect(sheet.present).toHaveBeenCalledTimes(1);
      expect(navigate).not.toHaveBeenCalled();
    } finally {
      // Öffnungssperre des Sheets für spätere Tests freigeben
      await sheet.dismiss();
    }
  });

  it('rechts nur noch das Jahres-Menü, kein Gruppenname (AC 3)', () => {
    const actions = root().querySelector('ion-buttons[slot="primary"]')!;
    expect(actions.textContent).not.toContain(longName);
    expect(actions.querySelectorAll(':scope > ion-button').length).toBe(1);
    expect(actions.querySelector('#popover-button')).not.toBeNull();
  });

  // DIV-117: dieselben Header-Prüfungen wie Ausgaben und Einkaufslisten (gemeinsame Helfer in src/testing), mit den
  // echten Titeltexten – auch die Layoutmessungen laufen so mit der Titellänge der App
  describe('mit echten Header-Texten (DIV-117)', () => {
    beforeEach(() => {
      useHeaderTranslations(TestBed.inject(TranslateService), 'overview', 'Übersicht');
      fixture.detectChanges();
    });

    it('Button mit Titel, vollem Namen, exaktem aria-label und Chevron wie auf den anderen Tabs (AK1)', () => {
      expectPageTitleButton(root(), {
        title: 'Übersicht', groupName: longName, ariaLabel: `Übersicht, Gruppe wechseln, aktuell: ${longName}`,
      });
    });

    it('Gruppen-Button: 44px Tippfläche, Header in Standardhöhe, Menü und Jahres-Menü treffbar (AK2)', async () => {
      await renderPageAt(fixture, 360, 640);

      expect(root().querySelector('.page-title__text')!.textContent!.trim()).toBe('Übersicht');
      expectPageTitleLayout(root(), { actions: 1 });
    });

    it('kleiner Screen: langer Name gekürzt, Menü und Jahres-Menü bleiben bedienbar (AK4, AK5)', async () => {
      const veryLongName = 'Wohngemeinschaft Musterstraße 12 – gemeinsame Haushaltskasse';
      groupService.setActiveGroup(aGroup({ id: 1, name: veryLongName }));
      await renderPageAt(fixture, 320, 568);

      expectPageTitleLayout(root(), { actions: 1 });
      expectGroupNameEllipsis(root(), veryLongName);
    });
  });
});

// DIV-124 (Plan Phase 6, Review Testlücke): lange gleichnamige Namen auf schmalem Screen – Namen brechen um, der Zusatz
// bleibt sichtbar in der Zeile, die Beträge werden nicht verdrängt
describe('OverviewPage – lange gleichnamige Namen (DIV-124)', () => {
  const longName = 'Annabelle-Sophie Maximiliane Mustermann-Lüdenscheid';
  let fixture: ComponentFixture<OverviewPage>;
  const root = () => fixture.nativeElement as HTMLElement;

  beforeEach(() => {
    const users = [
      { userId: 21, userName: longName, sum: 1234.56, diff: 617.28 },
      { userId: 22, userName: longName, sum: 0, diff: -617.28 },
    ];
    const overviewService = {
      spendingsOverview: signal(null), spendingsPerMonth: signal([]),
      spendingsTotalYearMonthly: signal({ sumTotalYear: 0, spendingsTotalUser: [] }),
      year: signal(null), spendingsOverviewYearly: signal(null), spendingsPerYear: signal([]),
      spendingsTotalYearYearly: signal({ sumTotalYear: 1234.56, spendingsTotalUser: users }), availableYears: signal([2025]),
      getSpendingsOverviewYearly: jasmine.createSpy('getSpendingsOverviewYearly')
        .and.callFake((_group: unknown, _refresh: boolean, onComplete?: () => void) => onComplete?.()),
      getSpendingsOverview: jasmine.createSpy('getSpendingsOverview')
        .and.callFake((_year: number, _group: unknown, _refresh: boolean, onComplete?: () => void) => onComplete?.()),
    };
    TestBed.configureTestingModule({
      declarations: [OverviewPage],
      imports: [IonicModule.forRoot(), FormsModule, TranslateModule, RouterModule, ScientificCurrencyPipe, MonthNamePipe],
      providers: [
        ...provideServiceTesting(),
        { provide: OverviewService, useValue: overviewService },
        { provide: CartService, useValue: { cartUpdated: signal(0) } },
        { provide: StorageService, useValue: storageServiceFake() },
        { provide: AuthService, useValue: authServiceStub(aLoggedInUser({ id: 7 })) },
        { provide: AlertService, useValue: alertServiceSpy() },
      ],
    });
    TestBed.inject(GroupService).setActiveGroup(aGroup({ id: 1, name: 'WG' }));
    fixture = TestBed.createComponent(OverviewPage);
    fixture.detectChanges();
  });

  it('schmaler Screen: Zusatz vollständig sichtbar in der Zeile, Namen nicht gekürzt, Beträge im Bild', async () => {
    await renderPageAt(fixture, 320, 568);

    const rows = Array.from(root().querySelectorAll<HTMLElement>('.person-card .member-row:not(.column-header)'));
    expect(rows.length).toBe(2);
    rows.forEach((row, i) => {
      const name = row.querySelector('.name') as HTMLElement;
      const suffix = row.querySelector('.name-suffix') as HTMLElement;
      const amounts = row.querySelector('.amounts') as HTMLElement;
      const rowBox = row.getBoundingClientRect();

      expect(name.textContent!.replace(/\s+/g, ' ').trim()).toBe(`${longName} (#${21 + i})`);
      expect(name.scrollWidth).toBeLessThanOrEqual(name.clientWidth);
      expect(suffix.getBoundingClientRect().width).toBeGreaterThan(0);
      expect(suffix.getBoundingClientRect().right).toBeLessThanOrEqual(rowBox.right + 0.5);
      expect(amounts.getBoundingClientRect().right).toBeLessThanOrEqual(rowBox.right + 0.5);
      expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
    });
  });
});

// DIV-115: Empty State, Ladefehler und veraltete Antworten der Übersicht mit echtem Template und echtem OverviewService
// (HTTP gemockt). „Heute“ ist der 15.06.2025 (REFERENCE_NOON), das Monatssegment lädt also 2025.
describe('OverviewPage – Empty States (DIV-115)', () => {
  let fixture: ComponentFixture<OverviewPage>;
  let page: OverviewPage;
  let http: HttpTestingController;
  let groupService: GroupService;
  let cartUpdated: WritableSignal<number>;
  const api = `${environment.apiBaseUrl}/api/spendings`;
  const yearlyUrl = (groupId: number) => `${api}/${groupId}`;
  const monthlyUrl = (groupId: number, year = 2025) => `${api}/${groupId}/${year}`;
  const serverError = { status: 500, statusText: 'Server Error' };
  const total = { sumTotalYear: 0, spendingsTotalUser: [] };
  const yearly = (years: number[]): SpendingsOverviewYearlyDto => ({
    year: 0, availableYears: years, spendingsTotalYear: total,
    spendingsPerYear: years.map(year => ({ year, sumTotalYear: 10, spendingsYearlyUser: [] })),
  });
  const monthly = (months: number[], availableYears: number[], year = 2025): SpendingsOverviewDto => ({
    year, availableYears, spendingsTotalYear: total,
    spendingsPerMonth: months.map(month => ({ month, monthName: '', sumTotalMonth: 10, spendingsMonthlyUser: [] })),
  });
  const root = () => fixture.nativeElement as HTMLElement;
  const emptyState = () => root().querySelector('app-empty-state.overview-empty');
  const errorState = () => root().querySelector('app-empty-state.overview-error');
  const spinner = () => root().querySelector('ion-spinner');
  const text = (el: Element | null, selector: string) => el?.querySelector(selector)?.textContent?.trim();
  const render = () => fixture.detectChanges();
  /** beide Anfragen eines Ladezyklus beantworten */
  const answer = (groupId: number, y: SpendingsOverviewYearlyDto, m: SpendingsOverviewDto, year = 2025) => {
    http.expectOne(yearlyUrl(groupId)).flush(y);
    http.expectOne(monthlyUrl(groupId, year)).flush(m);
    render();
  };

  beforeEach(() => {
    jasmine.clock().install();
    jasmine.clock().mockDate(REFERENCE_NOON);
    cartUpdated = signal(0);
    TestBed.configureTestingModule({
      declarations: [OverviewPage],
      imports: [IonicModule.forRoot(), FormsModule, TranslateModule, RouterModule, ScientificCurrencyPipe, MonthNamePipe,
        EmptyStateComponent],
      providers: [
        ...provideServiceTesting(),
        { provide: CartService, useValue: { cartUpdated } },
        { provide: StorageService, useValue: storageServiceFake() },
        { provide: AuthService, useValue: authServiceStub(aLoggedInUser({ id: 7 })) },
        { provide: AlertService, useValue: alertServiceSpy() },
      ],
    });
    spyOn(console, 'log');
    http = TestBed.inject(HttpTestingController);
    groupService = TestBed.inject(GroupService);
    groupService.setActiveGroup(aGroup({ id: 1, name: 'WG' }));
    fixture = TestBed.createComponent(OverviewPage);
    page = fixture.componentInstance;
    render();
  });

  afterEach(() => {
    http.verify();
    jasmine.clock().uninstall();
  });

  it('Laden endet erst, wenn Jahres- und Monatsantwort da sind', () => {
    http.expectOne(yearlyUrl(1)).flush(yearly([]));
    render();
    expect(spinner()).not.toBeNull();
    expect(emptyState()).toBeNull();

    http.expectOne(monthlyUrl(1)).flush(monthly([], []));
    render();
    expect(spinner()).toBeNull();
    expect(emptyState()).not.toBeNull();
  });

  it('leere Gruppe → Empty State mit Icon, Titel, Erläuterung und CTA in beiden Segmenten (AK1, AK3)', () => {
    answer(1, yearly([]), monthly([], []));

    expect(emptyState()!.querySelector<HTMLIonIconElement>('.empty-state__icon')!.name).toBe('bar-chart-outline');
    expect(text(emptyState(), '.empty-state__title')).toBe('domains.overview.empty.title');
    expect(text(emptyState(), '.empty-state__text')).toBe('domains.overview.empty.text');
    expect(text(emptyState(), '.empty-state__action')).toBe('domains.overview.empty.action');

    page.segment = 'month';
    render();
    expect(emptyState()).not.toBeNull();
    expect(root().querySelector('.overview-no-period-data')).toBeNull();
  });

  it('CTA öffnet das Formular für eine neue Ausgabe (AK2)', () => {
    answer(1, yearly([]), monthly([], []));
    const navigate = spyOn(TestBed.inject(Router), 'navigate').and.resolveTo(true);

    (emptyState()!.querySelector('.empty-state__action') as HTMLElement).click();

    expect(navigate).toHaveBeenCalledOnceWith(['domains', 'tabs', 'cartlist', 'new-edit']);
  });

  describe('Sekundäraktion „Personen einladen“', () => {
    const invite = () => emptyState()?.querySelector<HTMLElement>('.empty-state__secondary') ?? null;
    const alone = (overrides: Partial<GroupOverview> = {}) => aGroupOverview({ id: 1, ownerId: 7, memberCount: 0, ...overrides });

    it('nur für den Admin, der allein in der Gruppe ist; verschwindet nach einem Beitritt, folgt dem Gruppenwechsel', () => {
      groupService.groupOverviewList.set([alone(), aGroupOverview({ id: 2, ownerId: 7, memberCount: 1 })]);
      answer(1, yearly([]), monthly([], []));
      expect(text(emptyState(), '.empty-state__secondary')).toBe('groups.members_sheet.btn_invite');
      expect(text(emptyState(), '.empty-state__action')).withContext('primäre Aktion bleibt').toBe('domains.overview.empty.action');

      groupService.groupOverviewList.update(groups => groups.map(g => g.id === 1 ? { ...g, memberCount: 1 } : g));
      render();
      expect(invite()).withContext('Mitglied beigetreten').toBeNull();

      groupService.groupOverviewList.set([alone({ ownerId: 99 })]);
      render();
      expect(invite()).withContext('nicht Admin').toBeNull();

      groupService.groupOverviewList.set([alone(), aGroupOverview({ id: 2, ownerId: 7, memberCount: 0 })]);
      groupService.setActiveGroup(aGroup({ id: 2, name: 'Allein' }));
      render();
      answer(2, yearly([]), monthly([], []));
      expect(invite()).withContext('Gruppenwechsel in eine Gruppe, in der ich allein bin').not.toBeNull();
    });

    it('nicht im Fehlerzustand', () => {
      groupService.groupOverviewList.set([alone()]);
      http.expectOne(yearlyUrl(1)).flush('kaputt', serverError);
      http.expectOne(monthlyUrl(1)).flush('kaputt', serverError);
      render();

      expect(errorState()!.querySelector('.empty-state__secondary')).toBeNull();
    });

    it('Tipp öffnet die Einladungsansicht des Mitglieder-Sheets, ohne Navigation und ohne Request', async () => {
      groupService.groupOverviewList.set([alone()]);
      answer(1, yearly([]), monthly([], []));
      const navigate = spyOn(TestBed.inject(Router), 'navigate').and.resolveTo(true);
      const sheet = fakeModal();
      const create = spyOn(TestBed.inject(ModalController), 'create').and.resolveTo(sheet as unknown as HTMLIonModalElement);

      const presented = new Promise<void>(resolve => sheet.present.and.callFake(async () => resolve()));
      try {
        invite()!.click();
        await presented; // das Sheet wird erst beim Tipp nachgeladen
        await page.openInvite(); // Doppeltipp: wirkt wegen der Öffnungssperre nicht

        expect(create).toHaveBeenCalledTimes(1);
        expect(create.calls.mostRecent().args[0]!.componentProps).toEqual(jasmine.objectContaining({ groupId: 1, entry: 'invite' }));
        expect(sheet.present).toHaveBeenCalledTimes(1);
        expect(navigate).not.toHaveBeenCalled();
      } finally {
        await sheet.dismiss();
      }
    });
  });

  it('Gruppe mit Ausgaben, aber keine im aktuellen Jahr → bisheriger Monatstext, kein Empty State', () => {
    answer(1, yearly([2023]), monthly([], [2023]));
    page.segment = 'month';
    render();

    expect(text(root(), '.overview-no-period-data')).toBe('domains.overview.segment.no_spendings_monthly');
    expect(emptyState()).toBeNull();
  });

  it('beide Anfragen fehlgeschlagen → Fehlerzustand; „Erneut versuchen“ lädt beide neu (AK3)', () => {
    http.expectOne(yearlyUrl(1)).flush('kaputt', serverError);
    http.expectOne(monthlyUrl(1)).error(new ProgressEvent('error'));
    render();

    expect(emptyState()).toBeNull();
    expect(text(errorState(), '.empty-state__text')).toBe('global.load_error.text');

    (errorState()!.querySelector('.empty-state__action') as HTMLElement).click();
    render();
    expect(spinner()).not.toBeNull();
    answer(1, yearly([2025]), monthly([6], [2025]));

    expect(errorState()).toBeNull();
    expect(page.viewState).toBe('content');
  });

  it('Eigen-Hervorhebung über die User-ID: gleichnamiges anderes Mitglied wird nicht hervorgehoben (DIV-124)', () => {
    const users = [
      { userId: 7, userName: 'Anna', sum: 30, diff: 10 },
      { userId: 8, userName: 'Anna', sum: 10, diff: -10 },
    ];
    const withUsers = { ...yearly([2025]), spendingsTotalYear: { sumTotalYear: 40, spendingsTotalUser: users } };
    answer(1, withUsers, monthly([6], [2025]));

    const rows = Array.from(root().querySelectorAll('.member-row:not(.column-header)'));
    const own = rows.map(row => row.classList.contains('own'));

    expect(rows.length).toBe(2);
    expect(own).toEqual([true, false]);
  });

  it('gleichnamige Personen: Name mit „(#id)“, Initialen ohne Zusatz; andere unverändert (DIV-124)', () => {
    const users = [
      { userId: 21, userName: 'Anna', sum: 30, diff: 10 },
      { userId: 22, userName: 'Anna', sum: 10, diff: -5 },
      { userId: 23, userName: 'Ben', sum: 5, diff: -5 },
    ];
    answer(1, { ...yearly([2025]), spendingsTotalYear: { sumTotalYear: 45, spendingsTotalUser: users } }, monthly([6], [2025]));

    const rows = Array.from(root().querySelectorAll('.member-row:not(.column-header)'));
    const names = rows.map(row => row.querySelector('.name')!.textContent!.replace(/\s+/g, ' ').trim());
    const avatars = rows.map(row => row.querySelector('.avatar')!.textContent!.trim());

    expect(names).toEqual(['Anna (#21)', 'Anna (#22)', 'Ben']);
    expect(avatars).toEqual(['AN', 'AN', 'BE']);
  });

  it('aktuellere Mitgliederliste als die Salden: Name, Zusatz und Initialen aus demselben Label (DIV-124, Review F-001)', () => {
    // 21 hat sich in „Clara“ umbenannt; die Mitgliederliste ist neu geladen, die Salden noch nicht
    const users = [
      { userId: 21, userName: 'Anna', sum: 30, diff: 10 },
      { userId: 22, userName: 'Anna', sum: 10, diff: -5 },
      { userId: 23, userName: 'Ben', sum: 5, diff: -5 },
    ];
    groupService.groupMembers.set({ id: 1, name: 'WG', ownerId: 7, ownerName: 'Ich',
      members: [{ id: 21, userName: 'Clara' }, { id: 22, userName: 'Anna' }, { id: 23, userName: 'Ben' }] });
    answer(1, { ...yearly([2025]), spendingsTotalYear: { sumTotalYear: 45, spendingsTotalUser: users } }, monthly([6], [2025]));

    const rows = Array.from(root().querySelectorAll('.member-row:not(.column-header)'));
    const names = rows.map(row => row.querySelector('.name')!.textContent!.replace(/\s+/g, ' ').trim());
    const avatars = rows.map(row => row.querySelector('.avatar')!.textContent!.trim());

    expect(names).toEqual(['Clara', 'Anna', 'Ben']);
    expect(avatars).toEqual(['CL', 'AN', 'BE']);
  });

  it('Monatsansicht mit ehemaligem gleichnamigem Mitglied: Zusatz nach dem Segmentwechsel (DIV-124)', () => {
    const total = [{ userId: 21, userName: 'Anna', sum: 30, diff: 0 }];
    const monat = (): SpendingsOverviewDto => ({
      year: 2025, availableYears: [2025],
      spendingsTotalYear: { sumTotalYear: 40, spendingsTotalUser: total },
      spendingsPerMonth: [{ month: 6, monthName: '', sumTotalMonth: 40, spendingsMonthlyUser: [
        { userId: 21, userName: 'Anna', sum: 30, diff: 0 },
        { userId: 32, userName: 'Anna REMOVED', sum: 10, diff: 0 },
      ] }],
    });
    answer(1, { ...yearly([2025]), spendingsTotalYear: { sumTotalYear: 30, spendingsTotalUser: total } }, monat());
    const names = () => Array.from(root().querySelectorAll('.member-row:not(.column-header) .name'))
      .map(name => name.textContent!.replace(/\s+/g, ' ').trim());
    expect(names()).toEqual(['Anna']);

    page.segment = 'month';
    render();

    // Gesamtzeile der Monatsansicht; die Monatsabschnitte sind zugeklappt und nicht im DOM
    expect(names()).toEqual(['Anna (#21)']);
    expect(page.nameSuffix({ userId: 32, userName: 'Anna REMOVED', sum: 10, diff: 0 })).toBe(' (#32)');

    page.segment = 'year';
    render();
    expect(names()).toEqual(['Anna']);
  });

  it('Teilfehler: nur das Segment der fehlgeschlagenen Anfrage zeigt den Fehler', () => {
    http.expectOne(yearlyUrl(1)).flush(yearly([2025]));
    http.expectOne(monthlyUrl(1)).flush('kaputt', serverError);
    render();

    expect(page.viewState).toBe('content');
    expect(errorState()).toBeNull();
    page.segment = 'month';
    render();
    expect(errorState()).not.toBeNull();
    expect(emptyState()).toBeNull();
  });

  it('nach dem Anlegen der ersten Ausgabe (cartUpdated) lädt die Übersicht neu und zeigt die normale Ansicht (AK4)', () => {
    answer(1, yearly([]), monthly([], []));
    expect(emptyState()).not.toBeNull();

    cartUpdated.update(n => n + 1);
    render();
    answer(1, yearly([2025]), monthly([6], [2025]));

    expect(emptyState()).toBeNull();
    expect(page.viewState).toBe('content');
  });

  it('Regression A→B→A: späte Antworten des ersten A-Zyklus zeigen weder leer noch fremde Daten (AK5)', () => {
    const firstYearly = http.expectOne(yearlyUrl(1));
    const firstMonthly = http.expectOne(monthlyUrl(1));
    groupService.setActiveGroup(aGroup({ id: 2, name: 'Urlaub' }));
    render();
    const bYearly = http.expectOne(yearlyUrl(2));
    const bMonthly = http.expectOne(monthlyUrl(2));
    groupService.setActiveGroup(aGroup({ id: 1, name: 'WG' }));
    render();

    firstYearly.flush(yearly([]));
    firstMonthly.flush(monthly([], []));
    bYearly.flush(yearly([2021]));
    bMonthly.flush(monthly([], [2021]));
    render();
    expect(page.isLoading).toBeTrue();
    expect(emptyState()).toBeNull();
    expect(page.spendingsOverviewYearly()).toBeNull();

    answer(1, yearly([2025]), monthly([6], [2025]));
    expect(page.spendingsPerYear().map(y => y.year)).toEqual([2025]);
    expect(page.viewState).toBe('content');
  });

  it('Regression: schnelle Jahresauswahl mit umgekehrter Antwortreihenfolge – das zuletzt gewählte Jahr bleibt', () => {
    answer(1, yearly([2023, 2024, 2025]), monthly([6], [2023, 2024, 2025]));

    page.getSpendingsOverview(2023);
    const y2023 = http.expectOne(yearlyUrl(1));
    const m2023 = http.expectOne(monthlyUrl(1, 2023));
    page.getSpendingsOverview(2024);
    answer(1, yearly([2023, 2024, 2025]), monthly([4], [2023, 2024, 2025], 2024), 2024);
    y2023.flush(yearly([2023, 2024, 2025]));
    m2023.flush(monthly([1, 2], [2023, 2024, 2025], 2023));
    render();

    expect(page.isLoading).toBeFalse();
    expect(page.year()).toBe(2024);
    expect(page.spendingsPerMonth().map(m => m.month)).toEqual([4]);
  });

  it('Regression: Tab-Laden und Pull-to-Refresh überlappend – die neuere Antwort gewinnt, Refresher schließt', () => {
    const tabYearly = http.expectOne(yearlyUrl(1));
    const tabMonthly = http.expectOne(monthlyUrl(1));
    const refresher = { complete: jasmine.createSpy('complete') };

    page.refreshSpendings({ target: refresher } as unknown as CustomEvent);
    answer(1, yearly([2025]), monthly([6], [2025]));
    tabYearly.flush(yearly([]));
    tabMonthly.flush(monthly([], []));
    render();

    expect(refresher.complete).toHaveBeenCalledTimes(1);
    expect(page.isLoading).toBeFalse();
    expect(page.viewState).toBe('content');
    expect(emptyState()).toBeNull();
  });

  // Phase 6: kein fester Vorlauf mehr – beide Anfragen sofort, Refresher schließt erst mit beiden Antworten
  it('Pull-to-Refresh lädt sofort und schließt den Refresher erst, wenn beide Antworten da sind', () => {
    answer(1, yearly([2025]), monthly([6], [2025]));
    const refresher = { complete: jasmine.createSpy('complete') };

    page.refreshSpendings({ target: refresher } as unknown as CustomEvent);
    const refreshYearly = http.expectOne(yearlyUrl(1));
    const refreshMonthly = http.expectOne(monthlyUrl(1));
    jasmine.clock().tick(5000);
    expect(refresher.complete).not.toHaveBeenCalled();

    refreshYearly.flush(yearly([2025]));
    expect(refresher.complete).not.toHaveBeenCalled();
    refreshMonthly.flush('kaputt', serverError);
    render();

    expect(refresher.complete).toHaveBeenCalledTimes(1);
    expect(page.viewState).toBe('content');
  });

  // DIV-135, Phase 6a: Mitgliederänderung (fremder Beitritt live oder nach Resync) lädt still – kein Leeren, kein Spinner
  describe('stilles Neuladen nach Mitgliederänderung (memberUpdated)', () => {
    const years = () => page.spendingsPerYear().map(y => y.year);

    it('Anzeige bleibt bis zur Antwort stehen, kein Ladezustand; danach die neuen Daten', () => {
      answer(1, yearly([2025]), monthly([6], [2025]));

      groupService.triggerUpdate();
      render();
      expect(page.isLoading).toBeFalse();
      expect(spinner()).toBeNull();
      expect(years()).toEqual([2025]);
      expect(page.viewState).toBe('content');

      answer(1, yearly([2024, 2025]), monthly([5, 6], [2024, 2025]));
      expect(years()).toEqual([2024, 2025]);
      expect(page.spendingsPerMonth().map(m => m.month)).toEqual([5, 6]);
      expect(page.isLoading).toBeFalse();
    });

    it('gewähltes Jahr und Segment bleiben', () => {
      answer(1, yearly([2024, 2025]), monthly([6], [2024, 2025]));
      page.getSpendingsOverview(2024);
      answer(1, yearly([2024, 2025]), monthly([3], [2024, 2025], 2024), 2024);

      groupService.triggerUpdate();
      render();
      answer(1, yearly([2024, 2025]), monthly([3, 4], [2024, 2025], 2024), 2024);

      expect(page.segment).toBe('month');
      expect(page.year()).toBe(2024);
      expect(page.spendingsPerMonth().map(m => m.month)).toEqual([3, 4]);
    });

    it('Fehler beider Anfragen: Anzeige bleibt stehen, kein Fehlerzustand', () => {
      answer(1, yearly([2025]), monthly([6], [2025]));

      groupService.triggerUpdate();
      render();
      http.expectOne(yearlyUrl(1)).flush('kaputt', serverError);
      http.expectOne(monthlyUrl(1)).error(new ProgressEvent('error'));
      render();

      expect(years()).toEqual([2025]);
      expect(page.spendingsPerMonth().map(m => m.month)).toEqual([6]);
      expect(page.availableYears()).toEqual([2025]);
      expect(errorState()).toBeNull();
      expect(page.viewState).toBe('content');
    });

    // Codex-Implementierungsreview F-001: der stille Reload verdrängte einen laufenden Ladezyklus mit Ladezustand
    it('während eines laufenden Ladezyklus (Gruppenwechsel): wartet, verdrängt ihn nicht, lädt nach seinem Erfolg still', () => {
      answer(1, yearly([2025]), monthly([6], [2025]));
      groupService.setActiveGroup(aGroup({ id: 2, name: 'Urlaub' }));
      render();
      const fullYearly = http.expectOne(yearlyUrl(2));
      const fullMonthly = http.expectOne(monthlyUrl(2));

      groupService.triggerUpdate();
      render();
      http.expectNone(yearlyUrl(2));
      expect(spinner()).not.toBeNull();

      fullYearly.flush(yearly([2024, 2025]));
      fullMonthly.flush(monthly([4], [2024, 2025]));
      render();
      expect(years()).toEqual([2024, 2025]);
      http.expectOne(yearlyUrl(2)).flush('kaputt', serverError);
      http.expectOne(monthlyUrl(2)).flush('kaputt', serverError);
      render();

      expect(years()).toEqual([2024, 2025]);
      expect(page.spendingsPerMonth().map(m => m.month)).toEqual([4]);
      expect(errorState()).toBeNull();
      expect(page.viewState).toBe('content');
    });

    it('während einer Jahresauswahl: das stille Neuladen folgt mit dem gewählten Jahr', () => {
      answer(1, yearly([2024, 2025]), monthly([6], [2024, 2025]));
      page.getSpendingsOverview(2024);
      const fullYearly = http.expectOne(yearlyUrl(1));
      const fullMonthly = http.expectOne(monthlyUrl(1, 2024));

      groupService.triggerUpdate();
      render();
      fullYearly.flush(yearly([2024, 2025]));
      fullMonthly.flush(monthly([3], [2024, 2025], 2024));
      answer(1, yearly([2024, 2025]), monthly([3, 4], [2024, 2025], 2024), 2024);

      expect(page.year()).toBe(2024);
      expect(page.spendingsPerMonth().map(m => m.month)).toEqual([3, 4]);
    });

    // Codex-Implementierungsreview 2, F-001: Pull-to-Refresh mit sichtbaren Daten zeigt keinen Ladezustand
    it('während Pull-to-Refresh mit sichtbaren Daten: wartet, verdrängt ihn nicht; ein Fehler danach behält dessen Stand', () => {
      answer(1, yearly([2025]), monthly([6], [2025]));
      const refresher = { complete: jasmine.createSpy('complete') };
      page.refreshSpendings({ target: refresher } as unknown as CustomEvent);
      const refreshYearly = http.expectOne(yearlyUrl(1));
      const refreshMonthly = http.expectOne(monthlyUrl(1));

      groupService.triggerUpdate();
      render();
      http.expectNone(yearlyUrl(1));

      refreshYearly.flush(yearly([2024, 2025]));
      refreshMonthly.flush(monthly([5, 6], [2024, 2025]));
      render();
      expect(refresher.complete).toHaveBeenCalledTimes(1);
      expect(years()).toEqual([2024, 2025]);
      http.expectOne(yearlyUrl(1)).flush('kaputt', serverError);
      http.expectOne(monthlyUrl(1)).flush('kaputt', serverError);
      render();

      expect(years()).toEqual([2024, 2025]);
      expect(page.spendingsPerMonth().map(m => m.month)).toEqual([5, 6]);
      expect(errorState()).toBeNull();
      expect(page.viewState).toBe('content');
    });

    // Codex-Implementierungsreview 3, F-002: ein späteres Ereignis darf nach einem stillen Fehler nicht verloren gehen
    it('memberUpdated während eines stillen Zyklus, der teilweise fehlschlägt: das spätere Ereignis lädt danach still nach', () => {
      answer(1, yearly([2025]), monthly([6], [2025]));
      groupService.triggerUpdate();
      render();
      const firstYearly = http.expectOne(yearlyUrl(1));
      const firstMonthly = http.expectOne(monthlyUrl(1));
      groupService.triggerUpdate();
      render();

      firstYearly.flush(yearly([2025]));
      firstMonthly.flush('kaputt', serverError);
      render();
      expect(page.spendingsPerMonth().map(m => m.month)).toEqual([6]);
      answer(1, yearly([2024, 2025]), monthly([5, 6], [2024, 2025]));

      expect(years()).toEqual([2024, 2025]);
      expect(page.spendingsPerMonth().map(m => m.month)).toEqual([5, 6]);
      expect(errorState()).toBeNull();
      http.expectNone(yearlyUrl(1));
    });

    it('laufender Ladezyklus schlägt fehl: Fehlerzustand, kein zusätzlicher stiller Zyklus', () => {
      answer(1, yearly([2025]), monthly([6], [2025]));
      groupService.setActiveGroup(aGroup({ id: 2, name: 'Urlaub' }));
      render();
      const fullYearly = http.expectOne(yearlyUrl(2));
      const fullMonthly = http.expectOne(monthlyUrl(2));
      groupService.triggerUpdate();
      render();

      fullYearly.flush('kaputt', serverError);
      fullMonthly.flush('kaputt', serverError);
      render();

      expect(errorState()).not.toBeNull();
      http.expectNone(yearlyUrl(2));
      http.expectNone(monthlyUrl(2));
    });

    it('andere Auslöser unverändert: cartUpdated leert und zeigt den Ladezustand', () => {
      answer(1, yearly([2025]), monthly([6], [2025]));

      cartUpdated.update(n => n + 1);
      render();

      expect(spinner()).not.toBeNull();
      expect(page.spendingsOverviewYearly()).toBeNull();
      answer(1, yearly([2025]), monthly([6], [2025]));
    });

    it('Gruppenwechsel unverändert: leert und zeigt den Ladezustand, auch wenn memberUpdated gleichzeitig steigt', () => {
      answer(1, yearly([2025]), monthly([6], [2025]));

      groupService.setActiveGroup(aGroup({ id: 2, name: 'Urlaub' }));
      groupService.triggerUpdate();
      render();

      expect(spinner()).not.toBeNull();
      expect(page.spendingsOverviewYearly()).toBeNull();
      answer(2, yearly([]), monthly([], []));
    });
  });

  it('Platzhaltergruppe: kein Request und kein Empty State, die Seite bleibt im Ladezustand', () => {
    answer(1, yearly([]), monthly([], []));
    groupService.setActiveGroup(Init.DEFAULT_GROUP);
    render();

    http.expectNone(() => true);
    expect(emptyState()).toBeNull();
    expect(spinner()).not.toBeNull();
  });
});
