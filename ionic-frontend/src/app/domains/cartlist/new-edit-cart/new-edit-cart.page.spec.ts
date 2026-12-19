import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ReactiveFormsModule } from '@angular/forms';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';
import { IonicModule, LoadingController, MenuController } from '@ionic/angular';
import { TranslateModule } from '@ngx-translate/core';
import { AuthService } from 'src/app/auth/auth.service';
import { RECURRENCE_TYPE } from 'src/app/constants/recurrence-type';
import { CategoryDto } from 'src/app/model/category-dto';
import { CategoryService } from 'src/app/service/category.service';
import { GroupService } from 'src/app/service/group.service';
import { LanguageService } from 'src/app/service/language.service';
import { aCart, aCategory, aGroup, aLoggedInUser, aUser, REFERENCE_NOON } from 'src/testing/test-data';
import { alertServiceSpy, authServiceStub, provideServiceTesting } from 'src/testing/test-providers';
import { AlertService } from 'src/app/service/alert.service';
import { Group } from 'src/app/model/group';
import { Cart } from '../model/cart';
import { Zeitraum } from './model/gmh-zeitraum';
import { CartService } from '../service/cart.service';
import moment from 'moment';
import { NewEditCartPage } from './new-edit-cart.page';

/**
 * DIV-73: Formular „Einkauf hinzufügen“ im Duplizierungsmodus und die gemeinsamen Speicherregeln (Kategorien der
 * eigenen Anfrage, Sperre gegen doppeltes Speichern). Kategorien-Laden und LoadingController sind manuell steuerbar.
 */
