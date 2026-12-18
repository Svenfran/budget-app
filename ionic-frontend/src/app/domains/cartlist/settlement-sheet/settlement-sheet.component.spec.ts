import { signal, WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ReactiveFormsModule } from '@angular/forms';
import { IonicModule, ModalController } from '@ionic/angular';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { AuthService } from 'src/app/auth/auth.service';
import { GroupMembers } from 'src/app/groupmembers/model/groupmembers-dto';
import { GroupService } from 'src/app/service/group.service';
import { Group } from 'src/app/model/group';
import { aGroup, aLoggedInUser, aUser, REFERENCE_DAY, REFERENCE_NOON } from 'src/testing/test-data';
import { authServiceStub, provideServiceTesting } from 'src/testing/test-providers';
import { removeOverlays } from 'src/testing/overlay-cleanup';
import { ionicReady } from 'src/testing/ionic-ready';
import { Zeitraum } from '../new-edit-cart/model/gmh-zeitraum';
import { CartService } from '../service/cart.service';
import { settlementSheetModalOptions } from './settlement-sheet-options';
import { SettlementEditData } from './settlement-form';
import { SettlementDatePickerRef, SettlementSheetComponent } from './settlement-sheet.component';
import { OverviewService } from 'src/app/domains/overview/service/overview.service';
import { SpendingsOverviewUserDto } from 'src/app/domains/overview/model/spendings-overview-user-dto';
import { ScientificCurrencyPipe } from 'src/app/pipe/scientific.pipe';

describe('SettlementSheetComponent (DIV-70)', () => {
  let fixture: ComponentFixture<SettlementSheetComponent>;
  let component: SettlementSheetComponent;
  let modalCtrl: jasmine.SpyObj<ModalController>;
  let addSettlementPayment: jasmine.Spy;
  let getGroupMembers: jasmine.Spy;
  let getHistory: jasmine.Spy;
  let groupMembers: WritableSignal<GroupMembers>;
  let history: WritableSignal<Zeitraum[]>;
  let saving: WritableSignal<boolean>;
  let dirty: WritableSignal<boolean>;
  let loadUserBalances: jasmine.Spy;
  let resolveBalances: (balances: SpendingsOverviewUserDto[] | null) => void;
  let session: WritableSignal<number>;
  let activeGroupId: WritableSignal<number>;

  const MODAL_ID = 'settlement-sheet-42';
  const today = REFERENCE_DAY;
  const me = aLoggedInUser({ id: 50, name: 'Ich' });
  const owner = aUser({ userName: 'Olga' });
  const anna = aUser({ userName: 'Anna' });
  const group = aGroup({ id: 7, name: 'WG', dateCreated: new Date('2025-01-01T12:00:00Z') });
  const members = (list = [{ id: me.id, userName: 'Ich' }, anna]): GroupMembers =>
    ({ id: group.id, name: group.name, ownerId: owner.id, ownerName: owner.userName, members: list });
  const key = (suffix: string) => `domains.spendings.overlay.settlementpayment.${suffix}`;

  const el = (): HTMLElement => fixture.nativeElement;
  const button = (cls: string) => el().querySelector(`ion-button.${cls}`) as HTMLIonButtonElement | null;
  const detect = () => fixture.detectChanges();

  /** ion-datetime-Ersatz: `value` liefert erst nach `confirm()` die angeklickte Auswahl (wie Ionic mit eigenen Buttons). */
  const datetime = (shown: string | null, selected: string | null = shown) => {
    let confirmed = false;
    const confirm = jasmine.createSpy('confirm').and.callFake(async () => { confirmed = true; });
    const ref = { confirm, get value() { return confirmed ? selected : shown; } };
    return ref as unknown as SettlementDatePickerRef & { confirm: jasmine.Spy };
  };

  /** Steuerbares Ergebnis des Service-Aufrufs. */
  const pendingSave = () => {
    let settle!: (ok: boolean) => void;
    let fail!: (err: unknown) => void;
    addSettlementPayment.and.returnValue(new Promise<boolean>((resolve, reject) => { settle = resolve; fail = reject; }));
    return { settle: (ok: boolean) => settle(ok), fail: (err: unknown) => fail(err) };
  };

  const fillValid = () => {
    component.form.setValue({ amount: 25.5, memberId: anna.id, datePurchased: '2025-06-10' });
    detect();
  };

  beforeEach(() => {
    jasmine.clock().install();
    jasmine.clock().mockDate(REFERENCE_NOON);
    modalCtrl = jasmine.createSpyObj<ModalController>('ModalController', ['dismiss']);
    modalCtrl.dismiss.and.resolveTo(true);
    addSettlementPayment = jasmine.createSpy('addSettlementPayment').and.resolveTo(true);
    getGroupMembers = jasmine.createSpy('getGroupMembers');
    getHistory = jasmine.createSpy('getGroupMembershipHistoryForGroupAndUser');
    groupMembers = signal(members());
    history = signal<Zeitraum[]>([]);
    saving = signal(false);
    dirty = signal(false);
    session = signal(1);
    activeGroupId = signal(group.id);
    // Salden bleiben offen, bis ein Test sie auflöst (DIV-109): die übrigen Tests sehen nur aktuelle Mitglieder
    loadUserBalances = jasmine.createSpy('loadUserBalances').and.callFake(
      () => new Promise<SpendingsOverviewUserDto[] | null>(resolve => resolveBalances = resolve));
    TestBed.configureTestingModule({
      declarations: [SettlementSheetComponent],
      imports: [IonicModule.forRoot(), TranslateModule, ReactiveFormsModule],
      providers: [
        ...provideServiceTesting(),
        { provide: ModalController, useValue: modalCtrl },
        { provide: CartService, useValue: { addSettlementPayment } },
        { provide: AuthService, useValue: authServiceStub(me) },
        { provide: OverviewService, useValue: { loadUserBalances } },
        {
          provide: GroupService, useValue: {
            activeGroup: signal(group),
            groupsSideNav: signal([group]),
            activeGroupId,
            groupMembers,
            groupMembershipHistory: history,
            getGroupMembers,
            getGroupMembershipHistoryForGroupAndUser: getHistory,
            sessionGuard: () => { const start = session(); return () => session() === start; },
          },
        },
      ],
    });
    fixture = TestBed.createComponent(SettlementSheetComponent);
    component = fixture.componentInstance;
    component.modalId = MODAL_ID;
    component.saving = saving;
    component.dirty = dirty;
    detect();
  });

  afterEach(() => jasmine.clock().uninstall());

  // Codex F-001: Währungswechsel bei offenem Sheet (Live-Event) aktualisiert das Betrags-Label
  it('Betrags-Label folgt der aktuellen Währung der beim Öffnen festgehaltenen Gruppe', () => {
    const groupService = TestBed.inject(GroupService);
    const sideNav = groupService.groupsSideNav as WritableSignal<Group[]>;
    const activeGroup = groupService.activeGroup as WritableSignal<Group>;
    const translate = TestBed.inject(TranslateService);
    translate.setTranslation('de', { domains: { spendings: { overlay: { settlementpayment: { amount: 'Betrag in {{currency}}' } } } } }, true);
    translate.use('de');
    // gebundenes Property (Template-Bindung); das Ionic-Element selbst übernimmt Änderungen im Test nicht synchron
    const label = () => fixture.debugElement.query(By.css('ion-input.input-amount')).properties['label'];
    sideNav.set([{ ...group, currencyCode: 'EUR' }]);
    detect();
    expect(label()).toBe('Betrag in €');

    // Live-Event: Gruppenliste (und aktive Gruppe) mit neuer Währung
    sideNav.set([{ ...group, currencyCode: 'USD' }, aGroup({ id: 99, currencyCode: 'GBP' })]);
    activeGroup.set({ ...group, currencyCode: 'USD' });
    detect();
    expect(label()).toBe('Betrag in $');

    // andere aktive Gruppe (Wechsel bei offenem Sheet): Request und Label bleiben bei der festgehaltenen Gruppe
    activeGroup.set(aGroup({ id: 99, currencyCode: 'GBP' }));
    detect();
    expect(label()).toBe('Betrag in $');
  });

  it('lädt beim Öffnen Mitglieder und Mitgliedschaftshistorie der aktiven Gruppe genau einmal', () => {
    expect(getGroupMembers).toHaveBeenCalledOnceWith(7);
    expect(getHistory).toHaveBeenCalledOnceWith(group);
  });

  it('Titel, Untertitel und vorausgewähltes Datum heute (AC 1, AC 2)', () => {
    expect(el().textContent).toContain(key('title'));
    expect(el().textContent).toContain(key('subtitle'));
    expect(component.form.controls.datePurchased.value).toBe(today);
    expect(el().querySelector('.date-value')?.textContent).toContain('15.06.2025');
  });

  it('Datumsgrenzen ohne Gruppenbeginn (Gruppe von vor DIV-133): Gründungstag der Gruppe bis heute', () => {
    expect(component.minDate).toBe('2025-01-01');
    expect(component.maxDate).toBe(today);
  });

  // DIV-136 (D1): Maximal- und Standarddatum = UTC-Tag der Geräteuhr, wie das Backend „heute“ prüft. Die beiden Instants
  // unterscheiden sich vom lokalen Tag in den CI-Zonen: 23:30Z ist in Berlin schon der 16.06., 00:30Z in Mexiko-Stadt
  // noch der 15.06. – ein Rückfall auf den lokalen Tag wird so in mindestens einem CI-Lauf rot.
  describe('Maximal- und Standarddatum = UTC-Tag (DIV-136)', () => {
    const sheetAt = (instant: string) => {
      jasmine.clock().mockDate(new Date(instant));
      const other = TestBed.createComponent(SettlementSheetComponent);
      other.componentInstance.modalId = MODAL_ID;
      other.componentInstance.saving = saving;
      other.componentInstance.dirty = dirty;
      other.detectChanges();
      return other.componentInstance;
    };

    for (const [instant, utcTag] of [['2025-06-15T23:30:00Z', '2025-06-15'], ['2025-06-16T00:30:00Z', '2025-06-16']]) {
      it(`um ${instant}: maxDate und vorausgewähltes Datum ${utcTag}`, () => {
        const sheet = sheetAt(instant);

        expect(sheet.maxDate).toBe(utcTag);
        expect(sheet.form.controls.datePurchased.value).toBe(utcTag);
      });
    }
  });

  // DIV-133 (E3, AC 4): Untergrenze aus dem fachlichen Gruppenbeginn, als Kalendertag ohne Verschiebung
  describe('Gruppenbeginn als Untergrenze (DIV-133)', () => {
    /** Zweites Sheet für eine aktive Gruppe mit `startDate` (das Sheet hält die Gruppe beim Erzeugen fest). */
    const sheetFor = (startDate: string) => {
      const activeGroup = TestBed.inject(GroupService).activeGroup as WritableSignal<Group>;
      activeGroup.set({ ...group, dateCreated: new Date('2025-06-15T00:30:00Z'), startDate });
      const other = TestBed.createComponent(SettlementSheetComponent);
      other.componentInstance.modalId = MODAL_ID;
      other.componentInstance.saving = saving;
      other.componentInstance.dirty = dirty;
      other.detectChanges();
      return other.componentInstance;
    };

    it('minDate = startDate, nicht der Gründungstag', () => {
      expect(sheetFor('2025-01-01').minDate).toBe('2025-01-01');
      expect(sheetFor('2019-01-01').minDate).toBe('2019-01-01');
    });

    it('mit Owner-Historie ab Gruppenbeginn ist der Beginntag wählbar, der Vortag nicht', () => {
      const sheet = sheetFor('2025-01-01');
      // so liefert es das Backend: Owner-Mitgliedschaft ab startDate 00:00 UTC (DIV-132)
      history.set([
        { startDate: '2025-01-01T00:00:00.000+00:00', endDate: null, userId: me.id, groupId: group.id },
      ] as unknown as Zeitraum[]);

      expect(sheet.minDate).toBe('2025-01-01');
      expect(sheet.isDateEnabled('2025-01-01')).toBeTrue();
      expect(sheet.isDateEnabled('2024-12-31')).toBeFalse();
    });
  });

  it('bietet Owner und Mitglieder ohne mich mit vollem Namen an', () => {
    const options = Array.from(el().querySelectorAll('ion-select-option')).map(o => o.textContent?.trim());
    expect(options).toEqual(['Olga', 'Anna']);
  });

  it('gleichnamiges Mitglied wie ich: Option mit „(#id)“, andere ohne Zusatz (DIV-124)', () => {
    const andererIch = aUser({ userName: 'Ich' });
    groupMembers.set(members([{ id: me.id, userName: 'Ich' }, anna, andererIch]));
    detect();

    const options = Array.from(el().querySelectorAll('ion-select-option')).map(o => o.textContent?.trim());
    expect(options).toEqual(['Olga', 'Anna', `Ich (#${andererIch.id})`]);
  });

  it('gleichnamige Mitglieder: Request enthält weiterhin nur ID und Namen ohne Zusatz (DIV-124)', async () => {
    const anna2 = aUser({ userName: 'Anna' });
    groupMembers.set(members([{ id: me.id, userName: 'Ich' }, anna, anna2]));
    detect();
    const options = Array.from(el().querySelectorAll('ion-select-option')).map(o => o.textContent?.trim());
    expect(options).toEqual(['Olga', `Anna (#${anna.id})`, `Anna (#${anna2.id})`]);
    fillValid();
    component.form.patchValue({ memberId: anna2.id });

    await component.save();

    expect(addSettlementPayment.calls.mostRecent().args[0].member).toEqual({ id: anna2.id, userName: 'Anna' });
  });

  it('ohne Empfänger: Hinweis statt Formular, kein „Speichern“, Schließen über das X', () => {
    groupMembers.set(members([]));
    detect();

    expect(el().querySelector('.no-members')?.textContent).toContain(key('no_members'));
    expect(el().querySelector('.settlement-form')).toBeNull();
    expect(button('btn-save')).toBeNull();
    expect(button('btn-close')).not.toBeNull();
  });

  describe('ehemalige Mitglieder und gelöschte Nutzer (DIV-109)', () => {
    const ben = aUser({ userName: 'Ben' });
    const saldo = (userId: number, userName: string, diff: number): SpendingsOverviewUserDto =>
      ({ userId, userName, sum: 0, diff });
    const salden = () => [
      saldo(owner.id, 'Olga', 130), saldo(anna.id, 'Anna', 0), saldo(ben.id, 'Ben REMOVED', -100),
      saldo(90, 'DELETED', -30), saldo(91, 'Cleo REMOVED', 0),
    ];
    const optionTexts = () => Array.from(el().querySelectorAll('ion-select-option')).map(o => o.textContent?.trim());
    const geldbetrag = (betrag: number) => new ScientificCurrencyPipe().transform(betrag, component.currencyCode());
    const settle = async (balances: SpendingsOverviewUserDto[] | null) => {
      resolveBalances(balances);
      await fixture.whenStable();
      detect();
    };

    it('lädt beim Öffnen die Salden der festgehaltenen Gruppe genau einmal', () => {
      expect(loadUserBalances).toHaveBeenCalledOnceWith(7);
    });

    it('bietet nach den aktuellen Mitgliedern Ex-Mitglieder und gelöschte Nutzer mit Saldo ≠ 0 an, mit Marker und Saldo (AK2, AK3)', async () => {
      await settle(salden());

      expect(optionTexts()).toEqual([
        'Olga',
        'Anna',
        `Ben (${key('former_member')}) · ${geldbetrag(-100)}`,
        `global.user.deleted · ${geldbetrag(-30)}`,
      ]);
    });

    it('nur Ex-Mitglieder wählbar (Owner allein): Formular statt Hinweis „keine Mitglieder“', async () => {
      groupMembers.set(members([]));
      await settle(salden());

      expect(el().querySelector('.no-members')).toBeNull();
      expect(el().querySelector('.settlement-form')).not.toBeNull();
      expect(button('btn-save')).not.toBeNull();
    });

    it('„erhalten von“ einem Ex-Mitglied: es wird Zahler mit Anzeigenamen, ich Empfänger (AK1)', async () => {
      await settle(salden());
      component.changeDirection('received');
      component.form.setValue({ amount: 100, memberId: ben.id, datePurchased: '2025-06-10' });

      await component.save();

      expect(addSettlementPayment).toHaveBeenCalledOnceWith({
        payer: { id: ben.id, userName: 'Ben' }, amount: 100, groupId: 7, member: { id: me.id, userName: 'Ich' },
        datePurchased: '2025-06-10',
      }, { id: me.id, userName: 'Ich' });
    });

    it('Salden nicht ladbar (null): nur aktuelle Mitglieder wie bisher', async () => {
      await settle(null);

      expect(optionTexts()).toEqual(['Olga', 'Anna']);
    });

    it('Antwort nach einem Sitzungswechsel wird verworfen', async () => {
      session.set(2);
      await settle(salden());

      expect(component.balances()).toBeNull();
      expect(optionTexts()).toEqual(['Olga', 'Anna']);
    });

    it('Antwort nach einem Gruppenwechsel wird verworfen', async () => {
      activeGroupId.set(8);
      await settle(salden());

      expect(component.balances()).toBeNull();
    });

    it('Antwort nach dem Schließen des Sheets wird verworfen', async () => {
      fixture.destroy();
      resolveBalances(salden());
      await Promise.resolve();

      expect(component.balances()).toBeNull();
    });
  });

  // Nutzerwunsch (Feedback Phase 2): „Abbrechen“ doppelte das X; nur noch „Speichern“ in voller Breite
  it('Footer enthält nur „Speichern“ in voller Breite, kein „Abbrechen“', () => {
    expect(button('btn-cancel')).toBeNull();
    expect(el().querySelectorAll('.sheet-actions ion-button').length).toBe(1);
    expect(button('btn-save')!.expand).toBe('block');
  });

  describe('Validierung (AC 3–5)', () => {
    it('„Speichern“ ist ohne Betrag oder Empfänger gesperrt und ohne Wirkung', async () => {
      expect(button('btn-save')!.disabled).toBeTrue();

      component.form.patchValue({ amount: 10 });
      detect();
      expect(button('btn-save')!.disabled).toBeTrue();

      await component.save();
      expect(addSettlementPayment).not.toHaveBeenCalled();
    });

    it('ungültiger Betrag sperrt „Speichern“ und zeigt nach Bedienung den bisherigen Fehlertext', () => {
      component.form.patchValue({ amount: 'abc' as unknown as number, memberId: anna.id });
      detect();
      expect(button('btn-save')!.disabled).toBeTrue();
      expect(el().querySelector('.error-amount')).toBeNull(); // noch nicht bedient

      component.form.controls.amount.markAsTouched();
      detect();
      expect(el().querySelector('.error-amount')?.textContent).toContain('global.errors.invalid_amount');
    });

    it('Betrag 0 sperrt „Speichern“ und zeigt nach Bedienung den Hinweis „größer als 0“ (DIV-74)', async () => {
      component.form.patchValue({ amount: 0, memberId: anna.id });
      component.form.controls.amount.markAsTouched();
      detect();

      expect(button('btn-save')!.disabled).toBeTrue();
      const text = el().querySelector('.error-amount')?.textContent ?? '';
      expect(text).toContain('domains.spendings.overlay.settlementpayment.amount_positive');
      expect(text).not.toContain('global.errors.invalid_amount');

      await component.save();
      expect(addSettlementPayment).not.toHaveBeenCalled();
    });

    // Feedback Phase 2: ion-select meldet ionBlur (→ touched) schon beim Öffnen der Auswahl
    it('Öffnen der Empfänger-Auswahl zeigt noch keinen Fehler', () => {
      component.form.controls.memberId.markAsTouched();
      detect();
      expect(el().querySelector('.error-member')).toBeNull();
    });

    it('Auswahl ohne Empfänger geschlossen: „Pflichtfeld“', () => {
      el().querySelector('ion-select.select-member')!.dispatchEvent(new CustomEvent('ionDismiss'));
      detect();
      expect(el().querySelector('.error-member')?.textContent).toContain('global.errors.required');
    });

    it('Auswahl mit Empfänger geschlossen: kein Fehler', () => {
      component.form.controls.memberId.setValue(anna.id);
      el().querySelector('ion-select.select-member')!.dispatchEvent(new CustomEvent('ionDismiss'));
      detect();
      expect(el().querySelector('.error-member')).toBeNull();
    });

    it('Betragsfeld ohne Autofokus (Feedback Phase 2)', async () => {
      // erst nach dem Hydrieren: vorher ist die Ionic-Eigenschaft undefined (je nach Testreihenfolge)
      await ionicReady(el());
      expect(el().querySelector('ion-input.input-amount')!.hasAttribute('autofocus')).toBeFalse();
      expect((el().querySelector('ion-input.input-amount') as HTMLIonInputElement).autofocus).toBeFalse();
    });

    it('gültige Eingaben geben „Speichern“ frei', () => {
      fillValid();
      expect(button('btn-save')!.disabled).toBeFalse();
    });
  });

  // DIV-77 (D9): mehr als zwei Nachkommastellen werden gerundet statt abgelehnt
  describe('Betrag runden', () => {
    const blurAmount = () => {
      el().querySelector('ion-input.input-amount')!.dispatchEvent(new CustomEvent('ionBlur'));
      detect();
    };

    it('rundet beim Verlassen des Feldes sichtbar auf Cent, der Betrag ist gültig', () => {
      component.form.patchValue({ amount: 65.349875, memberId: anna.id });
      blurAmount();

      expect(component.form.controls.amount.value).toBe('65,35');
      expect(component.form.controls.amount.valid).toBeTrue();
      expect(button('btn-save')!.disabled).toBeFalse();
    });

    it('Speichern ohne vorheriges Verlassen des Feldes sendet den gerundeten Betrag', async () => {
      component.form.setValue({ amount: 65.349875, memberId: anna.id, datePurchased: '2025-06-10' });
      detect();

      await component.save();

      expect(addSettlementPayment).toHaveBeenCalledOnceWith(jasmine.objectContaining({ amount: 65.35 }), { id: me.id, userName: 'Ich' });
    });

    it('auf 0 gerundet (0.004): Hinweis „größer als 0“, kein Request', async () => {
      component.form.patchValue({ amount: 0.004, memberId: anna.id });
      component.form.controls.amount.markAsTouched();
      blurAmount();

      expect(component.form.controls.amount.value).toBe('0,00');
      expect(component.form.controls.amount.errors?.['min']).toBeDefined();
      expect(el().querySelector('.error-amount')?.textContent).toContain(key('amount_positive'));

      await component.save();
      expect(addSettlementPayment).not.toHaveBeenCalled();
    });

    it('sehr kleine Zahl (Textform „1e-7“) wird ebenfalls gerundet: 0, Hinweis „größer als 0“ (Codex F-002)', () => {
      component.form.patchValue({ amount: 0.0000001, memberId: anna.id });
      component.form.controls.amount.markAsTouched();
      blurAmount();

      expect(component.form.controls.amount.value).toBe('0,00');
      expect(el().querySelector('.error-amount')?.textContent).toContain(key('amount_positive'));
    });

    // Phase 9: Textfeld statt Zahlenfeld – „45.“ meldete im Zahlenfeld „Pflichtfeld“
    it('ist ein Textfeld mit Dezimaltastatur', () => {
      const input = el().querySelector('ion-input.input-amount')!;
      expect(input.getAttribute('type')).toBe('text');
      expect(input.getAttribute('inputmode')).toBe('decimal');
    });

    ([
      ['45.', '45,00'],
      ['45,', '45,00'],
      ['45,5', '45,50'],
      ['0,5', '0,50'],
    ] as [string, string][]).forEach(([eingabe, anzeige]) => {
      it(`„${eingabe}“ ist gültig und wird beim Verlassen zu „${anzeige}“`, () => {
        component.form.patchValue({ amount: eingabe, memberId: anna.id });
        component.form.controls.amount.markAsTouched();
        detect();
        expect(component.form.controls.amount.valid).toBeTrue();

        blurAmount();

        expect(component.form.controls.amount.value).toBe(anzeige);
        expect(el().querySelector('.error-amount')).toBeNull();
      });
    });

    it('mit Komma gespeichert: Request mit dem gerundeten Betrag als Zahl', async () => {
      component.form.setValue({ amount: '12,345', memberId: anna.id, datePurchased: '2025-06-10' });
      detect();

      await component.save();

      expect(addSettlementPayment).toHaveBeenCalledOnceWith(jasmine.objectContaining({ amount: 12.35 }), { id: me.id, userName: 'Ich' });
    });

    it('„0,004“: auf 0 gerundet, Hinweis „größer als 0“; Vorzeichen: Formatfehler', () => {
      component.form.patchValue({ amount: '0,004', memberId: anna.id });
      component.form.controls.amount.markAsTouched();
      blurAmount();
      expect(component.form.controls.amount.value).toBe('0,00');
      expect(el().querySelector('.error-amount')?.textContent).toContain(key('amount_positive'));

      component.form.patchValue({ amount: '-5' });
      blurAmount();
      expect(component.form.controls.amount.errors?.['pattern']).toBeDefined();
      expect(el().querySelector('.error-amount')?.textContent).toContain('global.errors.invalid_amount');
    });

    it('ungültiges Format bleibt stehen und meldet wie bisher den Formatfehler', () => {
      component.form.patchValue({ amount: 'abc' as unknown as number, memberId: anna.id });
      component.form.controls.amount.markAsTouched();
      blurAmount();

      expect(component.form.controls.amount.value as unknown).toBe('abc');
      expect(component.form.controls.amount.errors?.['pattern']).toBeDefined();
      expect(el().querySelector('.error-amount')?.textContent).toContain('global.errors.invalid_amount');
    });
  });

  describe('Speichern (FA3)', () => {
    it('übergibt den Request wie bisher und schließt nach Erfolg das eigene Modal mit Rolle saved (AC 6)', async () => {
      fillValid();

      await component.save();

      expect(addSettlementPayment).toHaveBeenCalledOnceWith({
        amount: 25.5, groupId: 7, member: { id: anna.id, userName: 'Anna' }, datePurchased: '2025-06-10',
      }, { id: me.id, userName: 'Ich' });
      expect(modalCtrl.dismiss).toHaveBeenCalledOnceWith(undefined, 'saved', MODAL_ID);
      expect(saving()).toBeFalse();
    });

    it('zeigt während des Speicherns den Ladezustand und sperrt Felder und Aktionen', async () => {
      fillValid();
      const request = pendingSave();

      const saved = component.save();
      detect();

      expect(saving()).toBeTrue();
      expect(component.form.disabled).toBeTrue();
      expect(el().querySelector('ion-button.btn-save ion-spinner')).not.toBeNull();
      expect(button('btn-save')!.disabled).toBeTrue();
      expect(button('btn-close')!.disabled).toBeTrue();

      request.settle(true);
      await saved;
      expect(saving()).toBeFalse();
    });

    it('verhindert mehrfaches Absenden', async () => {
      fillValid();
      const request = pendingSave();

      const first = component.save();
      await component.save();
      request.settle(true);
      await first;

      expect(addSettlementPayment).toHaveBeenCalledTimes(1);
    });

    it('Fehler: Sheet bleibt offen, Eingaben bleiben erhalten und sind wieder bearbeitbar (AC 7)', async () => {
      fillValid();
      addSettlementPayment.and.resolveTo(false);

      await component.save();
      detect();

      expect(modalCtrl.dismiss).not.toHaveBeenCalled();
      // vor dem Speichern auf zwei Nachkommastellen formatiert (D9, einheitlich mit dem Cart-Formular)
      expect(component.form.getRawValue()).toEqual({ amount: '25,50', memberId: anna.id, datePurchased: '2025-06-10' });
      expect(component.form.enabled).toBeTrue();
      expect(saving()).toBeFalse();
      expect(button('btn-save')!.disabled).toBeFalse();
    });

    it('unerwartet zurückgewiesenes Promise: wie ein Fehler, Ladezustand zurückgesetzt, Eingaben erhalten', async () => {
      fillValid();
      const request = pendingSave();
      spyOn(console, 'error');

      const saved = component.save();
      request.fail(new Error('boom'));
      await saved;

      expect(saving()).toBeFalse();
      expect(modalCtrl.dismiss).not.toHaveBeenCalled();
      // vor dem Speichern auf zwei Nachkommastellen formatiert (D9, einheitlich mit dem Cart-Formular)
      expect(component.form.getRawValue()).toEqual({ amount: '25,50', memberId: anna.id, datePurchased: '2025-06-10' });
    });

    // Codex-Review 2, F-001: simuliert eine neu geladene Liste (direktes Setzen des Signals), keine WebSocket-Sync.
    it('Empfänger fehlt nach neu geladener Liste: kein Fehler, Request mit leerem Namen, Eingaben bleiben', async () => {
      fillValid();
      groupMembers.set(members([{ id: me.id, userName: 'Ich' }]));
      detect();

      await component.save();

      expect(addSettlementPayment).toHaveBeenCalledOnceWith(jasmine.objectContaining({
        member: { id: anna.id, userName: '' },
      }), { id: me.id, userName: 'Ich' });
      expect(component.form.controls.memberId.value).toBe(anna.id);
    });
  });

  it('X schließt das eigene Modal ohne Daten', () => {
    button('btn-close')!.click();

    expect(modalCtrl.dismiss).toHaveBeenCalledOnceWith(undefined, 'cancel', MODAL_ID);
  });

  describe('Datumsauswahl', () => {
    // Geöffnete Picker hängen außerhalb der Fixture und verdeckten sonst Layout-Tests anderer Specs (DIV-80)
    afterEach(() => removeOverlays('ion-modal.settlement-date-picker'));

    const pickerModal = () => el().querySelector('ion-modal.settlement-date-picker') as HTMLIonModalElement;
    const dateItem = () => el().querySelector('ion-item.date-field') as HTMLElement;

    it('Tipp auf das Datumsfeld öffnet den Picker mit der app-weiten Picker-Klasse', () => {
      dateItem().click();
      detect();

      expect(component.openPicker()).toBeTrue();
      expect(pickerModal().isOpen).toBeTrue();
      expect(pickerModal().classList).toContain('date-picker-modal');
    });

    it('„OK“ bestätigt die Auswahl vor dem Lesen und übernimmt den neu gewählten Tag', async () => {
      component.openDatePicker();
      const picker = datetime(today, '2025-06-12T00:00:00');

      await component.pickDate(picker);
      detect();

      expect(picker.confirm).toHaveBeenCalledOnceWith(false);
      expect(component.form.controls.datePurchased.value).toBe('2025-06-12');
      expect(component.form.controls.datePurchased.dirty).toBeTrue();
      expect(component.openPicker()).toBeFalse();
      expect(el().querySelector('.date-value')?.textContent).toContain('12.06.2025');
    });

    it('„Abbrechen“ lässt das Datum unverändert; wieder geöffnet zeigt der Picker den Formularwert', () => {
      component.form.patchValue({ datePurchased: '2025-06-10' });
      component.openDatePicker();

      component.closeDatePicker();

      expect(component.openPicker()).toBeFalse();
      expect(component.form.controls.datePurchased.value).toBe('2025-06-10');
      component.openDatePicker();
      expect(component.pickerValue()).toBe('2025-06-10');
    });

    it('Picker von außen geschlossen (Backdrop/Hardware-Back): Datum unverändert, das Feld öffnet wieder', () => {
      dateItem().click();
      detect();

      pickerModal().dispatchEvent(new CustomEvent('didDismiss'));
      detect();

      expect(component.openPicker()).toBeFalse();
      expect(pickerModal().isOpen).toBeFalse();
      expect(component.form.controls.datePurchased.value).toBe(today);

      dateItem().click();
      detect();
      expect(component.openPicker()).toBeTrue();
      expect(pickerModal().isOpen).toBeTrue();
    });

    it('nur Tage der eigenen Mitgliedschaft in dieser Gruppe sind wählbar (wie bisher)', () => {
      history.set([
        { startDate: '2025-03-01', endDate: null, userId: me.id, groupId: 7 },
        { startDate: '2025-01-01', endDate: null, userId: anna.id, groupId: 7 },
      ] as unknown as Zeitraum[]);

      expect(component.isDateEnabled('2025-03-01')).toBeTrue();
      expect(component.isDateEnabled('2025-02-28')).toBeFalse();
    });
  });

  // Phase 3 (E1): „geändert“ für die Rückfrage beim Schließen
  describe('dirty', () => {
    const amountInput = () => el().querySelector('ion-input.input-amount') as HTMLIonInputElement;
    const typeAmount = (value: string) => {
      (amountInput() as unknown as { value: string }).value = value;
      amountInput().dispatchEvent(new CustomEvent('ionInput', { bubbles: true }));
      detect();
    };

    it('frisches Sheet ist unverändert (Startdatum heute setzt nichts)', () => {
      expect(dirty()).toBeFalse();
      expect(component.form.controls.datePurchased.value).toBe(today);
    });

    it('Eingabe eines Betrags macht das Sheet geändert', () => {
      typeAmount('12');

      // Textfeld (Phase 9): der Wert ist der eingegebene Text
      expect(component.form.controls.amount.value).toBe('12');
      expect(dirty()).toBeTrue();
    });

    // Regression Codex-Review 1, F-001: setValue() + markAsDirty() – valueChanges allein sähe das nicht
    it('nur das Datum über den Picker geändert: geändert, und Schließen fragt nach', async () => {
      const confirmDiscard = jasmine.createSpy('confirmDiscard').and.resolveTo(false);
      const canDismiss = settlementSheetModalOptions({ saving, dirty, confirmDiscard, dismiss: jasmine.createSpy('dismiss') }).canDismiss as
        (data?: unknown, role?: string) => Promise<boolean>;

      await component.pickDate(datetime(today, '2025-06-12T00:00:00'));

      expect(dirty()).toBeTrue();
      expect(await canDismiss(undefined, 'cancel')).toBeFalse();
      expect(confirmDiscard).toHaveBeenCalledTimes(1);
    });

    it('Picker geöffnet und abgebrochen oder von außen geschlossen: bleibt unverändert', () => {
      component.openDatePicker();
      component.closeDatePicker();
      component.openDatePicker();
      component.onPickerDismissed();

      expect(dirty()).toBeFalse();
    });

    it('Sperren und Freigeben beim Speichern ändert den Zustand nicht', async () => {
      addSettlementPayment.and.resolveTo(false);
      component.form.setValue({ amount: 10, memberId: anna.id, datePurchased: today });
      expect(dirty()).toBeFalse();

      await component.save();

      expect(dirty()).toBeFalse();
    });
  });
});