describe('NewEditCartPage', () => {
  const GROUP_ID = 5;
  const lebensmittel = aCategory({ id: 42, name: 'Lebensmittel', groupId: GROUP_ID });
  const drogerie = aCategory({ id: 43, name: 'Drogerie', groupId: GROUP_ID });
  const anna = aUser({ userName: 'Anna' });
  const vorlage = aCart({
    id: 1, title: 'Pizza', amount: 12.5, description: 'Freitag', groupId: GROUP_ID, userDto: anna,
    categoryDto: lebensmittel, recurrenceType: RECURRENCE_TYPE.MONTHLY, hasActiveTemplate: true, templateId: 7,
    datePurchased: '2025-05-01',
  });
  const fremde = aCart({ id: 2, groupId: GROUP_ID, userDto: aUser({ userName: 'Ben' }), categoryDto: lebensmittel });
  // DIV-124: anderes Mitglied mit demselben Anzeigenamen wie die angemeldete Anna
  const namensvetterin = aCart({ id: 3, groupId: GROUP_ID, userDto: aUser({ userName: 'Anna' }), categoryDto: lebensmittel });

  let fixture: ComponentFixture<NewEditCartPage>;
  let page: NewEditCartPage;
  let categoryCallbacks: ((result: CategoryDto[] | null) => void)[];
  let sharedCategories: ReturnType<typeof signal<CategoryDto[]>>;
  let cartService: { cartList: ReturnType<typeof signal<Cart[]>>; addCart: jasmine.Spy; updateCart: jasmine.Spy };
  let loadingCreate: jasmine.Spy;
  let pendingLoadings: ((el: unknown) => void)[];
  /** Die an die Seite gegebenen Ladedialoge, in Reihenfolge (DIV-136 Phase 6: werden angezeigt). */
  let loadingEls: { present: jasmine.Spy; dismiss: jasmine.Spy; remove: jasmine.Spy }[];
  let alerts: jasmine.SpyObj<AlertService>;
  let navigate: jasmine.Spy;

  function createPage(route: { id?: string; duplicateOf?: string } = {}, carts: Cart[] = [vorlage, fremde],
                      context: { group?: Group; history?: Zeitraum[] } = {}) {
    categoryCallbacks = [];
    pendingLoadings = [];
    loadingEls = [];
    alerts = alertServiceSpy();
    sharedCategories = signal<CategoryDto[]>([]);
    cartService = {
      cartList: signal<Cart[]>(carts),
      // Ergebnis wie CartService (DIV-136 Phase 4): standardmäßig gespeichert
      addCart: jasmine.createSpy('addCart').and.resolveTo(true),
      updateCart: jasmine.createSpy('updateCart').and.resolveTo(true),
    };
    loadingCreate = jasmine.createSpy('create').and.callFake(() => new Promise(resolve => pendingLoadings.push(resolve)));
    const params = route.id ? { id: route.id } : {};
    const queryParams = route.duplicateOf ? { duplicateOf: route.duplicateOf } : {};

    TestBed.configureTestingModule({
      declarations: [NewEditCartPage],
      imports: [IonicModule.forRoot(), ReactiveFormsModule, TranslateModule],
      providers: [
        ...provideServiceTesting(),
        { provide: ActivatedRoute, useValue: { snapshot: {
          paramMap: convertToParamMap(params), queryParamMap: convertToParamMap(queryParams) } } },
        { provide: CartService, useValue: cartService },
        { provide: CategoryService, useValue: {
          categories: sharedCategories,
          getCategoriesByGroup: (_group: unknown, onComplete: (result: CategoryDto[] | null) => void) =>
            categoryCallbacks.push(onComplete),
        } },
        { provide: GroupService, useValue: {
          activeGroup: signal(context.group ?? aGroup({ id: GROUP_ID, dateCreated: new Date('2024-01-01T00:00:00Z') })),
          activeCurrency: signal('EUR'),
          groupMembershipHistory: signal<Zeitraum[]>(context.history ?? []),
          getGroupMembershipHistoryForGroupAndUser: jasmine.createSpy('getGroupMembershipHistoryForGroupAndUser'),
        } },
        { provide: AuthService, useValue: authServiceStub(aLoggedInUser({ id: anna.id, name: 'Anna' })) },
        { provide: LoadingController, useValue: { create: loadingCreate } },
        { provide: AlertService, useValue: alerts },
        { provide: MenuController, useValue: { enable: jasmine.createSpy('enable').and.resolveTo(true) } },
        { provide: LanguageService, useValue: { currentLang: signal('de') } },
      ],
    });
    navigate = spyOn(TestBed.inject(Router), 'navigate').and.resolveTo(true);
    fixture = TestBed.createComponent(NewEditCartPage);
    page = fixture.componentInstance;
    fixture.detectChanges();
    page.ionViewWillEnter();
  }

  /** Antwort auf die Kategorien-Anfrage der Seite (`null` = Ladefehler). */
  function answerCategories(result: CategoryDto[] | null) {
    expect(categoryCallbacks.length).withContext('genau eine Kategorien-Anfrage').toBe(1);
    categoryCallbacks[0](result);
    fixture.detectChanges();
  }

  /** Löst alle offenen `loadingCtrl.create()`-Promises auf und wartet die `.then`-Callbacks ab. */
  async function resolveLoadings(options: { presentFails?: boolean } = {}) {
    pendingLoadings.splice(0).forEach(resolve => {
      const el = {
        present: options.presentFails
          ? jasmine.createSpy('present').and.rejectWith(new Error('present'))
          : jasmine.createSpy('present').and.resolveTo(),
        dismiss: jasmine.createSpy('dismiss').and.resolveTo(true),
        remove: jasmine.createSpy('remove'),
      };
      loadingEls.push(el);
      resolve(el);
    });
    for (let i = 0; i < 5; i++) await Promise.resolve();
    fixture.detectChanges();
  }

  const checkmark = () => fixture.nativeElement.querySelector('ion-header ion-button') as HTMLElement & { disabled: boolean };
  // Text am <small>: Ionic (Stencil) liefert für ion-label selbst kein textContent der geslotteten Inhalte
  const errorTexts = () => Array.from(fixture.nativeElement.querySelectorAll('ion-label[color="danger"] small'))
    .map(el => (el as HTMLElement).textContent!.trim());
  const optionTexts = () => Array.from(
    fixture.nativeElement.querySelectorAll('ion-select[formcontrolname="categoryId"] ion-select-option'))
    .map(el => (el as HTMLElement).textContent!.trim());

  beforeEach(() => jasmine.clock().install().mockDate(REFERENCE_NOON));
  afterEach(() => jasmine.clock().uninstall());

  describe('Duplizieren', () => {
    it('belegt Titel, Betrag, Beschreibung und Kategorie vor, Datum heute, keine Wiederholung, mit Hinweis (AC 2–5)', () => {
      createPage({ duplicateOf: '1' });
      answerCategories([lebensmittel, drogerie]);

      expect(page.isAddMode).toBeTrue();
      expect(page.isDuplicate).toBeTrue();
      expect(page.form.value).toEqual(jasmine.objectContaining({
        id: '', title: 'Pizza', amount: '12,50', description: 'Freitag', categoryId: 42,
        datePurchased: '15.06.2025', recurrenceType: RECURRENCE_TYPE.NONE, templateUpdateSelected: false,
      }));
      expect(fixture.nativeElement.querySelector('ion-title').textContent).toContain('carts.title_add');
      expect(fixture.nativeElement.querySelector('.duplicate-hint').textContent).toContain('carts.duplicate_hint');
    });

    it('legt vor dem Speichern nichts an (AC 7)', () => {
      createPage({ duplicateOf: '1' });
      answerCategories([lebensmittel, drogerie]);

      expect(cartService.addCart).not.toHaveBeenCalled();
      expect(loadingCreate).not.toHaveBeenCalled();
    });

    it('Abbrechen (Seite ohne Speichern verlassen) legt nichts an und ändert die Liste nicht (AC 10)', () => {
      createPage({ duplicateOf: '1' });
      answerCategories([lebensmittel, drogerie]);
      page.form.patchValue({ title: 'Geändert' });

      page.ionViewWillLeave();
      fixture.destroy();

      expect(cartService.addCart).not.toHaveBeenCalled();
      expect(cartService.cartList()).toEqual([vorlage, fremde]);
    });

    it('Speichern legt genau einen neuen Einkauf ohne ID mit den geänderten Werten an und navigiert zur Liste (AC 6, 8)', async () => {
      createPage({ duplicateOf: '1' });
      answerCategories([lebensmittel, drogerie]);
      page.form.patchValue({ title: 'Pizza groß ', amount: '15.00', categoryId: 43 });

      page.onSubmit();
      await resolveLoadings();

      expect(cartService.addCart).toHaveBeenCalledOnceWith(jasmine.objectContaining({
        id: null, title: 'Pizza groß', amount: 15, description: 'Freitag', groupId: GROUP_ID,
        categoryDto: { id: 43, name: 'Drogerie', groupId: GROUP_ID }, recurrenceType: RECURRENCE_TYPE.NONE,
      }));
      const sent: Cart = cartService.addCart.calls.mostRecent().args[0];
      expect(sent.templateId).toBeUndefined();
      expect(sent.hasActiveTemplate).toBeUndefined();
      expect(navigate).toHaveBeenCalledOnceWith(['domains', 'tabs', 'cartlist']);
    });

    it('zwei Submits vor dem Auflösen des Loading-Promises speichern genau einmal (FA4)', async () => {
      createPage({ duplicateOf: '1' });
      answerCategories([lebensmittel, drogerie]);

      page.onSubmit();
      fixture.detectChanges();
      expect(checkmark().disabled).toBeTrue();
      page.onSubmit();
      await resolveLoadings();

      expect(loadingCreate).toHaveBeenCalledTimes(1);
      expect(cartService.addCart).toHaveBeenCalledTimes(1);
    });

    it('Ausgabe eines gleichnamigen anderen Mitglieds als Vorlage: leere Neuanlage ohne Hinweis (DIV-124)', () => {
      createPage({ duplicateOf: '3' }, [vorlage, fremde, namensvetterin]);
      answerCategories([lebensmittel, drogerie]);

      expect(page.isDuplicate).toBeFalse();
      expect(page.form.value.title).toBe('');
      expect(fixture.nativeElement.querySelector('.duplicate-hint')).toBeNull();
    });

    it('fremde Ausgabe als Vorlage: leere Neuanlage ohne Hinweis', () => {
      createPage({ duplicateOf: '2' });
      answerCategories([lebensmittel, drogerie]);

      expect(page.isDuplicate).toBeFalse();
      expect(page.form.value.title).toBe('');
      expect(fixture.nativeElement.querySelector('.duplicate-hint')).toBeNull();
    });
  });

  // DIV-136 Phase 4 (Review 2, F-001): Zurücksetzen und Navigieren erst nach erfolgreicher Antwort; bei einem Fehler
  // (z. B. Kaufdatum in der Zukunft) bleibt das Formular mit den Eingaben offen. Den Hinweis zeigt der CartService.
  describe('Speichern wartet auf die Antwort (DIV-136)', () => {
    let saveResults: ((saved: boolean) => void)[];

    beforeEach(() => saveResults = []);
    // Offene Speicherungen beenden: sonst bleibt ihr Zurück-Handler am (globalen) document registriert und stört
    // spätere Tests, die `ionBackButton` auslösen.
    afterEach(async () => {
      saveResults.forEach(resolve => resolve(false));
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });

    /** addCart/updateCart bleiben offen, bis der Test `saveResults[i](…)` aufruft. */
    function holdSaves() {
      saveResults = [];
      const pending = () => new Promise<boolean>(resolve => saveResults.push(resolve));
      cartService.addCart.and.callFake(pending);
      cartService.updateCart.and.callFake(pending);
    }

    async function settle() {
      for (let i = 0; i < 5; i++) await Promise.resolve();
      fixture.detectChanges();
    }

    function fillAndSubmit() {
      answerCategories([lebensmittel, drogerie]);
      page.form.patchValue({ title: 'Pizza groß', amount: '15,00', categoryId: 43 });
      page.onSubmit();
    }

    const eingaben = { title: 'Pizza groß', amount: '15,00', categoryId: 43, datePurchased: '15.06.2025' };

    it('Neuanlage: solange die Antwort aussteht, keine Navigation, Eingaben bleiben, zweiter Tap sendet nicht', async () => {
      createPage({ duplicateOf: '1' });
      holdSaves();
      fillAndSubmit();
      await resolveLoadings();

      page.onSubmit();
      await resolveLoadings();

      expect(cartService.addCart).toHaveBeenCalledTimes(1);
      expect(navigate).not.toHaveBeenCalled();
      expect(page.saving).toBeTrue();
      expect(page.form.value).toEqual(jasmine.objectContaining(eingaben));

      saveResults[0](true);
      await settle();

      expect(navigate).toHaveBeenCalledOnceWith(['domains', 'tabs', 'cartlist']);
      expect(page.form.value.title).toBeNull();
    });

    it('Neuanlage mit Fehler: keine Navigation, Eingaben bleiben, erneutes Speichern sendet wieder', async () => {
      createPage({ duplicateOf: '1' });
      holdSaves();
      fillAndSubmit();
      await resolveLoadings();

      saveResults[0](false);
      await settle();

      expect(navigate).not.toHaveBeenCalled();
      expect(page.saving).toBeFalse();
      expect(page.form.value).toEqual(jasmine.objectContaining(eingaben));
      expect(checkmark().disabled).toBeFalse();

      page.onSubmit();
      await resolveLoadings();
      saveResults[1](true);
      await settle();

      expect(cartService.addCart).toHaveBeenCalledTimes(2);
      expect(cartService.addCart.calls.mostRecent().args[0]).toEqual(jasmine.objectContaining({
        title: 'Pizza groß', amount: 15, datePurchased: '2025-06-15' }));
      expect(navigate).toHaveBeenCalledOnceWith(['domains', 'tabs', 'cartlist']);
    });

    it('Bearbeiten mit Fehler: keine Navigation, Änderungen bleiben, erneutes Speichern ruft updateCart erneut', async () => {
      createPage({ id: '1' });
      holdSaves();
      answerCategories([lebensmittel, drogerie]);
      page.form.patchValue({ title: 'Pizza neu', datePurchased: '10.06.2025' });
      page.onSubmit();
      await resolveLoadings();

      saveResults[0](false);
      await settle();

      expect(navigate).not.toHaveBeenCalled();
      expect(page.saving).toBeFalse();
      expect(page.form.value).toEqual(jasmine.objectContaining({ id: 1, title: 'Pizza neu', datePurchased: '10.06.2025' }));

      page.onSubmit();
      await resolveLoadings();

      expect(cartService.updateCart).toHaveBeenCalledTimes(2);
      expect(cartService.updateCart.calls.mostRecent().args[0]).toEqual(jasmine.objectContaining({
        id: 1, title: 'Pizza neu', datePurchased: '2025-06-10' }));
    });

    // Codex-Implementierungsreview F-001: Der Ladedialog überdeckt das Formular, solange die Antwort aussteht
    it('zeigt den Ladedialog vor dem Request an und schließt ihn erst nach der Antwort', async () => {
      createPage({ duplicateOf: '1' });
      holdSaves();
      fillAndSubmit();
      await resolveLoadings();

      expect(loadingEls.length).toBe(1);
      expect(loadingEls[0].present).toHaveBeenCalledBefore(cartService.addCart);
      expect(loadingEls[0].dismiss).not.toHaveBeenCalled();

      saveResults[0](false);
      await settle();

      expect(loadingEls[0].dismiss).toHaveBeenCalledTimes(1);
    });

    // Codex-Implementierungsreview F-002: Antwort und Sperre gehören zum Seitenbesuch, in dem gespeichert wurde
    it('verlassen und erneut betreten bei laufendem Request: Sperre bleibt, alte Antwort ändert das Formular nicht', async () => {
      createPage({ duplicateOf: '1' });
      holdSaves();
      fillAndSubmit();
      await resolveLoadings();

      page.ionViewWillLeave();
      page.ionViewWillEnter();
      expect(page.saving).toBeTrue();
      page.onSubmit();
      await resolveLoadings();
      expect(cartService.addCart).toHaveBeenCalledTimes(1);

      page.form.patchValue({ title: 'Neuer Besuch' });
      saveResults[0](true);
      await settle();

      expect(navigate).not.toHaveBeenCalled();
      expect(page.form.value.title).toBe('Neuer Besuch');
      expect(page.saving).toBeFalse();
    });

    /** Simuliert Android-Zurück wie Ionic (`ionBackButton`) und liefert die registrierten Handler-Prioritäten. */
    function backButtonPriorities(): { priority: number; handler: () => void }[] {
      const registered: { priority: number; handler: () => void }[] = [];
      document.dispatchEvent(new CustomEvent('ionBackButton', {
        detail: { register: (priority: number, handler: () => void) => registered.push({ priority, handler }) },
      }));
      return registered;
    }

    // Codex-Implementierungsreview 2, F-001: Android-Zurück verlässt die Seite nicht, solange gespeichert wird
    it('fängt Android-Zurück während des Speicherns über dem App-Handler (10) ab und gibt es danach frei', async () => {
      createPage({ duplicateOf: '1' });
      holdSaves();
      fillAndSubmit();
      await resolveLoadings();

      const waehrend = backButtonPriorities().filter(r => r.priority > 10);
      expect(waehrend.length).toBe(1);
      waehrend[0].handler();
      expect(navigate).not.toHaveBeenCalled();

      saveResults[0](false);
      await settle();

      expect(backButtonPriorities().filter(r => r.priority > 10)).toEqual([]);
    });

    // Codex-Implementierungsreview 2, F-002: gesendet wird, was beim Absenden geprüft wurde
    it('eine Änderung zwischen Absenden und Anzeigen des Ladedialogs wird nicht mitgesendet', async () => {
      createPage({ duplicateOf: '1' });
      holdSaves();
      fillAndSubmit();
      page.form.patchValue({ title: 'Später geändert' });
      await resolveLoadings();

      expect(cartService.addCart).toHaveBeenCalledOnceWith(jasmine.objectContaining({ title: 'Pizza groß', amount: 15 }));
    });

    // Codex-Implementierungsreview 2, F-003: ohne Ladedialog wird trotzdem gespeichert und die Sperre wieder aufgehoben
    // Codex-Implementierungsreview 3: ohne Ladedialog wäre das Formular während des Speicherns bearbeitbar –
    // daher nicht speichern, aufräumen und den allgemeinen Hinweis zeigen; die Eingaben bleiben.
    it('Ladedialog lässt sich nicht erzeugen: kein Request, Hinweis, Eingaben bleiben, Speichern wieder möglich', async () => {
      createPage({ duplicateOf: '1' });
      holdSaves();
      loadingCreate.and.rejectWith(new Error('overlay'));
      fillAndSubmit();
      await settle();

      expect(cartService.addCart).not.toHaveBeenCalled();
      expect(alerts.showErrorAlert).toHaveBeenCalledOnceWith('alerts.cart.add_failed.header', 'alerts.cart.add_failed.message');
      expect(page.saving).toBeFalse();
      expect(page.form.value).toEqual(jasmine.objectContaining(eingaben));
      expect(backButtonPriorities().filter(r => r.priority > 10)).toEqual([]);
      expect(navigate).not.toHaveBeenCalled();
    });

    it('Ladedialog lässt sich nicht anzeigen (Bearbeiten): Element entfernt, kein Request, Hinweis, Speichern wieder möglich', async () => {
      createPage({ id: '1' });
      holdSaves();
      answerCategories([lebensmittel, drogerie]);
      page.form.patchValue({ title: 'Pizza neu' });
      page.onSubmit();
      await resolveLoadings({ presentFails: true });
      await settle();

      expect(loadingEls[0].remove).toHaveBeenCalledTimes(1);
      expect(cartService.updateCart).not.toHaveBeenCalled();
      expect(alerts.showErrorAlert).toHaveBeenCalledOnceWith(
        'alerts.cart.update_failed.header', 'alerts.cart.update_failed.message');
      expect(page.saving).toBeFalse();
      expect(page.form.value.title).toBe('Pizza neu');
      expect(backButtonPriorities().filter(r => r.priority > 10)).toEqual([]);
    });

    it('Seite vor der Antwort verlassen: ein späterer Erfolg navigiert nicht erneut', async () => {
      createPage({ duplicateOf: '1' });
      holdSaves();
      fillAndSubmit();
      await resolveLoadings();

      page.ionViewWillLeave();
      saveResults[0](true);
      await settle();

      expect(navigate).not.toHaveBeenCalled();
    });
  });

  describe('Kategorien der eigenen Anfrage (AC 3, FA5)', () => {
    it('gültige Vorlagenkategorie bleibt erhalten, solange nur das gemeinsame Signal leer oder gruppenfremd ist', () => {
      createPage({ duplicateOf: '1' });
      sharedCategories.set([aCategory({ id: 99, name: 'Fremd', groupId: 1 })]);
      fixture.detectChanges();

      expect(page.form.value.categoryId).toBe(42);

      answerCategories([lebensmittel, drogerie]);

      expect(page.form.value.categoryId).toBe(42);
      expect(errorTexts()).toEqual([]);
    });

    it('eine nicht (mehr) vorhandene Kategorie wird erst nach dem Laden geleert, die Pflichtmeldung ist sichtbar', () => {
      createPage({ duplicateOf: '1' });

      expect(page.form.value.categoryId).toBe(42);

      answerCategories([drogerie]);

      expect(page.form.value.categoryId).toBe('');
      expect(page.categoryId!.touched).toBeTrue();
      expect(errorTexts()).toEqual(['global.errors.required']);
    });

    it('früher Submit vor dem Laden: Häkchen gesperrt, kein Request, Vorbelegung bleibt; danach speichert er einmal', async () => {
      createPage({ duplicateOf: '1' });
      sharedCategories.set([]);
      fixture.detectChanges();

      expect(checkmark().disabled).toBeTrue();
      page.onSubmit();
      await resolveLoadings();
      expect(loadingCreate).not.toHaveBeenCalled();
      expect(page.form.value.categoryId).toBe(42);
      expect(page.saving).toBeFalse();

      answerCategories([lebensmittel, drogerie]);
      expect(checkmark().disabled).toBeFalse();
      page.onSubmit();
      await resolveLoadings();

      expect(cartService.addCart).toHaveBeenCalledOnceWith(jasmine.objectContaining({
        categoryDto: { id: 42, name: 'Lebensmittel', groupId: GROUP_ID } }));
    });

    it('Submit nach einem Ladefehler: Häkchen gesperrt, kein Request, Vorbelegung bleibt', async () => {
      createPage({ duplicateOf: '1' });
      answerCategories(null);

      expect(checkmark().disabled).toBeTrue();
      page.onSubmit();
      await resolveLoadings();

      expect(loadingCreate).not.toHaveBeenCalled();
      expect(page.form.value.categoryId).toBe(42);
    });

    it('verspätete fremde Antwort auf das gemeinsame Signal ändert weder Auswahl noch Vorbelegung', async () => {
      createPage({ duplicateOf: '1' });
      answerCategories([lebensmittel, drogerie]);

      sharedCategories.set([aCategory({ id: 99, name: 'Fremd', groupId: 1 })]);
      fixture.detectChanges();
      sharedCategories.set([]);
      fixture.detectChanges();

      expect(optionTexts()).toEqual(['Lebensmittel', 'Drogerie']);
      expect(page.form.value.categoryId).toBe(42);
      page.onSubmit();
      await resolveLoadings();
      expect(cartService.addCart).toHaveBeenCalledOnceWith(jasmine.objectContaining({
        categoryDto: { id: 42, name: 'Lebensmittel', groupId: GROUP_ID } }));
    });

    it('ungültige Kategorie beim Speichern: kein Request, keine Sperre; nach Korrektur genau ein Speichern', async () => {
      createPage();
      answerCategories([lebensmittel, drogerie]);
      page.form.patchValue({ title: 'Einkauf', amount: '10', categoryId: 999 });

      page.onSubmit();
      await resolveLoadings();
      expect(loadingCreate).not.toHaveBeenCalled();
      expect(page.form.value.categoryId).toBe('');
      expect(page.saving).toBeFalse();

      page.form.patchValue({ categoryId: 43 });
      page.onSubmit();
      await resolveLoadings();

      expect(cartService.addCart).toHaveBeenCalledOnceWith(jasmine.objectContaining({
        categoryDto: { id: 43, name: 'Drogerie', groupId: GROUP_ID } }));
    });
  });

  // DIV-77 (D9): mehr als zwei Nachkommastellen werden gerundet statt abgelehnt
  describe('Betrag runden', () => {
    const amountInput = () => fixture.nativeElement.querySelector('ion-input[formcontrolname="amount"]') as HTMLElement;

    function fillAddForm(amount: unknown) {
      createPage();
      answerCategories([lebensmittel, drogerie]);
      page.form.patchValue({ title: 'Pizza', categoryId: 42, amount });
      page.form.markAsDirty();
    }

    it('rundet beim Verlassen des Feldes sichtbar und sendet den gerundeten Betrag', async () => {
      fillAddForm('65.349875');

      amountInput().dispatchEvent(new CustomEvent('ionBlur'));
      fixture.detectChanges();
      expect(page.form.value.amount).toBe('65,35');
      expect(page.amount?.valid).toBeTrue();

      page.onSubmit();
      await resolveLoadings();
      expect(cartService.addCart).toHaveBeenCalledOnceWith(jasmine.objectContaining({ amount: 65.35 }));
    });

    it('rundet vor dem Absenden auch ohne vorheriges Verlassen des Feldes (negativ: -1.005 → -1.01)', async () => {
      fillAddForm('-1.005');

      page.onSubmit();
      await resolveLoadings();

      expect(cartService.addCart).toHaveBeenCalledOnceWith(jasmine.objectContaining({ amount: -1.01 }));
    });

    it('rundet auch eine Zahl, deren Textform Exponentenschreibweise ist (0.0000001 → 0, Codex F-002)', () => {
      fillAddForm(0.0000001);

      amountInput().dispatchEvent(new CustomEvent('ionBlur'));
      fixture.detectChanges();

      expect(page.form.value.amount).toBe('0,00');
      expect(errorTexts()).not.toContain('global.errors.invalid_amount');
    });

    // Nutzer-Feedback Phase 9: einheitlich zwei Nachkommastellen wie beim Vorbelegen im Bearbeiten-Modus
    ([
      [0, '0,00'],
      [45.40349, '45,40'],
      [12, '12,00'],
    ] as [number, string][]).forEach(([eingabe, anzeige]) => {
      it(`zeigt nach dem Verlassen des Feldes ${eingabe} als „${anzeige}“`, () => {
        fillAddForm(eingabe);

        amountInput().dispatchEvent(new CustomEvent('ionBlur'));
        fixture.detectChanges();

        expect(page.form.value.amount).toBe(anzeige);
        expect(page.amount?.valid).toBeTrue();
      });
    });

    // Phase 9 (Variante 1): Textfeld wie die Ausgleichszahlung – „45.“ meldete im Zahlenfeld „Pflichtfeld“
    it('ist ein Textfeld mit Dezimaltastatur', () => {
      createPage();
      expect(amountInput().getAttribute('type')).toBe('text');
      expect(amountInput().getAttribute('inputmode')).toBe('decimal');
    });

    ([
      ['45.', '45,00'],
      ['45,', '45,00'],
      ['45,5', '45,50'],
      ['45.69', '45,69'],
      ['-12,5', '-12,50'],
    ] as [string, string][]).forEach(([eingabe, anzeige]) => {
      it(`„${eingabe}“ ist gültig und wird beim Verlassen zu „${anzeige}“`, () => {
        fillAddForm(eingabe);
        expect(page.amount?.valid).toBeTrue();

        amountInput().dispatchEvent(new CustomEvent('ionBlur'));
        fixture.detectChanges();

        expect(page.form.value.amount).toBe(anzeige);
        expect(errorTexts()).toEqual([]);
      });
    });

    it('mit Komma gespeichert: Request mit dem gerundeten Betrag', async () => {
      fillAddForm('12,345');

      page.onSubmit();
      await resolveLoadings();

      expect(cartService.addCart).toHaveBeenCalledOnceWith(jasmine.objectContaining({ amount: 12.35 }));
    });

    it('lässt einen Betrag mit höchstens zwei Nachkommastellen unverändert', async () => {
      fillAddForm('12.34');

      amountInput().dispatchEvent(new CustomEvent('ionBlur'));
      page.onSubmit();
      await resolveLoadings();

      expect(cartService.addCart).toHaveBeenCalledOnceWith(jasmine.objectContaining({ amount: 12.34 }));
    });

    it('ungültiges Format bleibt stehen und wird wie bisher abgelehnt, ohne Request', async () => {
      fillAddForm('abc');

      amountInput().dispatchEvent(new CustomEvent('ionBlur'));
      page.onSubmit();
      await resolveLoadings();

      expect(page.form.value.amount).toBe('abc');
      expect(errorTexts()).toContain('global.errors.invalid_amount');
      expect(cartService.addCart).not.toHaveBeenCalled();
    });
  });

  describe('Bestand (AC 13)', () => {
    it('ohne duplicateOf: leeres Formular wie bisher, ohne Hinweis', () => {
      createPage();
      answerCategories([lebensmittel, drogerie]);

      expect(page.isDuplicate).toBeFalse();
      expect(page.form.value).toEqual(jasmine.objectContaining({
        title: '', amount: '', description: '', categoryId: '', datePurchased: '15.06.2025',
        recurrenceType: RECURRENCE_TYPE.NONE,
      }));
      expect(fixture.nativeElement.querySelector('.duplicate-hint')).toBeNull();
    });

    it('Bearbeiten: Vorbelegung wie bisher, Speichern ruft genau einmal updateCart', async () => {
      createPage({ id: '1' });
      answerCategories([lebensmittel, drogerie]);

      expect(page.isAddMode).toBeFalse();
      expect(page.isDuplicate).toBeFalse();
      expect(page.form.value).toEqual(jasmine.objectContaining({
        id: 1, title: 'Pizza', amount: '12,50', categoryId: 42, datePurchased: '01.05.2025',
        recurrenceType: RECURRENCE_TYPE.MONTHLY,
      }));

      page.form.patchValue({ title: 'Pizza neu' });
      page.onSubmit();
      page.onSubmit();
      await resolveLoadings();

      expect(cartService.addCart).not.toHaveBeenCalled();
      expect(cartService.updateCart).toHaveBeenCalledOnceWith(jasmine.objectContaining({
        id: 1, title: 'Pizza neu', groupId: GROUP_ID, categoryDto: { id: 42, name: 'Lebensmittel', groupId: GROUP_ID },
        recurrenceType: RECURRENCE_TYPE.MONTHLY, hasActiveTemplate: true, templateUpdateSelected: false,
      }));
      expect(navigate).toHaveBeenCalledOnceWith(['domains', 'tabs', 'cartlist']);
    });
  });

  describe('Ausgleichszahlungs-Kategorie (DIV-73 Phase 4, F3; DIV-74: per Kennzeichen, auch beim Bearbeiten gesperrt)', () => {
    const ausgleich = aCategory({ id: 44, name: 'Ausgleichszahlung', groupId: GROUP_ID, settlement: true });
    const ausgleichszahlung = aCart({ id: 3, title: 'Ausgleich an Ben', amount: 20, groupId: GROUP_ID, userDto: anna,
      categoryDto: ausgleich, datePurchased: '2025-05-01', settlementId: 70 });
    const umbenannt = aCategory({ id: 45, name: 'Rückzahlungen', groupId: GROUP_ID, settlement: true });
    const namensgleich = aCategory({ id: 46, name: 'Ausgleichszahlung', groupId: GROUP_ID });

    it('Neuanlage bietet die Ausgleichszahlungs-Kategorie nicht an', () => {
      createPage();
      answerCategories([lebensmittel, ausgleich, drogerie]);

      expect(optionTexts()).toEqual(['Lebensmittel', 'Drogerie']);
    });

    it('Duplizieren bietet die Ausgleichszahlungs-Kategorie nicht an', () => {
      createPage({ duplicateOf: '1' });
      answerCategories([lebensmittel, ausgleich, drogerie]);

      expect(optionTexts()).toEqual(['Lebensmittel', 'Drogerie']);
      expect(page.form.value.categoryId).toBe(42);
    });

    it('Neuanlage mit der Ausgleichszahlungs-Kategorie (z. B. manipuliert) wird ohne Request abgelehnt', async () => {
      createPage();
      answerCategories([lebensmittel, ausgleich, drogerie]);
      page.form.patchValue({ title: 'Einkauf', amount: '10', categoryId: 44 });

      page.onSubmit();
      await resolveLoadings();

      expect(loadingCreate).not.toHaveBeenCalled();
      expect(cartService.addCart).not.toHaveBeenCalled();
      expect(page.form.value.categoryId).toBe('');
    });

    it('Bearbeiten eines normalen Einkaufs bietet die Settlement-Kategorie ebenfalls nicht an (DIV-74)', () => {
      createPage({ id: '1' });
      answerCategories([lebensmittel, ausgleich, drogerie]);

      expect(page.isAddMode).toBeFalse();
      expect(optionTexts()).toEqual(['Lebensmittel', 'Drogerie']);
    });

    it('erkennt die Settlement-Kategorie am Kennzeichen, nicht am Namen (DIV-74)', () => {
      createPage();
      answerCategories([lebensmittel, umbenannt, namensgleich]);

      expect(optionTexts()).toEqual(['Lebensmittel', 'Ausgleichszahlung']);
    });

    it('Bearbeiten einer Ausgleichszahlung über die URL führt zurück zur Liste, ohne Kategorien zu laden (DIV-74)', () => {
      createPage({ id: '3' }, [ausgleichszahlung]);

      expect(navigate).toHaveBeenCalledOnceWith(['domains', 'tabs', 'cartlist']);
      expect(categoryCallbacks.length).toBe(0);
      expect(cartService.updateCart).not.toHaveBeenCalled();
    });
  });

  // DIV-81: Kaufdatum als ISO-Tag. Erwartungen als ISO-Tag bzw. „DD.MM.YYYY“, Uhr auf lokalen Mittag – damit laufen die
  // Tests in jeder Gerätezone gleich (CI: Europe/Berlin und America/Mexico_City).
  describe('Kaufdatum als Kalendertag (DIV-81)', () => {
    const formatiert = (date: Date | null) => moment(date).format('DD.MM.YYYY');

    for (const [kaufdatum, anzeige] of [['2026-11-15', '15.11.2026'], ['2026-12-31', '31.12.2026']]) {
      it(`Bearbeiten ohne Datumsänderung: ${kaufdatum} steht als ${anzeige} im Formular und geht unverändert zurück (AC 4)`,
        async () => {
          jasmine.clock().mockDate(new Date(2027, 0, 5, 12, 0));
          const cart = aCart({ id: 11, title: 'Miete', amount: 900, groupId: GROUP_ID, userDto: anna,
            categoryDto: lebensmittel, datePurchased: kaufdatum });
          createPage({ id: '11' }, [cart]);
          answerCategories([lebensmittel]);

          expect(page.form.value.datePurchased).toBe(anzeige);

          page.form.patchValue({ amount: '950,00' });
          page.onSubmit();
          await resolveLoadings();

          expect(cartService.updateCart).toHaveBeenCalledOnceWith(jasmine.objectContaining({
            id: 11, amount: 950, datePurchased: kaufdatum,
          }));
        });
    }

    it('Neuanlage sendet den gewählten Tag als ISO-Tag', async () => {
      createPage();
      answerCategories([lebensmittel]);
      page.form.patchValue({ title: 'Brot', amount: '3,50', categoryId: 42, datePurchased: '01.06.2025' });

      page.onSubmit();
      await resolveLoadings();

      expect(cartService.addCart).toHaveBeenCalledOnceWith(jasmine.objectContaining({ datePurchased: '2025-06-01' }));
    });

    const vorschauFaelle: [string, Date, string, string][] = [
      ['Monatsmitte', new Date(2026, 10, 20, 12, 0), '15.11.2026', '15.12.2026'],
      ['Monatserster', new Date(2026, 10, 20, 12, 0), '01.11.2026', '01.12.2026'],
      ['Jahreswechsel', new Date(2027, 0, 5, 12, 0), '15.12.2026', '15.01.2027'],
    ];
    for (const [fall, heute, kaufdatum, erwartet] of vorschauFaelle) {
      it(`Vorschau monatlich (${fall}): Kaufdatum ${kaufdatum} → nächster Termin ${erwartet}, nicht der Vortag (AC 7)`, () => {
        jasmine.clock().mockDate(heute);
        createPage();
        answerCategories([lebensmittel]);

        page.form.patchValue({ datePurchased: kaufdatum, recurrenceType: RECURRENCE_TYPE.MONTHLY });
        page.recurrenceTypeChanged(RECURRENCE_TYPE.MONTHLY);

        expect(formatiert(page.nextExecutionDate)).toBe(erwartet);
      });
    }
  });

  it('maxDate und vorausgewähltes Datum sind der heutige Tag (15.06.2025 mittags)', () => {
    createPage({}, []);

    expect(page.maxDate).toBe('2025-06-15T00:00:00');
    expect(page.form.value.datePurchased).toBe('15.06.2025');
  });

  // DIV-136 (D1): Maximal- und Standarddatum = UTC-Tag der Geräteuhr, wie das Backend „heute“ prüft. Die Instants
  // unterscheiden sich vom lokalen Tag in den CI-Zonen: 23:30Z ist in Berlin schon der 16.06., 00:30Z in Mexiko-Stadt
  // noch der 15.06. – ein Rückfall auf den lokalen Tag wird so in mindestens einem CI-Lauf rot.
  for (const [instant, utcTag, anzeige] of [
    ['2025-06-15T23:30:00Z', '2025-06-15', '15.06.2025'],
    ['2025-06-16T00:30:00Z', '2025-06-16', '16.06.2025'],
  ]) {
    it(`um ${instant}: maxDate und vorausgewähltes Datum sind der UTC-Tag ${utcTag} (DIV-136)`, () => {
      jasmine.clock().mockDate(new Date(instant));
      createPage({}, []);

      expect(page.maxDate).toBe(`${utcTag}T00:00:00`);
      expect(page.dateValue).toBe(`${utcTag}T00:00:00`);
      expect(page.form.value.datePurchased).toBe(anzeige);
    });
  }

  // DIV-133 (E3, AC 4, T32): Pflichtszenario 10.4 – Gruppe mit Beginn 01.12.2026, am 20.12.2026 erstellt, nur der Owner
  describe('Gruppenbeginn als Untergrenze (DIV-133)', () => {
    /** Owner-Historie, wie sie das Backend liefert: Beginn = startDate 00:00 UTC, offen (DIV-132). */
    const ownerHistory = (startDate: string): Zeitraum[] => [
      { startDate: `${startDate}T00:00:00.000+00:00`, endDate: null, userId: anna.id, groupId: GROUP_ID },
    ] as unknown as Zeitraum[];
    // dateCreated (Erstellungstag) liegt nach dem Beginn und darf die Untergrenze nicht mehr bestimmen
    const rueckwirkend = (startDate: string) =>
      aGroup({ id: GROUP_ID, dateCreated: new Date('2026-12-20T10:00:00Z'), startDate });

    beforeEach(() => jasmine.clock().mockDate(new Date(2026, 11, 20, 12, 0)));

    it('Beginn 01.12.2026: minDate ist der 01.12., der 01.12. und 10.12. sind wählbar', () => {
      createPage({}, [], { group: rueckwirkend('2026-12-01'), history: ownerHistory('2026-12-01') });

      expect(page.minDate).toBe('2026-12-01T00:00:00');
      expect(page.isDateSelectable('2026-12-01')).toBeTrue();
      expect(page.isDateSelectable('2026-12-10')).toBeTrue();
      // der 30.11. liegt unter minDate (Picker-Sperre) und außerhalb der Mitgliedschaft
      expect('2026-11-30T00:00:00' < page.minDate).toBeTrue();
      expect(page.isDateSelectable('2026-11-30')).toBeFalse();
    });

    it('Beginn mehrere Jahre zurück (01.01.2019): minDate und Wählbarkeit ab diesem Tag', () => {
      createPage({}, [], { group: rueckwirkend('2019-01-01'), history: ownerHistory('2019-01-01') });

      expect(page.minDate).toBe('2019-01-01T00:00:00');
      expect(page.isDateSelectable('2019-01-01')).toBeTrue();
      expect(page.isDateSelectable('2018-12-31')).toBeFalse();
    });

    it('ohne startDate (gespeicherte Gruppe von vor dem Update): minDate wie bisher aus dateCreated', () => {
      createPage({}, [], { group: aGroup({ id: GROUP_ID, dateCreated: new Date(2026, 11, 20, 10, 0) }) });

      expect(page.minDate).toBe('2026-12-20T00:00:00');
    });
  });
});