describe('SettlementSheetComponent – Edit-Modus (DIV-74)', () => {
  let fixture: ComponentFixture<SettlementSheetComponent>;
  let component: SettlementSheetComponent;
  let modalCtrl: jasmine.SpyObj<ModalController>;
  let addSettlementPayment: jasmine.Spy;
  let updateSettlementPayment: jasmine.Spy;
  let groupMembers: WritableSignal<GroupMembers>;
  let activeGroupId: WritableSignal<number>;
  let dirty: WritableSignal<boolean>;

  const MODAL_ID = 'settlement-sheet-43';
  const me = aLoggedInUser({ id: 50, name: 'Ich' });
  const ben = aUser({ userName: 'Ben' });
  const cleo = aUser({ userName: 'Cleo' });
  // gelöschter Nutzer: frische ID statt einer festen Zahl, die mit einer generierten ID (aUser) kollidieren kann
  const geloeschtId = aUser({ userName: 'DELETED' }).id;
  const group = aGroup({ id: 7, name: 'WG', dateCreated: new Date('2025-01-01T12:00:00Z') });
  const key = (suffix: string) => `domains.spendings.overlay.settlementpayment.${suffix}`;
  const members = (list: { id: number; userName: string }[]): GroupMembers =>
    ({ id: group.id, name: group.name, ownerId: me.id, ownerName: 'Ich', members: list });
  const alsZahler = (receiver = ben): SettlementEditData => ({
    id: 70, role: 'payer', payer: { id: me.id, userName: 'Ich' }, receiver, amount: 30, datePurchased: '2025-06-10',
  });
  const alsEmpfaenger = (): SettlementEditData => ({
    id: 70, role: 'receiver', payer: ben, receiver: { id: me.id, userName: 'Ich' }, amount: 30, datePurchased: '2025-06-10',
  });

  const el = (): HTMLElement => fixture.nativeElement;
  const detect = () => fixture.detectChanges();
  const optionTexts = () => Array.from(el().querySelectorAll('ion-select-option')).map(o => o.textContent?.trim());

  function create(settlement: SettlementEditData, mitglieder = [{ id: me.id, userName: 'Ich' }, ben, cleo],
                  balances: SpendingsOverviewUserDto[] | null = null) {
    modalCtrl = jasmine.createSpyObj<ModalController>('ModalController', ['dismiss']);
    modalCtrl.dismiss.and.resolveTo(true);
    addSettlementPayment = jasmine.createSpy('addSettlementPayment').and.resolveTo(true);
    updateSettlementPayment = jasmine.createSpy('updateSettlementPayment').and.resolveTo(true);
    groupMembers = signal(members(mitglieder));
    activeGroupId = signal(group.id);
    const session = signal(1);
    dirty = signal(false);
    TestBed.configureTestingModule({
      declarations: [SettlementSheetComponent],
      imports: [IonicModule.forRoot(), TranslateModule, ReactiveFormsModule],
      providers: [
        ...provideServiceTesting(),
        { provide: ModalController, useValue: modalCtrl },
        { provide: CartService, useValue: { addSettlementPayment, updateSettlementPayment } },
        { provide: AuthService, useValue: authServiceStub(me) },
        { provide: OverviewService, useValue: { loadUserBalances: jasmine.createSpy('loadUserBalances').and.resolveTo(balances) } },
        {
          provide: GroupService, useValue: {
            activeGroup: signal(group),
            groupsSideNav: signal([group]),
            activeGroupId,
            groupMembers,
            groupMembershipHistory: signal<Zeitraum[]>([]),
            getGroupMembers: jasmine.createSpy('getGroupMembers'),
            getGroupMembershipHistoryForGroupAndUser: jasmine.createSpy('getHistory'),
            sessionGuard: () => { const start = session(); return () => session() === start; },
          },
        },
      ],
    });
    fixture = TestBed.createComponent(SettlementSheetComponent);
    component = fixture.componentInstance;
    component.modalId = MODAL_ID;
    component.saving = signal(false);
    component.dirty = dirty;
    component.settlement = settlement;
    detect();
  }

  beforeEach(() => {
    jasmine.clock().install();
    jasmine.clock().mockDate(REFERENCE_NOON);
  });

  afterEach(() => jasmine.clock().uninstall());

  it('Zahler: Titel „bearbeiten“, vorbelegt mit Betrag, Empfänger und Datum, nicht dirty', () => {
    create(alsZahler());

    expect(el().querySelector('h2')?.textContent).toContain(key('title_edit'));
    expect(el().querySelector('.sheet-subtitle')?.textContent).toContain(key('subtitle_edit'));
    expect(component.form.getRawValue()).toEqual({ amount: '30,00', memberId: ben.id, datePurchased: '2025-06-10' });
    expect(component.memberId.enabled).toBeTrue();
    expect(dirty()).toBeFalse();
  });

  it('Zahler kann den Empfänger wechseln; save() ruft Update mit Settlement-Id und neuem Empfänger', async () => {
    create(alsZahler());
    component.form.patchValue({ memberId: cleo.id, amount: 45 });
    detect();

    await component.save();

    expect(addSettlementPayment).not.toHaveBeenCalled();
    expect(updateSettlementPayment).toHaveBeenCalledTimes(1);
    const [dto, gruppe, , settlement] = updateSettlementPayment.calls.mostRecent().args;
    expect(dto).toEqual({ id: 70, amount: 45, groupId: 7, member: { id: cleo.id, userName: 'Cleo' }, datePurchased: '2025-06-10' });
    expect(gruppe).toEqual(group);
    // Rolle und Zahler für den Mitgliedschafts-Hinweis (DIV-110)
    expect(settlement).toEqual(jasmine.objectContaining({ role: 'payer', payer: { id: me.id, userName: 'Ich' } }));
    expect(modalCtrl.dismiss).toHaveBeenCalledOnceWith(undefined, 'saved', MODAL_ID);
  });

  it('Empfänger: Zahler als fester Text, keine Empfänger-Auswahl; Request trägt sich selbst als Empfänger', async () => {
    create(alsEmpfaenger());

    expect(el().querySelector('ion-select.select-member')).toBeNull();
    expect(el().querySelector('.payer-name')?.textContent).toContain('Ben');
    expect(component.memberId.disabled).toBeTrue();

    component.form.patchValue({ amount: 20 });
    await component.save();

    expect(updateSettlementPayment.calls.mostRecent().args[0].member.id).toBe(me.id);
    expect(updateSettlementPayment.calls.mostRecent().args[3]).toEqual(jasmine.objectContaining({ role: 'receiver', payer: ben }));
    expect(component.memberId.disabled).toBeTrue();
  });

  it('Formular und „Speichern“ auch ohne aktuell auswählbare Gegenpartei (Gegenpartei hat die Gruppe verlassen)', () => {
    create(alsEmpfaenger(), []);

    expect(el().querySelector('.settlement-form')).not.toBeNull();
    expect(el().querySelector('ion-button.btn-save')).not.toBeNull();
    expect(el().querySelector('.no-members')).toBeNull();
  });

  it('Zahler: ausgetretener bisheriger Empfänger steht in der Auswahl und bleibt gewählt', () => {
    const ausgetreten = aUser({ userName: 'Dora' });
    create(alsZahler(ausgetreten), [{ id: me.id, userName: 'Ich' }, ben]);

    expect(optionTexts()).toEqual(['Ben', 'Dora']);
    expect(component.form.getRawValue().memberId).toBe(ausgetreten.id);
  });

  // DIV-109: Saldo 0 bzw. Salden nicht geladen – der gelöschte Empfänger kommt nur aus dem Cart (Name „DELETED“)
  [
    { fall: 'Saldo 0', balances: [{ userId: geloeschtId, userName: 'DELETED', sum: 0, diff: 0 }] },
    { fall: 'Salden nicht ladbar', balances: null },
  ].forEach(({ fall, balances }) => {
    it(`Zahler: gelöschter bisheriger Empfänger (${fall}) steht als Label in der Auswahl, nicht als „DELETED“`, async () => {
      create(alsZahler({ id: geloeschtId, userName: 'DELETED' }), [{ id: me.id, userName: 'Ich' }, ben], balances);
      await fixture.whenStable();
      detect();

      expect(optionTexts()).toEqual(['Ben', 'global.user.deleted']);
      expect(component.form.getRawValue().memberId).toBe(geloeschtId);
    });
  });

  it('Zahler: bisheriger Empfänger nur über editRecipients (Salden nicht ladbar) und gleichnamiges Mitglied → beide mit „(#id)“ (DIV-124)', async () => {
    const dora = aUser({ userName: 'Dora' });
    const doraNeu = aUser({ userName: 'Dora' });
    create(alsZahler(dora), [{ id: me.id, userName: 'Ich' }, ben, doraNeu], null);
    await fixture.whenStable();
    detect();

    expect(optionTexts()).toEqual(['Ben', `Dora (#${doraNeu.id})`, `Dora (#${dora.id})`]);
    expect(component.form.getRawValue().memberId).toBe(dora.id);
  });

  it('Empfänger: ehemaliger fester Zahler mit gleichem Namen wie ein Mitglied → Zahlertext mit „(#id)“ (DIV-124)', () => {
    const benAlt = aUser({ userName: 'Ben' });
    create({ ...alsEmpfaenger(), payer: benAlt });

    expect(el().querySelector('.payer-name')?.textContent?.trim()).toBe(`Ben (#${benAlt.id})`);
  });

  it('Empfänger: gelöschter Zahler als fester Text mit Label, nicht „DELETED“ (DIV-109)', () => {
    create({ ...alsEmpfaenger(), payer: { id: geloeschtId, userName: 'DELETED' } });

    expect(el().querySelector('.payer-name')?.textContent?.trim()).toBe('global.user.deleted');
  });

  it('Zahler: Empfänger auf ein Ex-Mitglied mit Saldo wechseln (R7, DIV-109)', async () => {
    const dora = aUser({ userName: 'Dora' });
    create(alsZahler(), [{ id: me.id, userName: 'Ich' }, ben],
      [{ userId: dora.id, userName: 'Dora REMOVED', sum: 0, diff: 40 }]);
    await fixture.whenStable();
    detect();
    component.form.patchValue({ memberId: dora.id });

    await component.save();

    expect(updateSettlementPayment.calls.mostRecent().args[0].member).toEqual({ id: dora.id, userName: 'Dora' });
  });

  it('isCurrent des Updates wird nach Gruppenwechsel false', async () => {
    create(alsZahler());
    await component.save();
    const isCurrent = updateSettlementPayment.calls.mostRecent().args[2] as () => boolean;

    expect(isCurrent()).toBeTrue();
    activeGroupId.set(8);
    expect(isCurrent()).toBeFalse();
  });

  it('bleibt bei false vom Service mit den Eingaben offen', async () => {
    create(alsZahler());
    updateSettlementPayment.and.resolveTo(false);
    component.form.patchValue({ amount: 99 });

    await component.save();

    expect(modalCtrl.dismiss).not.toHaveBeenCalled();
    expect(component.form.getRawValue().amount).toBe('99,00');
  });
});

describe('SettlementSheetComponent – Richtungsumschalter (DIV-74, Phase 5)', () => {
  let fixture: ComponentFixture<SettlementSheetComponent>;
  let component: SettlementSheetComponent;
  let addSettlementPayment: jasmine.Spy;
  let dirty: WritableSignal<boolean>;

  const me = aLoggedInUser({ id: 50, name: 'Ich' });
  const ben = aUser({ userName: 'Ben' });
  const group = aGroup({ id: 7, name: 'WG', dateCreated: new Date('2025-01-01T12:00:00Z') });
  const key = (suffix: string) => `domains.spendings.overlay.settlementpayment.${suffix}`;
  const el = (): HTMLElement => fixture.nativeElement;
  const segment = () => el().querySelector('ion-segment.direction-segment') as HTMLIonSegmentElement | null;

  function create(settlement?: SettlementEditData) {
    addSettlementPayment = jasmine.createSpy('addSettlementPayment').and.resolveTo(true);
    dirty = signal(false);
    const modalCtrl = jasmine.createSpyObj<ModalController>('ModalController', ['dismiss']);
    modalCtrl.dismiss.and.resolveTo(true);
    TestBed.configureTestingModule({
      declarations: [SettlementSheetComponent],
      imports: [IonicModule.forRoot(), TranslateModule, ReactiveFormsModule],
      providers: [
        ...provideServiceTesting(),
        { provide: ModalController, useValue: modalCtrl },
        { provide: CartService, useValue: { addSettlementPayment, updateSettlementPayment: jasmine.createSpy().and.resolveTo(true) } },
        { provide: AuthService, useValue: authServiceStub(me) },
        { provide: OverviewService, useValue: { loadUserBalances: jasmine.createSpy('loadUserBalances').and.resolveTo(null) } },
        {
          provide: GroupService, useValue: {
            activeGroup: signal(group),
            groupsSideNav: signal([group]),
            activeGroupId: signal(group.id),
            groupMembers: signal<GroupMembers>({ id: group.id, name: group.name, ownerId: me.id, ownerName: 'Ich',
              members: [{ id: me.id, userName: 'Ich' }, ben] }),
            groupMembershipHistory: signal<Zeitraum[]>([]),
            getGroupMembers: jasmine.createSpy('getGroupMembers'),
            getGroupMembershipHistoryForGroupAndUser: jasmine.createSpy('getHistory'),
            sessionGuard: () => () => true,
          },
        },
      ],
    });
    fixture = TestBed.createComponent(SettlementSheetComponent);
    component = fixture.componentInstance;
    component.modalId = 'settlement-sheet-44';
    component.saving = signal(false);
    component.dirty = dirty;
    component.settlement = settlement;
    fixture.detectChanges();
  }

  beforeEach(() => {
    jasmine.clock().install();
    jasmine.clock().mockDate(REFERENCE_NOON);
  });

  afterEach(() => jasmine.clock().uninstall());

  it('Anlegen: Umschalter sichtbar, Standard „Ich habe gezahlt an“, Platzhalter „An Mitglied“', () => {
    create();

    expect(segment()).not.toBeNull();
    expect(segment()!.disabled).toBeFalse();
    expect(component.direction()).toBe('paid');
    expect(el().querySelector('.direction-paid')?.textContent).toContain(key('direction_paid'));
    expect(el().querySelector('.direction-received')?.textContent).toContain(key('direction_received'));
    expect(component.memberPlaceholderKey()).toBe(key('placeholder_member'));
  });

  it('„Ich habe erhalten von“: Gegenpartei wird Zahler, ich Empfänger; der Wechsel gilt als Eingabe', async () => {
    create();
    component.changeDirection('received');
    component.form.setValue({ amount: 25, memberId: ben.id, datePurchased: '2025-06-10' });
    fixture.detectChanges();

    expect(dirty()).toBeTrue();
    expect(component.memberPlaceholderKey()).toBe(key('placeholder_member_from'));

    await component.save();

    expect(addSettlementPayment).toHaveBeenCalledOnceWith({
      payer: { id: ben.id, userName: 'Ben' }, amount: 25, groupId: 7, member: { id: me.id, userName: 'Ich' },
      datePurchased: '2025-06-10',
    }, { id: me.id, userName: 'Ich' });
  });

  it('„Ich habe gezahlt an“ sendet wie bisher keinen Zahler', async () => {
    create();
    component.changeDirection('received');
    component.changeDirection('paid');
    component.form.setValue({ amount: 25, memberId: ben.id, datePurchased: '2025-06-10' });

    await component.save();

    expect(addSettlementPayment.calls.mostRecent().args[0].payer).toBeUndefined();
    expect(addSettlementPayment.calls.mostRecent().args[0].member.id).toBe(ben.id);
  });

  it('Edit-Modus: Richtung aus der Rolle, Umschalter gesperrt und ohne Wirkung', () => {
    create({ id: 70, role: 'receiver', payer: ben, receiver: { id: me.id, userName: 'Ich' }, amount: 30,
      datePurchased: '2025-06-10' });

    expect(component.direction()).toBe('received');
    expect(segment()!.disabled).toBeTrue();
    component.changeDirection('paid');
    expect(component.direction()).toBe('received');
    expect(dirty()).toBeFalse();
  });
});
