import { computed, signal, WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ReactiveFormsModule } from '@angular/forms';
import { AlertController, IonicModule, IonInput, ModalController } from '@ionic/angular';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { BehaviorSubject } from 'rxjs';
import { AuthService } from 'src/app/auth/auth.service';
import { User } from 'src/app/auth/user';
import { Init } from 'src/app/constants/default-values';
import { GroupMembers } from 'src/app/groupmembers/model/groupmembers-dto';
import { LoadOptions } from 'src/app/model/load-options';
import { GroupService } from 'src/app/service/group.service';
import { ionicReady } from 'src/testing/ionic-ready';
import { aGroupOverview, aLoggedInUser, aUser, REFERENCE_NOON } from 'src/testing/test-data';
import { alertServiceSpy, authServiceStub, provideServiceTesting } from 'src/testing/test-providers';
import { GROUP_GONE_ROLE } from '../group-sheet-roles';
import { GroupOverview } from '../model/group-overview';
import { INVITATION_TICK_MS, MEMBERS_SHEET_LEFT_ROLE, MembersSheetComponent, MembersSheetView } from './members-sheet.component';
import { OverviewService } from 'src/app/domains/overview/service/overview.service';
import { ScientificCurrencyPipe } from 'src/app/pipe/scientific.pipe';
import { AlertService } from 'src/app/service/alert.service';
import { GroupInvitationService, InvitationRequestOptions } from 'src/app/service/group-invitation.service';
import { ShareService } from 'src/app/service/share.service';
import { GroupInvitationDto } from '../model/group-invitation-dto';
import de from 'src/assets/i18n/de.json';
import es from 'src/assets/i18n/es.json';

/** Offener Request an den GroupInvitationService-Fake (DIV-126). */
interface InvitationCall {
  kind: 'get' | 'create' | 'revoke';
  groupId: number;
  options: InvitationRequestOptions;
  resolve: (result: unknown) => void;
}

describe('MembersSheetComponent (DIV-80)', () => {
  let modalCtrl: jasmine.SpyObj<ModalController>;
  let alertRole: string;
  let alertCreate: jasmine.Spy;
  let groupMembers: WritableSignal<GroupMembers>;
  let overview: WritableSignal<GroupOverview[]>;
  let session: BehaviorSubject<User | null>;
  let loads: { groupId: number; options: LoadOptions; resolve: (ok: boolean) => void }[];
  let changeGroupOwner: jasmine.Spy;
  let removeMemberFromGroup: jasmine.Spy;
  let addMemberToGroup: jasmine.Spy;
  let loadUserBalances: jasmine.Spy;
  let alerts: jasmine.SpyObj<AlertService>;
  /** Anmelde-Sitzung wie GroupService.session(): ein Wechsel macht ältere sessionGuards ungültig (DIV-126). */
  let sessionNo: number;
  /** Offene Requests an den GroupInvitationService-Fake (DIV-126), Antwort per `reply`. */
  let invitationCalls: InvitationCall[];
  let shareService: jasmine.SpyObj<ShareService>;

  const MODAL_ID = 'members-sheet-3';
  const anna = aLoggedInUser({ name: 'Anna' });
  const ben = aUser({ userName: 'Ben' });
  const cleo = aUser({ userName: 'Cleo' });
  const WG = 7;
  const URLAUB = 8;
  const wgMembers = (overrides: Partial<GroupMembers> = {}): GroupMembers =>
    ({ id: WG, name: 'WG', ownerId: anna.id, ownerName: 'Anna', members: [ben, cleo], ...overrides });

  /** Antwort auf einen Ladeaufruf wie GroupService: übernimmt nur, solange `isCurrent()` gilt. */
  const answer = (index: number, members: GroupMembers) => {
    const load = loads[index];
    if (load.options.isCurrent?.() ?? true) {
      groupMembers.set(members);
      load.resolve(true);
    } else {
      load.resolve(false);
    }
  };
  const fail = (index: number) => {
    const load = loads[index];
    if (load.options.isCurrent?.() ?? true) groupMembers.set(Init.DEFAULT_GROUP_MEMBERS);
    load.resolve(false);
  };
  const settle = () => new Promise(resolve => setTimeout(resolve));

  function create(groupId = WG, groupName = 'WG', view: MembersSheetView = 'list') {
    const fixture = TestBed.createComponent(MembersSheetComponent);
    const component = fixture.componentInstance;
    Object.assign(component, { modalId: MODAL_ID, groupId, groupName, saving: signal(false), view: signal(view) });
    fixture.detectChanges();
    return { fixture, component, el: fixture.nativeElement as HTMLElement };
  }
  async function loaded(members = wgMembers(), groupId = WG) {
    const sheet = create(groupId);
    answer(loads.length - 1, members);
    await settle();
    sheet.fixture.detectChanges();
    return sheet;
  }
  const names = (el: HTMLElement) => Array.from(el.querySelectorAll('.member-name')).map(n => n.textContent!.trim());
  const menuButtons = (el: HTMLElement) => el.querySelectorAll('.member-menu-button').length;

  beforeEach(() => {
    modalCtrl = jasmine.createSpyObj<ModalController>('ModalController', ['dismiss']);
    modalCtrl.dismiss.and.resolveTo(true);
    alertRole = 'confirm';
    alertCreate = jasmine.createSpy('create').and.callFake(async () => ({
      present: jasmine.createSpy('present').and.resolveTo(),
      onDidDismiss: () => Promise.resolve({ role: alertRole }),
    }));
    groupMembers = signal(Init.DEFAULT_GROUP_MEMBERS);
    overview = signal<GroupOverview[]>([aGroupOverview({ id: WG, name: 'WG' }), aGroupOverview({ id: URLAUB, name: 'Urlaub' })]);
    session = new BehaviorSubject<User | null>(anna);
    loads = [];
    changeGroupOwner = jasmine.createSpy('changeGroupOwner').and.resolveTo(true);
    removeMemberFromGroup = jasmine.createSpy('removeMemberFromGroup').and.resolveTo(true);
    addMemberToGroup = jasmine.createSpy('addMemberToGroup').and.resolveTo({ ok: true });
    // Ohne offenen Saldo bleibt der bisherige Bestätigungs-Alert (DIV-109)
    loadUserBalances = jasmine.createSpy('loadUserBalances').and.resolveTo([]);
    alerts = alertServiceSpy();
    sessionNo = 1;
    invitationCalls = [];
    shareService = jasmine.createSpyObj<ShareService>('ShareService', ['copy', 'share']);
    shareService.copy.and.resolveTo(true);
    shareService.share.and.resolveTo('shared');
    const invitationRequest = (kind: InvitationCall['kind']) =>
      (groupId: number, options: InvitationRequestOptions = {}) =>
        new Promise(resolve => invitationCalls.push({ kind, groupId, options, resolve }));
    const auth = authServiceStub(null);
    (Object.getOwnPropertyDescriptor(auth, 'user')!.get as jasmine.Spy).and.returnValue(session);
    TestBed.configureTestingModule({
      declarations: [MembersSheetComponent],
      imports: [IonicModule.forRoot(), TranslateModule, ReactiveFormsModule],
      providers: [
        ...provideServiceTesting(),
        { provide: ModalController, useValue: modalCtrl },
        { provide: AlertController, useValue: { create: alertCreate } },
        { provide: AuthService, useValue: auth },
        { provide: OverviewService, useValue: { loadUserBalances } },
        { provide: AlertService, useValue: alerts },
        { provide: ShareService, useValue: shareService },
        {
          provide: GroupInvitationService, useValue: {
            getActiveInvitation: jasmine.createSpy('getActiveInvitation').and.callFake(invitationRequest('get')),
            createInvitation: jasmine.createSpy('createInvitation').and.callFake(invitationRequest('create')),
            revokeInvitation: jasmine.createSpy('revokeInvitation').and.callFake(invitationRequest('revoke')),
          },
        },
        {
          provide: GroupService, useValue: {
            groupMembers,
            groupMembersWithOwner: computed(() =>
              [{ id: groupMembers().ownerId, userName: groupMembers().ownerName }, ...groupMembers().members]),
            groupOverviewList: overview,
            // DIV-126: invalidierbar wie GroupService.sessionGuard (Sitzungswechsel per `sessionNo++`)
            sessionGuard: () => { const started = sessionNo; return () => sessionNo === started; },
            getGroupMembers: jasmine.createSpy('getGroupMembers').and.callFake((groupId: number, options: LoadOptions) =>
              new Promise<boolean>(resolve => loads.push({ groupId, options, resolve }))),
            changeGroupOwner, removeMemberFromGroup, addMemberToGroup,
          },
        },
      ],
    });
  });

  describe('Laden', () => {
    it('lädt die Mitglieder der Gruppe und zeigt den Admin zuerst mit Kennzeichnung (AC 5, 6)', async () => {
      const { el } = await loaded();

      expect(loads.map(l => l.groupId)).toEqual([WG]);
      expect(names(el)).toEqual(['Anna', 'Ben', 'Cleo']);
      const badges = Array.from(el.querySelectorAll('.member-row')).map(row => !!row.querySelector('.admin-badge'));
      expect(badges).toEqual([true, false, false]);
      expect(el.querySelector('.admin-badge')!.textContent!.trim()).toBe('groups.members_sheet.admin_badge');
    });

    it('zeigt Mitglieder einer vorher geöffneten Gruppe nicht: Ladezustand ohne Zeilen und Aktionen (Codex F-003)', () => {
      groupMembers.set(wgMembers());

      const { el } = create(URLAUB, 'Urlaub');

      expect(el.querySelector('ion-spinner')).not.toBeNull();
      expect(names(el)).toEqual([]);
      expect(menuButtons(el)).toBe(0);
      expect(el.querySelector('.btn-add-member')).toBeNull();
    });

    it('Antwort eines geschlossenen Sheets überschreibt die Liste eines neueren nicht (Codex F-003)', async () => {
      const a = create(WG);
      a.fixture.destroy();
      const b = create(URLAUB, 'Urlaub');
      const urlaubMembers = wgMembers({ id: URLAUB, name: 'Urlaub', members: [cleo] });

      answer(1, urlaubMembers);
      answer(0, wgMembers());
      await settle();
      b.fixture.detectChanges();

      expect(groupMembers()).toBe(urlaubMembers);
      expect(names(b.el)).toEqual(['Anna', 'Cleo']);
    });

    it('Ladefehler: Spinner endet, Meldung mit „Erneut versuchen“, keine Mitglieder und Aktionen (Codex F-005)', async () => {
      groupMembers.set(wgMembers({ id: URLAUB }));
      const { fixture, el } = create(WG);

      fail(0);
      await settle();
      fixture.detectChanges();

      expect(el.querySelector('ion-spinner')).toBeNull();
      expect(el.querySelector('.load-error p')!.textContent!.trim()).toBe('groups.members_sheet.load_error');
      expect(names(el)).toEqual([]);
      expect(menuButtons(el)).toBe(0);

      (el.querySelector('.btn-retry') as HTMLElement).click();
      fixture.detectChanges();
      expect(el.querySelector('ion-spinner')).not.toBeNull();
      expect(loads.length).toBe(2);

      answer(1, wgMembers());
      await settle();
      fixture.detectChanges();
      expect(names(el)).toEqual(['Anna', 'Ben', 'Cleo']);
      expect(el.querySelector('.load-error')).toBeNull();
    });

    it('lädt bei Logout nicht und nach dem Schließen bei einem Login nicht mehr (Abo endet, wie DIV-60)', () => {
      const { fixture } = create();
      session.next(null);
      expect(loads.length).toBe(1);

      fixture.destroy();
      session.next(aLoggedInUser());
      expect(loads.length).toBe(1);
    });
  });

  describe('Rechte und Aktionen', () => {
    it('Admin: Button „Mitglied hinzufügen“ und ⋮ bei allen außer der Admin-Zeile (AC 7, 8)', async () => {
      const { el } = await loaded();

      expect(el.querySelector('.btn-add-member')).not.toBeNull();
      const withMenu = Array.from(el.querySelectorAll('.member-row')).map(row => !!row.querySelector('.member-menu-button'));
      expect(withMenu).toEqual([false, true, true]);
    });

    it('Mitglied: kein „Mitglied hinzufügen“, ⋮ nur in der eigenen Zeile', async () => {
      session.next(aLoggedInUser({ id: ben.id, name: 'Ben' }));
      const { el } = await loaded();

      expect(el.querySelector('.btn-add-member')).toBeNull();
      const withMenu = Array.from(el.querySelectorAll('.member-row')).map(row => !!row.querySelector('.member-menu-button'));
      expect(withMenu).toEqual([false, true, false]);
    });

    it('„Zum Admin machen“ erst nach Bestätigung; danach hat der Ex-Admin keine Aktionen mehr (E1, AC 8)', async () => {
      const translate = spyOn(TestBed.inject(TranslateService), 'instant').and.callThrough();
      const { fixture, component, el } = await loaded();

      alertRole = 'cancel';
      await component.makeAdmin(ben);
      expect(changeGroupOwner).not.toHaveBeenCalled();

      alertRole = 'confirm';
      changeGroupOwner.and.callFake(async () => {
        groupMembers.set(wgMembers({ ownerId: ben.id, ownerName: 'Ben', members: [{ id: anna.id, userName: 'Anna' }, cleo] }));
        return true;
      });
      await component.makeAdmin(ben);
      fixture.detectChanges();

      expect(translate).toHaveBeenCalledWith('alerts.group.change_owner.message', { memberName: 'Ben', group: 'WG' });
      expect(changeGroupOwner).toHaveBeenCalledOnceWith({ newOwner: { id: ben.id, userName: 'Ben' }, groupId: WG });
      expect(names(el)).toEqual(['Ben', 'Anna', 'Cleo']);
      expect(menuButtons(el)).toBe(1); // nur noch die eigene Zeile (Austritt)
      expect(el.querySelector('.btn-add-member')).toBeNull();
    });

    it('gleichnamige Mitglieder: Liste und Dialoge mit „(#id)“, Requests unverändert mit ID und Namen (DIV-124)', async () => {
      const translate = spyOn(TestBed.inject(TranslateService), 'instant').and.callThrough();
      const ben2 = aUser({ userName: 'Ben' });
      const { component, el } = await loaded(wgMembers({ members: [ben, ben2, cleo] }));
      const rowTexts = Array.from(el.querySelectorAll('.member-name-row')).map(row => row.textContent!.trim());

      expect(rowTexts).toEqual(['Anna', `Ben (#${ben.id})`, `Ben (#${ben2.id})`, 'Cleo']);
      expect(names(el)).toEqual(['Anna', 'Ben', 'Ben', 'Cleo']);

      alertRole = 'confirm';
      await component.makeAdmin(ben2);
      await component.removeMember(ben);

      expect(translate).toHaveBeenCalledWith('alerts.group.change_owner.message',
        { memberName: `Ben (#${ben2.id})`, group: 'WG' });
      expect(changeGroupOwner).toHaveBeenCalledOnceWith({ newOwner: { id: ben2.id, userName: 'Ben' }, groupId: WG });
      expect(translate).toHaveBeenCalledWith('alerts.group.remove_member.message',
        { memberName: `Ben (#${ben.id})`, group: 'WG' });
      expect(removeMemberFromGroup).toHaveBeenCalledOnceWith({ id: WG, name: 'WG', member: ben });
    });

    it('„Mitglied entfernen“ nach dem bisherigen Bestätigungs-Alert; das Sheet bleibt offen (AC 7)', async () => {
      const translate = spyOn(TestBed.inject(TranslateService), 'instant').and.callThrough();
      const { component } = await loaded();

      alertRole = 'cancel';
      await component.removeMember(cleo);
      expect(removeMemberFromGroup).not.toHaveBeenCalled();

      alertRole = 'confirm';
      await component.removeMember(cleo);

      expect(translate).toHaveBeenCalledWith('alerts.group.remove_member.message', { memberName: 'Cleo', group: 'WG' });
      expect(removeMemberFromGroup).toHaveBeenCalledOnceWith({ id: WG, name: 'WG', member: cleo });
      expect(modalCtrl.dismiss).not.toHaveBeenCalled();
    });

    it('eigener Austritt schließt das Sheet nach Erfolg, bei Fehler bleibt es offen', async () => {
      session.next(aLoggedInUser({ id: ben.id, name: 'Ben' }));
      const { component } = await loaded();

      removeMemberFromGroup.and.resolveTo(false);
      await component.removeMember(ben);
      expect(modalCtrl.dismiss).not.toHaveBeenCalled();

      removeMemberFromGroup.and.resolveTo(true);
      await component.removeMember(ben);
      expect(modalCtrl.dismiss).toHaveBeenCalledOnceWith(undefined, MEMBERS_SHEET_LEFT_ROLE, MODAL_ID);
    });

    it('Live-Event: neue Mitglieder erscheinen in der offenen Liste (E5)', async () => {
      const { fixture, el } = await loaded();

      groupMembers.set(wgMembers({ members: [ben, cleo, aUser({ userName: 'Dora' })] }));
      fixture.detectChanges();

      expect(names(el)).toEqual(['Anna', 'Ben', 'Cleo', 'Dora']);
    });
  });

  // DIV-126 Zusatzphase: Sperre ab dem Tipp wie beim Deaktivieren der Einladung (revokePending)
  describe('Doppeltipp-Schutz „Zum Admin machen“ / „Mitglied entfernen“', () => {
    /** Alert, dessen Erstellung und Schließen der Test steuert. */
    function controlledAlert() {
      let created!: (alert: unknown) => void;
      let dismissed!: (value: { role: string }) => void;
      const alert = {
        present: jasmine.createSpy('present').and.resolveTo(),
        remove: jasmine.createSpy('remove'),
        dismiss: jasmine.createSpy('dismiss').and.callFake(async () => { dismissed({ role: 'backdrop' }); return true; }),
        onDidDismiss: () => new Promise<{ role: string }>(resolve => dismissed = resolve),
      };
      alertCreate.and.returnValue(new Promise(resolve => created = resolve));
      return { create: () => created(alert), close: (role: string) => dismissed({ role }) };
    }

    it('„Zum Admin machen“: zweiter Tipp während Alert-Erstellung, offenem Alert und Request → ein Alert, ein Request', async () => {
      let done!: (ok: boolean) => void;
      changeGroupOwner.and.returnValue(new Promise(resolve => done = resolve));
      const { component } = await loaded();
      const dialog = controlledAlert();

      const first = component.makeAdmin(ben);
      expect(component.memberActionPending()).toBeTrue();
      await component.makeAdmin(cleo);
      dialog.create();
      await settle();
      await component.makeAdmin(cleo);
      expect(alertCreate).toHaveBeenCalledTimes(1);

      dialog.close('confirm');
      await settle();
      await component.makeAdmin(cleo);
      done(true);
      await first;

      expect(alertCreate).toHaveBeenCalledTimes(1);
      expect(changeGroupOwner).toHaveBeenCalledOnceWith({ newOwner: { id: ben.id, userName: ben.userName }, groupId: WG });
      expect(component.memberActionPending()).toBeFalse();
    });

    it('„Mitglied entfernen“: zweiter Tipp nach der Saldo-Abfrage, während der Alert noch erzeugt wird → ein Alert, ein Request', async () => {
      const { component } = await loaded();
      const dialog = controlledAlert();

      const first = component.removeMember(cleo);
      await settle(); // Saldo geladen, `saving` wieder false, Alert in Erstellung
      expect(component.saving()).toBeFalse();
      await component.removeMember(ben);
      dialog.create();
      await settle();
      await component.removeMember(ben);
      dialog.close('confirm');
      await first;

      expect(loadUserBalances).toHaveBeenCalledTimes(1);
      expect(alertCreate).toHaveBeenCalledTimes(1);
      expect(removeMemberFromGroup).toHaveBeenCalledTimes(1);
      expect(removeMemberFromGroup.calls.mostRecent().args[0].member).toEqual(cleo);
    });

    it('während der Bestätigung: ⋮ und Einladungsaktionen gesperrt, kein zweiter Dialog; Schließen bleibt möglich', async () => {
      const { fixture, component, el } = await loaded();
      invitationCalls.filter(c => c.kind === 'get').pop()!.resolve({ status: 'ok', invitation: null });
      await settle();
      const dialog = controlledAlert();

      const pending = component.makeAdmin(ben);
      fixture.detectChanges();
      expect((el.querySelector('.member-menu-button') as HTMLIonButtonElement).disabled).toBeTrue();
      expect((el.querySelector('.btn-invite') as HTMLIonButtonElement).disabled).toBeTrue();
      expect((el.querySelector('.btn-close') as HTMLIonButtonElement).disabled).toBeFalse();
      await component.revokeInvitation();
      await component.removeMember(cleo);
      expect(loadUserBalances).not.toHaveBeenCalled();

      dialog.create();
      await settle();
      dialog.close('cancel');
      await pending;
      fixture.detectChanges();

      expect(alertCreate).toHaveBeenCalledTimes(1);
      expect(changeGroupOwner).not.toHaveBeenCalled();
      expect(component.memberActionPending()).toBeFalse();
      expect((el.querySelector('.member-menu-button') as HTMLIonButtonElement).disabled).toBeFalse();
    });

    it('während „Einladung deaktivieren“ bestätigt wird: keine Mitglieder-Aktion', async () => {
      const { component } = await loaded();
      component.revokePending.set(true);

      await component.makeAdmin(ben);
      await component.removeMember(cleo);

      expect(alertCreate).not.toHaveBeenCalled();
      expect(loadUserBalances).not.toHaveBeenCalled();
    });

    it('Abbruch bzw. Fehler geben die Sperre frei', async () => {
      const { component } = await loaded();
      alertRole = 'cancel';
      await component.removeMember(cleo);
      expect(component.memberActionPending()).toBeFalse();

      alertRole = 'confirm';
      changeGroupOwner.and.rejectWith(new Error('boom'));
      spyOn(console, 'error');
      await component.makeAdmin(ben);
      expect(component.memberActionPending()).toBeFalse();
      expect(component.saving()).toBeFalse();
    });
  });

  describe('Warnung bei offenem Saldo (DIV-109, AK5)', () => {
    const saldo = (userId: number, diff: number) => ({ userId, userName: 'x', sum: 0, diff });
    const betrag = (diff: number) =>
      new ScientificCurrencyPipe().transform(diff, overview().find(group => group.id === WG)!.currencyCode);

    it('Entfernen eines Mitglieds mit offenem Saldo: Alert nennt den Saldo, Entfernen bleibt möglich', async () => {
      const translate = spyOn(TestBed.inject(TranslateService), 'instant').and.callThrough();
      loadUserBalances.and.resolveTo([saldo(anna.id, 100), saldo(cleo.id, -100)]);
      const { component } = await loaded();

      await component.removeMember(cleo);

      expect(loadUserBalances).toHaveBeenCalledOnceWith(WG);
      expect(translate).toHaveBeenCalledWith('alerts.group.remove_member_open_balance.message',
        { memberName: 'Cleo', group: 'WG', balance: betrag(-100) });
      expect(removeMemberFromGroup).toHaveBeenCalledOnceWith({ id: WG, name: 'WG', member: cleo });
    });

    it('eigener Austritt mit offenem Saldo: eigener Text, Austritt bleibt möglich', async () => {
      const translate = spyOn(TestBed.inject(TranslateService), 'instant').and.callThrough();
      session.next(aLoggedInUser({ id: ben.id, name: 'Ben' }));
      loadUserBalances.and.resolveTo([saldo(ben.id, 25.5)]);
      const { component } = await loaded();

      await component.removeMember(ben);

      expect(translate).toHaveBeenCalledWith('alerts.group.leave_open_balance.message',
        { memberName: 'Ben', group: 'WG', balance: betrag(25.5) });
      expect(modalCtrl.dismiss).toHaveBeenCalledOnceWith(undefined, MEMBERS_SHEET_LEFT_ROLE, MODAL_ID);
    });

    [
      { fall: 'Saldo 0', balances: [saldo(cleo.id, 0)] },
      { fall: 'Saldo rundet auf 0 Cent', balances: [saldo(cleo.id, 0.004)] },
      { fall: 'Mitglied fehlt in den Salden', balances: [saldo(ben.id, 50)] },
      { fall: 'Salden nicht ladbar', balances: null },
    ].forEach(({ fall, balances }) => {
      it(`${fall}: bisheriger Alert ohne Saldo`, async () => {
        const translate = spyOn(TestBed.inject(TranslateService), 'instant').and.callThrough();
        loadUserBalances.and.resolveTo(balances);
        const { component } = await loaded();

        await component.removeMember(cleo);

        expect(translate).toHaveBeenCalledWith('alerts.group.remove_member.message', { memberName: 'Cleo', group: 'WG' });
        expect(translate).not.toHaveBeenCalledWith('alerts.group.remove_member_open_balance.message', jasmine.anything());
      });
    });

    it('sperrt während der Saldo-Abfrage: zweites Auslösen ohne zweiten Alert', async () => {
      let resolve!: (balances: unknown) => void;
      loadUserBalances.and.returnValue(new Promise(r => resolve = r));
      const { component } = await loaded();

      const first = component.removeMember(cleo);
      expect(component.saving()).toBeTrue();
      await component.removeMember(cleo);
      resolve([saldo(cleo.id, -10)]);
      await first;

      expect(loadUserBalances).toHaveBeenCalledTimes(1);
      expect(alertCreate).toHaveBeenCalledTimes(1);
      expect(component.saving()).toBeFalse();
    });

    it('Sheet schließt während der Saldo-Abfrage: kein Alert, nichts entfernt', async () => {
      let resolve!: (balances: unknown) => void;
      loadUserBalances.and.returnValue(new Promise(r => resolve = r));
      const { fixture, component } = await loaded();

      const pending = component.removeMember(cleo);
      overview.set([]);
      fixture.detectChanges();
      resolve([saldo(cleo.id, -10)]);
      await pending;

      expect(alertCreate).not.toHaveBeenCalled();
      expect(removeMemberFromGroup).not.toHaveBeenCalled();
    });
  });

  describe('Mitglied hinzufügen (selbes Sheet)', () => {
    it('wechselt im selben Sheet zur Eingabe und mit „Abbrechen“ zurück, ohne neues Modal (AC 9, 10, 11)', async () => {
      const { fixture, component, el } = await loaded();

      (el.querySelector('.btn-add-member') as HTMLElement).click();
      fixture.detectChanges();
      expect(component.view()).toBe('add');
      expect(el.querySelector('h2')!.textContent!.trim()).toBe('groups.members_sheet.add_title');
      expect(el.querySelector('.member-email-input')).not.toBeNull();
      expect(el.querySelector('.member-list')).toBeNull();

      (el.querySelector('.btn-cancel') as HTMLElement).click();
      fixture.detectChanges();
      expect(component.view()).toBe('list');
      expect(names(el)).toEqual(['Anna', 'Ben', 'Cleo']);
      expect(addMemberToGroup).not.toHaveBeenCalled();
      expect(modalCtrl.dismiss).not.toHaveBeenCalled();
    });

    it('fokussiert beim Wechsel in die Eingabe wirklich das E-Mail-Feld – auch beim zweiten Mal', async () => {
      const { fixture, component, el } = await loaded();
      const nativeInput = async () => {
        fixture.detectChanges();
        const input = el.querySelector('ion-input.member-email-input') as HTMLIonInputElement;
        await ionicReady(el);
        // das Sheet fokussiert einen Frame nach dem Rendern; zwei Frames warten
        for (let i = 0; i < 2; i++) await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve)));
        return input.getInputElement();
      };

      component.openAdd();
      const input = await nativeInput();
      expect(document.activeElement).toBe(input);

      component.cancelAdd();
      fixture.detectChanges();
      (document.activeElement as HTMLElement | null)?.blur();
      component.openAdd();
      const second = await nativeInput();
      expect(document.activeElement).toBe(second);
    });

    it('ungültige E-Mail: Feldfehler, kein Request (A4)', async () => {
      const { fixture, component, el } = await loaded();
      component.openAdd();
      component.email.setValue('kein-mail');

      await component.submitAdd();
      fixture.detectChanges();

      expect(addMemberToGroup).not.toHaveBeenCalled();
      expect(el.querySelector('.error-email')!.textContent!.trim()).toBe('groups.members_sheet.email_invalid');
      expect(component.view()).toBe('add');
    });

    it('Erfolg: getrimmte E-Mail gesendet, zurück zur Liste (AC 11)', async () => {
      const { component } = await loaded();
      component.openAdd();
      component.email.setValue('  dora@example.com ');

      await component.submitAdd();

      expect(addMemberToGroup).toHaveBeenCalledOnceWith({ id: WG, name: 'WG', newMemberEmail: 'dora@example.com' });
      expect(component.view()).toBe('list');
      expect(component.saving()).toBeFalse();
    });

    it('Server-Fehler: Meldung unter dem Feld, Eingabe bleibt; neue Eingabe blendet sie aus (E6)', async () => {
      const { fixture, component, el } = await loaded();
      addMemberToGroup.and.resolveTo({ ok: false, errorKey: 'alerts.group.add_member.error_message_service.message_already_member' });
      component.openAdd();
      component.email.setValue('ben@example.com');

      await component.submitAdd();
      fixture.detectChanges();

      expect(component.view()).toBe('add');
      expect(component.email.value).toBe('ben@example.com');
      expect(el.querySelector('.error-email')!.textContent!.trim())
        .toBe('alerts.group.add_member.error_message_service.message_already_member');

      component.onEmailInput();
      fixture.detectChanges();
      expect(el.querySelector('.error-email')).toBeNull();
    });

    it('sperrt während des Requests einen zweiten Versuch', async () => {
      let resolve!: (r: { ok: true }) => void;
      addMemberToGroup.and.returnValue(new Promise(r => resolve = r));
      const { component } = await loaded();
      component.openAdd();
      component.email.setValue('dora@example.com');

      const first = component.submitAdd();
      expect(component.saving()).toBeTrue();
      await component.submitAdd();
      resolve({ ok: true });
      await first;

      expect(addMemberToGroup).toHaveBeenCalledTimes(1);
    });
  });

  describe('Personen einladen (DIV-126)', () => {
    const FUTURE = '2999-01-01T00:00:00Z';
    const invitation = (overrides: Partial<GroupInvitationDto> = {}): GroupInvitationDto =>
      ({ code: 'K7MX-9P4R', createdAt: '2025-06-15T10:00:00Z', expiresAt: FUTURE, ...overrides });
    const staleFor = (kind: InvitationCall['kind']) => kind === 'revoke' ? 'stale' : { status: 'stale' };
    const calls = (kind: InvitationCall['kind']) => invitationCalls.filter(call => call.kind === kind);
    const last = (kind: InvitationCall['kind']) => calls(kind)[calls(kind).length - 1];
    /** Antwort wie der echte Service: prüft `isCurrent` beim Eintreffen, sonst `stale`. */
    async function reply(call: InvitationCall, result: unknown, fixture?: ComponentFixture<MembersSheetComponent>) {
      call.resolve(call.options.isCurrent?.() === false ? staleFor(call.kind) : result);
      await settle();
      fixture?.detectChanges();
    }
    const ok = (inv: GroupInvitationDto | null) => ({ status: 'ok', invitation: inv });
    const failed = { status: 'error' };
    const toastKeys = () => alerts.showToast.calls.allArgs().map(args => args[0]);
    /** Admin-Sheet, Mitglieder geladen, Einladungsstatus beantwortet (`undefined` = Status-GET offen lassen). */
    async function adminSheet(status?: GroupInvitationDto | null) {
      const sheet = await loaded();
      if (status !== undefined) await reply(last('get'), ok(status), sheet.fixture);
      return sheet;
    }
    /**
     * Einladungsansicht geöffnet, frisches GET mit `status` beantwortet. Seit DIV-127 (Zusatzphase 6) lädt das Öffnen nur
     * mit bestätigter gültiger Einladung den Status (sonst POST). `null` heißt daher: Die Liste kannte eine Einladung, das
     * Neuladen liefert keine mehr – der verbliebene Zustand „keine aktive Einladung“ mit „Einladung erstellen“.
     */
    async function inviteView(status: GroupInvitationDto | null) {
      const sheet = await adminSheet(status ?? invitation());
      sheet.component.openInvite();
      await reply(last('get'), ok(status), sheet.fixture);
      return sheet;
    }
    /** Alert, dessen Erstellung, Anzeige und Schließen der Test steuert. */
    function controlledAlert() {
      let created!: (alert: unknown) => void;
      let dismissed!: (value: { role: string }) => void;
      const alert = {
        present: jasmine.createSpy('present').and.resolveTo(),
        remove: jasmine.createSpy('remove'),
        dismiss: jasmine.createSpy('dismiss').and.callFake(async () => { dismissed({ role: 'backdrop' }); return true; }),
        onDidDismiss: () => new Promise<{ role: string }>(resolve => dismissed = resolve),
      };
      alertCreate.and.returnValue(new Promise(resolve => created = resolve));
      return { alert, create: () => created(alert), close: (role: string) => dismissed({ role }) };
    }
    const text = (el: HTMLElement, sel: string) => el.querySelector(sel)?.textContent?.trim();

    describe('Liste (AK1)', () => {
      it('Admin: „Personen einladen“ als Hauptaktion über „Mitglied hinzufügen“ (Outline), Status wird geladen', async () => {
        const { el } = await adminSheet();

        const invite = el.querySelector('.btn-invite') as HTMLElement;
        const add = el.querySelector('.btn-add-member') as HTMLElement;
        expect(text(el, '.btn-invite')).toBe('groups.members_sheet.btn_invite');
        expect(invite.getAttribute('fill')).toBeNull();
        expect(add.getAttribute('fill')).toBe('outline');
        expect(invite.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(calls('get').map(call => call.groupId)).toEqual([WG]);
      });

      it('Mitglied: kein „Personen einladen“, kein Statusabschnitt, kein Einladungs-Request', async () => {
        session.next(aLoggedInUser({ id: ben.id, name: 'Ben' }));
        const { el } = await loaded();

        expect(el.querySelector('.btn-invite')).toBeNull();
        expect(el.querySelector('.invitation-section')).toBeNull();
        expect(invitationCalls).toEqual([]);
      });

      it('aktive Einladung: Abschnitt mit Code und Restgültigkeit; Tipp öffnet die Einladungsansicht und lädt neu', async () => {
        const { fixture, component, el } = await adminSheet(invitation());

        expect(text(el, '.invitation-section ion-list-header')).toBe('groups.members_sheet.section_invitation');
        expect(text(el, '.invitation-status-code')).toBe('K7MX-9P4R');
        expect(text(el, '.invitation-status-validity')).toBe('groups.invitation.validity.days');

        (el.querySelector('.invitation-status') as HTMLElement).click();
        fixture.detectChanges();
        expect(component.view()).toBe('invite');
        expect(calls('get').length).toBe(2);
        // bestätigter Stand bleibt während des Neuladens sichtbar (kein Spinner)
        expect(text(el, '.invite-code')).toBe('K7MX-9P4R');
        expect(el.querySelector('.invite-body ion-spinner')).toBeNull();
      });

      it('keine aktive Einladung (204): kein Abschnitt', async () => {
        const { el } = await adminSheet(null);
        expect(el.querySelector('.invitation-section')).toBeNull();
      });

      it('Statusfehler: dezenter Hinweis mit „Erneut versuchen“, Liste bleibt bedienbar', async () => {
        const { fixture, el } = await adminSheet();
        await reply(last('get'), failed, fixture);

        await ionicReady(el); // ion-label liefert textContent erst nach der Hydrierung
        expect(text(el, '.invitation-status-error-text')).toBe('groups.members_sheet.invitation_status_error');
        expect(names(el)).toEqual(['Anna', 'Ben', 'Cleo']);
        (el.querySelector('.invitation-status-error') as HTMLElement).click();
        expect(calls('get').length).toBe(2);
        await reply(last('get'), ok(invitation()), fixture);
        expect(el.querySelector('.invitation-status-error')).toBeNull();
        expect(text(el, '.invitation-status-code')).toBe('K7MX-9P4R');
      });

      it('Statusfehler-Kachel: aria-label nennt Fehler und Aktion; gesperrt, solange eine Einladungsaktion läuft', async () => {
        const { fixture, component, el } = await adminSheet();
        await reply(last('get'), failed, fixture);
        const tile = el.querySelector('.invitation-status-error') as HTMLIonItemElement;
        await ionicReady(el);

        const label = tile.getAttribute('aria-label') ?? tile.shadowRoot?.querySelector('button')?.getAttribute('aria-label');
        expect(label).toBe('groups.members_sheet.invitation_status_error groups.members_sheet.btn_retry');
        component.saving.set(true);
        fixture.detectChanges();
        expect(tile.disabled).toBeTrue();
        component.loadInvitation();
        expect(calls('get').length).toBe(1);
        component.saving.set(false);
      });
    });

    describe('Einladungsansicht (AK2, AK4, AK6)', () => {
      it('wechselt im selben Sheet: Kopf „Personen einladen“ mit Gruppenname, kein neues Modal; Spinner bis zur Antwort', async () => {
        const { fixture, component, el } = await adminSheet();
        component.openInvite();
        fixture.detectChanges();

        expect(component.view()).toBe('invite');
        expect(text(el, 'h2')).toBe('groups.invitation.title');
        expect(text(el, '.sheet-subtitle')).toBe('WG');
        expect(el.querySelector('.invite-body ion-spinner')).not.toBeNull();
        expect(el.querySelector('.member-list')).toBeNull();
        expect(modalCtrl.dismiss).not.toHaveBeenCalled();

        // Status noch unbekannt: Das Öffnen erstellt direkt (DIV-127, Zusatzphase 6)
        await reply(last('create'), ok(invitation()), fixture);
        expect(el.querySelector('.invite-body ion-spinner')).toBeNull();
        expect(text(el, '.invite-code')).toBe('K7MX-9P4R');
      });

      // DIV-127, Zusatzphase 6: kein Zwischenschritt „Einladung erstellen“
      describe('direkt zum Code', () => {
        it('keine aktive Einladung: Öffnen erstellt sofort – Spinner statt „Einladung erstellen“, danach Code', async () => {
          const { fixture, component, el } = await adminSheet(null);

          component.openInvite();
          fixture.detectChanges();
          expect(calls('create').map(call => call.groupId)).toEqual([WG]);
          expect(calls('get').length).withContext('kein zusätzliches Status-GET').toBe(1);
          expect(component.saving()).toBeTrue();
          expect(el.querySelector('.invite-body ion-spinner')).not.toBeNull();
          expect(el.querySelector('.btn-create-invitation')).toBeNull();
          expect(el.querySelector('.invite-intro')).toBeNull();

          await reply(last('create'), ok(invitation()), fixture);
          expect(component.saving()).toBeFalse();
          expect(text(el, '.invite-code')).toBe('K7MX-9P4R');
          expect(el.querySelector('.btn-share-invitation')).not.toBeNull();
          expect(toastKeys()).toEqual([]);
        });

        it('gültige Einladung bekannt: Öffnen lädt nur den Status neu, kein POST', async () => {
          const { component } = await adminSheet(invitation());

          component.openInvite();
          expect(calls('get').length).toBe(2);
          expect(calls('create')).toEqual([]);
        });

        it('bekannte Einladung inzwischen abgelaufen: Öffnen erstellt neu (POST ersetzt sie)', async () => {
          const { fixture, component, el } = await adminSheet(invitation({ expiresAt: '2000-01-01T00:00:00Z' }));

          component.openInvite();
          expect(calls('create').length).toBe(1);
          await reply(last('create'), ok(invitation({ code: 'ABCD-EFGH' })), fixture);
          expect(text(el, '.invite-code')).toBe('ABCD-EFGH');
        });

        it('Status-GET der Liste läuft noch: Öffnen erstellt; das ältere GET (204) überschreibt den Code nicht', async () => {
          const { fixture, component, el } = await adminSheet();
          const olderGet = last('get');

          component.openInvite();
          await reply(last('create'), ok(invitation()), fixture);
          await reply(olderGet, ok(null), fixture);

          expect(text(el, '.invite-code')).toBe('K7MX-9P4R');
        });

        it('Statusfehler in der Liste: Öffnen erstellt trotzdem direkt', async () => {
          const { fixture, component } = await adminSheet();
          await reply(last('get'), failed, fixture);

          component.openInvite();
          expect(calls('create').length).toBe(1);
          expect(calls('get').length).toBe(1);
          await reply(last('create'), ok(invitation()), fixture);
        });

        it('Erstellen beim Öffnen fehlgeschlagen: „Erneut versuchen“ ohne Toast; erneuter Versuch erstellt', async () => {
          const { fixture, component, el } = await adminSheet(null);
          component.openInvite();
          await reply(last('create'), failed, fixture);

          expect(component.invitationState()).toBe('error');
          expect(text(el, '.invite-body .load-error p')).toBe('groups.invitation.load_error');
          expect(el.querySelector('.invite-body ion-spinner')).toBeNull();
          expect(toastKeys()).toEqual([]);

          (el.querySelector('.btn-retry-invite') as HTMLElement).click();
          expect(calls('create').length).toBe(2);
          expect(calls('get').length).withContext('Retry erstellt, lädt nicht nur').toBe(1);
          await reply(last('create'), ok(invitation()), fixture);
          expect(text(el, '.invite-code')).toBe('K7MX-9P4R');
        });

        it('Doppeltipp auf „Personen einladen“: ein POST', async () => {
          const { fixture, component } = await adminSheet(null);

          component.openInvite();
          component.openInvite();
          expect(calls('create').length).toBe(1);
          await reply(last('create'), ok(invitation()), fixture);
        });

        it('Schließen während des POST beim Öffnen: spätere Antwort ohne Wirkung und ohne Toast', async () => {
          const { component, fixture } = await adminSheet(null);
          component.openInvite();
          fixture.destroy();
          await reply(last('create'), ok(invitation()));

          expect(component.invitation()).toBeNull();
          expect(toastKeys()).toEqual([]);
        });
      });

      it('aktive Einladung: Code, Restgültigkeit, Hinweis, „Einladung deaktivieren“ – keine QR-/Link-Option', async () => {
        const { el } = await inviteView(invitation());

        expect(text(el, '.invite-intro')).toBe('groups.invitation.intro_active');
        expect(text(el, '.invite-code-label')).toBe('groups.invitation.code_label');
        expect(text(el, '.invite-code')).toBe('K7MX-9P4R');
        expect(text(el, '.invite-validity span')).toBe('groups.invitation.validity.days');
        expect(text(el, '.invite-hint span')).toBe('groups.invitation.hint');
        expect(el.querySelector('.btn-revoke-invitation')).not.toBeNull();
        expect(el.querySelector('.btn-create-invitation')).toBeNull();
        expect(el.querySelector('a, [href], img, canvas, [class*="qr"]')).toBeNull();
        expect(el.textContent).not.toContain('http');
      });

      it('Neuladen liefert keine aktive Einladung mehr: Hinweis und „Einladung erstellen“ als Ausweg; Erfolg zeigt den Code', async () => {
        const { fixture, component, el } = await inviteView(null);

        expect(text(el, '.invite-intro')).toBe('groups.invitation.intro_none');
        expect(text(el, '.invite-hint span')).toBe('groups.invitation.hint');
        expect(el.querySelector('.btn-revoke-invitation')).toBeNull();

        (el.querySelector('.btn-create-invitation') as HTMLElement).click();
        expect(calls('create').map(call => call.groupId)).toEqual([WG]);
        expect(component.saving()).toBeTrue();
        await reply(last('create'), ok(invitation()), fixture);

        expect(component.saving()).toBeFalse();
        expect(text(el, '.invite-code')).toBe('K7MX-9P4R');
        expect(toastKeys()).toEqual([]);
      });

      it('Erstellen fehlgeschlagen: Toast, Zustand „keine aktive Einladung“ bleibt', async () => {
        const { fixture, component, el } = await inviteView(null);

        const creating = component.createInvitation();
        await reply(last('create'), failed, fixture);
        await creating;

        expect(toastKeys()).toEqual(['groups.invitation.create_error']);
        expect(text(el, '.invite-intro')).toBe('groups.invitation.intro_none');
        expect(el.querySelector('.btn-create-invitation')).not.toBeNull();
        expect(component.invitationState()).toBe('loaded');
      });

      it('Doppeltipp auf „Einladung erstellen“: ein Request', async () => {
        const { fixture, component } = await inviteView(null);

        component.createInvitation();
        component.createInvitation();
        expect(calls('create').length).toBe(1);
        await reply(last('create'), ok(invitation()), fixture);
      });

      it('Neuladen beim Öffnen fehlgeschlagen: bestätigte Einladung bleibt sichtbar, kein „Erneut versuchen“', async () => {
        const { fixture, component, el } = await adminSheet(invitation());
        component.openInvite();
        await reply(last('get'), failed, fixture);

        expect(text(el, '.invite-code')).toBe('K7MX-9P4R');
        expect(el.querySelector('.btn-retry-invite')).toBeNull();
      });
    });

    describe('Kopieren und Teilen (AK2, AK6)', () => {
      it('Kopieren: nur der Code in die Zwischenablage, Toast „Code kopiert“; Fehler → copy_error', async () => {
        const { el } = await inviteView(invitation());
        const button = el.querySelector('.btn-copy-code') as HTMLElement;
        // Ionic überträgt aria-label vom Host auf den inneren nativen Button
        const label = button.getAttribute('aria-label') ?? button.shadowRoot?.querySelector('button')?.getAttribute('aria-label');
        expect(label).toBe('groups.invitation.btn_copy');

        button.click();
        await settle();
        expect(shareService.copy).toHaveBeenCalledOnceWith('K7MX-9P4R');
        expect(toastKeys()).toEqual(['groups.invitation.copied']);

        shareService.copy.and.resolveTo(false);
        button.click();
        await settle();
        expect(toastKeys()).toEqual(['groups.invitation.copied', 'groups.invitation.copy_error']);
      });

      it('Teilen: Titel und Text mit Gruppe, Code und Restgültigkeit (E6), kein Link; Fallback = nur der Code', async () => {
        const translate = spyOn(TestBed.inject(TranslateService), 'instant').and.callThrough();
        const { el } = await inviteView(invitation());

        (el.querySelector('.btn-share-invitation') as HTMLElement).click();
        await settle();

        expect(translate).toHaveBeenCalledWith('groups.invitation.share_title', { group: 'WG' });
        expect(translate).toHaveBeenCalledWith('groups.invitation.share_text',
          { group: 'WG', code: 'K7MX-9P4R', validity: 'groups.invitation.validity.days' });
        expect(translate).toHaveBeenCalledWith('groups.invitation.validity.days', jasmine.objectContaining({ count: jasmine.any(Number) }));
        const request = shareService.share.calls.mostRecent().args[0];
        expect(request).toEqual({
          title: 'groups.invitation.share_title', text: 'groups.invitation.share_text',
          dialogTitle: 'groups.invitation.share_dialog_title', fallbackCopyText: 'K7MX-9P4R',
        });
        expect(JSON.stringify(request)).not.toContain('http');
        expect(toastKeys()).toEqual([]);
      });

      it('Ergebnisse: abgebrochen → kein Toast, kopiert (kein Teilen möglich) → „Code kopiert“, Fehler → share_error', async () => {
        const { component } = await inviteView(invitation());

        shareService.share.and.resolveTo('cancelled');
        await component.shareInvitation();
        expect(toastKeys()).toEqual([]);

        shareService.share.and.resolveTo('copied');
        await component.shareInvitation();
        shareService.share.and.resolveTo('error');
        await component.shareInvitation();
        expect(toastKeys()).toEqual(['groups.invitation.copied', 'groups.invitation.share_error']);
      });

      it('zweiter Tipp, während der Teilen-Dialog offen ist: kein zweiter Aufruf; das Sheet bleibt schließbar', async () => {
        let done!: (outcome: 'shared') => void;
        shareService.share.and.returnValue(new Promise(resolve => done = resolve));
        const { fixture, component, el } = await inviteView(invitation());

        const first = component.shareInvitation();
        await component.shareInvitation();
        fixture.detectChanges();
        expect(shareService.share).toHaveBeenCalledTimes(1);
        expect((el.querySelector('.btn-share-invitation') as HTMLIonButtonElement).disabled).toBeTrue();
        expect(component.saving()).toBeFalse();

        done('shared');
        await first;
        expect(component.sharing()).toBeFalse();
      });

      it('Ergebnis erst nach Schließen oder Sitzungswechsel: kein Toast (Codex-Review 2, optional)', async () => {
        let shared!: (outcome: 'copied' | 'error') => void;
        let copied!: (ok: boolean) => void;

        const a = await inviteView(invitation());
        shareService.share.and.returnValue(new Promise(resolve => shared = resolve));
        const sharing = a.component.shareInvitation();
        a.fixture.destroy();
        shared('copied');
        await sharing;

        const b = await inviteView(invitation());
        shareService.share.and.returnValue(new Promise(resolve => shared = resolve));
        const sharing2 = b.component.shareInvitation();
        sessionNo++;
        shared('error');
        await sharing2;

        const c = await inviteView(invitation());
        shareService.copy.and.returnValue(new Promise(resolve => copied = resolve));
        const copying = c.component.copyCode();
        c.fixture.destroy();
        copied(false);
        await copying;

        expect(toastKeys()).toEqual([]);
      });

      it('abgelaufene Einladung: weder Kopieren noch Teilen', async () => {
        const { el } = await inviteView(invitation({ expiresAt: '2000-01-01T00:00:00Z' }));
        expect(el.querySelector('.btn-copy-code')).toBeNull();
        expect(el.querySelector('.btn-share-invitation')).toBeNull();
      });
    });

    describe('Deaktivieren (AK3)', () => {
      it('erst nach Bestätigung; Abbruch sendet nichts; Erfolg führt zurück zur Mitgliederliste ohne Einladung', async () => {
        const translate = spyOn(TestBed.inject(TranslateService), 'instant').and.callThrough();
        const { fixture, component, el } = await inviteView(invitation());

        alertRole = 'cancel';
        await component.revokeInvitation();
        expect(calls('revoke')).toEqual([]);
        expect(component.revokePending()).toBeFalse();

        alertRole = 'confirm';
        const revoking = component.revokeInvitation();
        await settle();
        expect(translate).toHaveBeenCalledWith('alerts.group.revoke_invitation.message', { group: 'WG' });
        expect(calls('revoke').map(call => call.groupId)).toEqual([WG]);
        await reply(last('revoke'), 'ok', fixture);
        await revoking;

        // DIV-127, Zusatzphase 6: zurück zur Liste, Statuszeile weg; erneutes „Personen einladen“ erstellt einen neuen Code
        expect(component.view()).toBe('list');
        expect(component.invitation()).toBeNull();
        expect(el.querySelector('.member-list')).not.toBeNull();
        expect(el.querySelector('.invitation-section')).toBeNull();
        expect(el.querySelector('.btn-invite')).not.toBeNull();
        expect(toastKeys()).toEqual([]);

        component.openInvite();
        expect(calls('create').length).toBe(1);
        await reply(last('create'), ok(invitation({ code: 'ABCD-EFGH' })), fixture);
        expect(text(el, '.invite-code')).toBe('ABCD-EFGH');
      });

      it('Fehler beim Deaktivieren: bleibt in der Einladungsansicht', async () => {
        const { fixture, component } = await inviteView(invitation());

        const revoking = component.revokeInvitation();
        await settle();
        await reply(last('revoke'), 'error', fixture);
        await revoking;

        expect(component.view()).toBe('invite');
      });

      it('Fehler: Toast, Einladung bleibt angezeigt', async () => {
        const { fixture, component, el } = await inviteView(invitation());

        const revoking = component.revokeInvitation();
        await settle();
        await reply(last('revoke'), 'error', fixture);
        await revoking;

        expect(toastKeys()).toEqual(['groups.invitation.revoke_error']);
        expect(text(el, '.invite-code')).toBe('K7MX-9P4R');
      });

      it('Doppeltipp, während der Alert noch erzeugt wird, offen ist und der Request läuft: genau ein Alert, ein Request (F-003)', async () => {
        const { fixture, component } = await inviteView(invitation());
        const dialog = controlledAlert();

        const first = component.revokeInvitation();
        await component.revokeInvitation();
        expect(alertCreate).toHaveBeenCalledTimes(1);

        dialog.create();
        await settle();
        await component.revokeInvitation();
        expect(alertCreate).toHaveBeenCalledTimes(1);

        dialog.close('confirm');
        await settle();
        await component.revokeInvitation();
        expect(calls('revoke').length).toBe(1);
        await reply(last('revoke'), 'ok', fixture);
        await first;
        expect(component.revokePending()).toBeFalse();
      });

      it('nach Abbruch ist der Button wieder aktiv', async () => {
        const { fixture, component, el } = await inviteView(invitation());
        alertRole = 'cancel';
        await component.revokeInvitation();
        fixture.detectChanges();
        expect((el.querySelector('.btn-revoke-invitation') as HTMLIonButtonElement).disabled).toBeFalse();
      });
    });

    describe('Admin-Verlust und Kontextwechsel', () => {
      const ownerBen = () =>
        wgMembers({ ownerId: ben.id, ownerName: 'Ben', members: [{ id: anna.id, userName: 'Anna' }, cleo] });

      // Codex-Implementierungsreview F-002: Der Abruf darf nicht als gestartet gelten, solange die Sperre ihn verhindert
      it('Rolle verloren und zurückerhalten, während ein POST läuft: Status wird nach dem Request geladen', async () => {
        const { fixture, component } = await inviteView(null);
        component.createInvitation();
        const post = last('create');
        groupMembers.set(ownerBen());
        fixture.detectChanges();
        groupMembers.set(wgMembers());
        fixture.detectChanges();
        const gets = calls('get').length;
        expect(component.saving()).toBeTrue();

        await reply(post, ok(invitation()), fixture); // veraltet: Generation ist seit dem Rollenverlust weiter
        fixture.detectChanges();

        expect(calls('get').length).toBe(gets + 1);
        await reply(last('get'), ok(invitation()), fixture);
        expect(component.invitationState()).toBe('loaded');
        expect(component.invitation()?.code).toBe('K7MX-9P4R');
      });

      it('Rollenverlust (Live-Event): zurück zur Liste, Status verworfen, keine Einladungsaktionen mehr', async () => {
        const { fixture, component, el } = await inviteView(invitation());

        groupMembers.set(ownerBen());
        fixture.detectChanges();

        expect(component.view()).toBe('list');
        expect(component.invitation()).toBeNull();
        expect(el.querySelector('.btn-invite')).toBeNull();
        expect(el.querySelector('.invitation-section')).toBeNull();
      });

      it('Rollenverlust während der Alert noch erzeugt wird: Alert nie angezeigt, kein DELETE, Sperre frei (Codex-Review 2 F-001)', async () => {
        const { fixture, component } = await inviteView(invitation());
        const dialog = controlledAlert();

        const revoking = component.revokeInvitation();
        groupMembers.set(ownerBen());
        fixture.detectChanges();
        dialog.create();
        await revoking;

        expect(dialog.alert.present).not.toHaveBeenCalled();
        expect(dialog.alert.remove).toHaveBeenCalledTimes(1);
        expect(calls('revoke')).toEqual([]);
        expect(component.revokePending()).toBeFalse();
      });

      it('Rollenverlust bei offenem Alert: Alert schließt, Bestätigen bewirkt keinen DELETE', async () => {
        const { fixture, component } = await inviteView(invitation());
        const dialog = controlledAlert();

        const revoking = component.revokeInvitation();
        dialog.create();
        await settle();
        expect(dialog.alert.present).toHaveBeenCalled();
        groupMembers.set(ownerBen());
        fixture.detectChanges();
        await revoking;

        expect(dialog.alert.dismiss).toHaveBeenCalled();
        expect(calls('revoke')).toEqual([]);
      });

      it('Sitzungswechsel zwischen Bestätigung und Request: kein DELETE', async () => {
        const { component } = await inviteView(invitation());
        const dialog = controlledAlert();

        const revoking = component.revokeInvitation();
        dialog.create();
        await settle();
        sessionNo++;
        dialog.close('confirm');
        await revoking;

        expect(calls('revoke')).toEqual([]);
      });

      it('Status-GET ausstehend, dann Rollenverlust: Antwort wird nicht übernommen', async () => {
        const { fixture, component, el } = await adminSheet();
        const pending = last('get');

        groupMembers.set(ownerBen());
        fixture.detectChanges();
        await reply(pending, ok(invitation()), fixture);

        expect(component.invitation()).toBeNull();
        expect(component.view()).toBe('list');
        expect(el.querySelector('.invitation-section')).toBeNull();
      });

      it('POST ausstehend, dann Rollenverlust: Fehler ohne Toast und ohne Wirkung', async () => {
        const { fixture, component } = await inviteView(null);
        const creating = component.createInvitation();

        groupMembers.set(ownerBen());
        fixture.detectChanges();
        await reply(last('create'), failed, fixture);
        await creating;

        expect(toastKeys()).toEqual([]);
        expect(component.invitation()).toBeNull();
      });

      it('POST-/DELETE-Ergebnis nach dem Schließen oder nach Sitzungswechsel: kein Toast, kein State-Update (F-002)', async () => {
        const a = await inviteView(null);
        const creating = a.component.createInvitation();
        a.fixture.destroy();
        await reply(last('create'), failed);
        await creating;

        const b = await inviteView(invitation());
        const revoking = b.component.revokeInvitation();
        await settle();
        sessionNo++;
        await reply(last('revoke'), 'error', b.fixture);
        await revoking;

        const c = await inviteView(null);
        const created = c.component.createInvitation();
        c.fixture.destroy();
        await reply(last('create'), ok(invitation()));
        await created;

        expect(toastKeys()).toEqual([]);
        expect(b.component.invitation()).toEqual(invitation());
        expect(c.component.invitation()).toBeNull();
      });
    });

    describe('Antwortreihenfolge (Codex-Review 1 F-001, Review 3)', () => {
      it('(a) älteres GET nach erfolgreichem Widerruf setzt die Einladung nicht wieder ein', async () => {
        const { fixture, component, el } = await adminSheet(invitation());
        component.openInvite();
        const olderGet = last('get');

        const revoking = component.revokeInvitation();
        await settle();
        await reply(last('revoke'), 'ok', fixture);
        await revoking;
        await reply(olderGet, ok(invitation()), fixture);

        expect(component.invitation()).toBeNull();
        expect(component.view()).toBe('list');
        expect(el.querySelector('.invitation-section')).toBeNull();
      });

      it('(b) älteres GET (204) nach erfolgreicher Erstellung überschreibt die neue Einladung nicht', async () => {
        const { fixture, component, el } = await inviteView(null);
        component.loadInvitation(); // Neuladen läuft, während „Einladung erstellen“ getippt wird
        const olderGet = last('get');

        const creating = component.createInvitation();
        await reply(last('create'), ok(invitation()), fixture);
        await creating;
        await reply(olderGet, ok(null), fixture);

        expect(text(el, '.invite-code')).toBe('K7MX-9P4R');
      });

      it('(e) bestätigter Stand + laufendes GET + fehlgeschlagener Widerruf: Einladung bleibt, kein Spinner', async () => {
        const { fixture, component, el } = await adminSheet(invitation());
        component.openInvite();
        const olderGet = last('get');

        const revoking = component.revokeInvitation();
        await settle();
        await reply(last('revoke'), 'error', fixture);
        await revoking;
        await reply(olderGet, ok(null), fixture);

        expect(component.invitationState()).toBe('loaded');
        expect(text(el, '.invite-code')).toBe('K7MX-9P4R');
        expect(el.querySelector('.invite-body ion-spinner')).toBeNull();
        expect(toastKeys()).toEqual(['groups.invitation.revoke_error']);
      });

      it('(f) ohne bestätigten Stand + laufendes GET + fehlgeschlagene Mutation: „Erneut versuchen“ statt Dauer-Spinner', async () => {
        const { fixture, component, el } = await adminSheet();
        component.openInvite();
        fixture.detectChanges();
        const olderGet = last('get');
        expect(component.invitationState()).toBe('loading');

        const creating = component.createInvitation();
        await reply(last('create'), failed, fixture);
        await creating;
        await reply(olderGet, ok(invitation()), fixture);

        expect(component.invitationState()).toBe('error');
        expect(el.querySelector('.invite-body ion-spinner')).toBeNull();
        expect(text(el, '.invite-body .load-error p')).toBe('groups.invitation.load_error');
      });
    });

    describe('Ablauf während das Sheet offen ist', () => {
      beforeEach(() => {
        jasmine.clock().install();
        jasmine.clock().mockDate(REFERENCE_NOON);
      });
      afterEach(() => jasmine.clock().uninstall());

      /** Microtasks abarbeiten; `settle()` nutzt setTimeout und hängt mit installierter Uhr. */
      const flushMicrotasks = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

      it('Restgültigkeit tickt; nach dem Ablauf „Neue Einladung erstellen“ statt Code (ersetzt per POST)', async () => {
        // 61 min: „2 Stunden“ (aufgerundet), nach einem Tick genau 1 h, nach weiteren 60 min abgelaufen
        const expiresAt = new Date(REFERENCE_NOON.getTime() + 61 * INVITATION_TICK_MS).toISOString();
        const { fixture, component, el } = create();
        answer(0, wgMembers());
        await flushMicrotasks();
        fixture.detectChanges();
        last('get').resolve(ok(invitation({ expiresAt })));
        await flushMicrotasks();
        component.openInvite();
        last('get').resolve(ok(invitation({ expiresAt })));
        await flushMicrotasks();
        fixture.detectChanges();
        expect(text(el, '.invite-validity span')).toBe('groups.invitation.validity.hours');

        jasmine.clock().tick(INVITATION_TICK_MS);
        fixture.detectChanges();
        expect(text(el, '.invite-validity span')).toBe('groups.invitation.validity.one_hour');

        jasmine.clock().tick(60 * INVITATION_TICK_MS);
        fixture.detectChanges();
        expect(el.querySelector('.invite-code')).toBeNull();
        expect(text(el, '.invite-expired')).toBe('groups.invitation.expired');
        expect(el.querySelector('.btn-revoke-invitation')).toBeNull();

        (el.querySelector('.btn-create-invitation') as HTMLElement).click();
        expect(calls('create').length).toBe(1);
        last('create').resolve(ok(invitation()));
        await flushMicrotasks();
        fixture.detectChanges();
        expect(text(el, '.invite-code')).toBe('K7MX-9P4R');
        fixture.destroy();
      });

      /** Admin-Sheet in der Einladungsansicht, Status-GETs mit `status` beantwortet (Uhr installiert). */
      async function inviteAtClock(status: GroupInvitationDto | null) {
        const sheet = create();
        answer(0, wgMembers());
        await flushMicrotasks();
        sheet.fixture.detectChanges();
        last('get').resolve(ok(status ?? invitation())); // wie inviteView: `null` = Neuladen liefert keine mehr
        await flushMicrotasks();
        sheet.component.openInvite();
        last('get').resolve(ok(status));
        await flushMicrotasks();
        sheet.fixture.detectChanges();
        return sheet;
      }

      // Codex-Implementierungsreview F-001: `now` stammt sonst vom Öffnen bzw. letzten Tick
      it('Einladung Sekunden nach dem Öffnen erstellt: „Noch 7 Tage“, nicht aufgerundet 8', async () => {
        const { fixture, component } = await inviteAtClock(null);
        jasmine.clock().tick(10_000);
        component.createInvitation();
        jasmine.clock().tick(500); // Server erzeugt die Einladung nach dem Tipp
        const createdAt = Date.now();
        last('create').resolve(ok(invitation({
          createdAt: new Date(createdAt).toISOString(), expiresAt: new Date(createdAt + 7 * 24 * 60 * 60_000).toISOString(),
        })));
        await flushMicrotasks();
        fixture.detectChanges();

        expect(component.validity()).toEqual({ key: 'groups.invitation.validity.days', params: { count: 7 } });
        fixture.destroy();
      });

      it('Teilen zwischen zwei Ticks: Restgültigkeit zum Zeitpunkt des Teilens', async () => {
        const translate = spyOn(TestBed.inject(TranslateService), 'instant').and.callThrough();
        // 60,5 min ab jetzt: beim Laden „2 Stunden“ (aufgerundet); 45 s später < 60 min → „weniger als eine Stunde“ (E4)
        const expiresAt = new Date(REFERENCE_NOON.getTime() + 60.5 * 60_000).toISOString();
        const { fixture, component } = await inviteAtClock(invitation({ expiresAt }));
        expect(component.validity()!.key).toBe('groups.invitation.validity.hours');

        jasmine.clock().tick(45_000);
        await component.shareInvitation();

        expect(translate).toHaveBeenCalledWith('groups.invitation.share_text',
          jasmine.objectContaining({ validity: 'groups.invitation.validity.less_than_hour' }));
        fixture.destroy();
      });

      it('nach dem Schließen tickt die Uhr nicht mehr (Intervall beendet)', async () => {
        const { fixture, component } = create();
        const before = component.now();
        fixture.destroy();
        jasmine.clock().tick(3 * INVITATION_TICK_MS);
        expect(component.now()).toBe(before);
      });
    });
  });

  describe('Gruppe verschwindet (Codex F-002)', () => {
    for (const view of ['list', 'add', 'invite'] as MembersSheetView[]) {
      it(`schließt in der Ansicht „${view}“ mit GROUP_GONE_ROLE`, async () => {
        const { fixture, component } = await loaded();
        component.view.set(view);

        overview.set([aGroupOverview({ id: URLAUB })]);
        fixture.detectChanges();

        expect(modalCtrl.dismiss).toHaveBeenCalledOnceWith(undefined, GROUP_GONE_ROLE, MODAL_ID);
      });
    }

    // Codex-Implementierungsreview F-002: ein offener Bestätigungs-Alert gehört zum Sheet und schließt mit ihm
    it('offener Bestätigungs-Alert schließt mit dem Sheet; die Aktion wird nicht ausgeführt', async () => {
      let dismissed!: (value: { role: string }) => void;
      const dismiss = jasmine.createSpy('dismiss').and.callFake(async () => { dismissed({ role: 'backdrop' }); return true; });
      const present = jasmine.createSpy('present').and.resolveTo();
      alertCreate.and.callFake(async () => ({
        present, dismiss, onDidDismiss: () => new Promise(resolve => dismissed = resolve),
      }));
      const { fixture, component } = await loaded();

      const pending = component.removeMember(cleo);
      await settle();
      expect(present).toHaveBeenCalled();

      overview.set([]);
      fixture.detectChanges();
      await pending;

      expect(dismiss).toHaveBeenCalled();
      expect(removeMemberFromGroup).not.toHaveBeenCalled();
    });

    it('Alert, der erst nach dem Schließen fertig erzeugt ist, wird nicht angezeigt und wieder entfernt (Codex-Review 2 F-003)', async () => {
      let created!: (alert: unknown) => void;
      const present = jasmine.createSpy('present').and.resolveTo();
      // Ionic hängt den Alert schon beim Erzeugen an; ohne present() hilft nur remove()
      const remove = jasmine.createSpy('remove');
      alertCreate.and.returnValue(new Promise(resolve => created = resolve));
      const { fixture, component } = await loaded();

      const pending = component.makeAdmin(ben);
      fixture.destroy();
      created({ present, remove, dismiss: jasmine.createSpy('dismiss').and.resolveTo(true), onDidDismiss: () => Promise.resolve({ role: 'confirm' }) });
      await pending;

      expect(present).not.toHaveBeenCalled();
      expect(remove).toHaveBeenCalledTimes(1);
      expect(changeGroupOwner).not.toHaveBeenCalled();
    });

    it('schließt auch während eines Requests; das spätere Ergebnis ändert die Ansicht nicht mehr', async () => {
      let resolve!: (r: { ok: true }) => void;
      addMemberToGroup.and.returnValue(new Promise(r => resolve = r));
      const { fixture, component } = await loaded();
      component.openAdd();
      component.email.setValue('dora@example.com');
      const submit = component.submitAdd();

      overview.set([]);
      fixture.detectChanges();
      expect(modalCtrl.dismiss).toHaveBeenCalledOnceWith(undefined, GROUP_GONE_ROLE, MODAL_ID);

      resolve({ ok: true });
      await submit;
      expect(component.view()).toBe('add');
      expect(modalCtrl.dismiss).toHaveBeenCalledTimes(1);
    });
  });

  // Schmales Display, lange Namen: kein horizontaler Überlauf, Badge und ⋮ behalten ihre Größe
  describe('Layout', () => {
    const WIDTH = 320;

    it('gleichnamige lange Namen: nur der Name wird gekürzt, der Zusatz „(#id)“ bleibt sichtbar (DIV-124)', async () => {
      const longName = 'Maximiliane-Alexandra von Hohenzollern-Sigmaringen';
      const maxi1 = aUser({ userName: longName });
      const maxi2 = aUser({ userName: longName });
      const { fixture, el } = await loaded(wgMembers({ members: [maxi1, maxi2] }));
      Object.assign(el.style, { position: 'fixed', bottom: '0', left: '0', width: `${WIDTH}px`, display: 'block' });
      fixture.detectChanges();
      await ionicReady(el);
      await new Promise(resolve => requestAnimationFrame(resolve));

      const row = el.querySelectorAll('.member-name-row')[2] as HTMLElement;
      const name = row.querySelector('.member-name') as HTMLElement;
      const suffix = row.querySelector('.member-name-suffix') as HTMLElement;
      expect(el.scrollWidth).toBeLessThanOrEqual(WIDTH);
      expect(name.textContent!.trim()).toBe(longName);
      expect(suffix.textContent).toBe(` (#${maxi2.id})`);
      expect(name.scrollWidth).toBeGreaterThan(name.clientWidth);
      expect(suffix.scrollWidth).toBeLessThanOrEqual(suffix.clientWidth);
      expect(suffix.getBoundingClientRect().width).toBeGreaterThan(0);
      expect(suffix.getBoundingClientRect().right).toBeLessThanOrEqual(WIDTH + 0.5);
    });

    it('kein Überlauf; langer Name per Ellipsis, voller Text im DOM; ⋮ mindestens 44 px; „Mitglied hinzufügen“ über der Liste', async () => {
      // Ohne Loader zeigt die Pipe den Schlüssel; für die Breite zählen die echten (kurzen) Texte
      const translate = TestBed.inject(TranslateService);
      translate.setTranslation('de', { groups: { members_sheet: { admin_badge: 'Admin', section_members: 'MITGLIEDER', btn_add_member: 'Mitglied hinzufügen' } } }, true);
      translate.use('de');
      const longName = 'Maximiliane-Alexandra von Hohenzollern-Sigmaringen';
      // langer Name an einem Mitglied: der Owner bin ich, mein Name kommt aus dem Profil (DIV-124: aktuellste Quelle)
      const { fixture, el } = await loaded(wgMembers({ members: [aUser({ userName: longName }), aUser({ userName: `${longName} II` })] }));
      Object.assign(el.style, { position: 'fixed', bottom: '0', left: '0', width: `${WIDTH}px`, display: 'block' });
      fixture.detectChanges();
      await ionicReady(el);
      await new Promise(resolve => requestAnimationFrame(resolve));

      const memberName = el.querySelectorAll('.member-name')[1] as HTMLElement;
      const button = el.querySelector('.member-menu-button') as HTMLElement;
      expect(el.scrollWidth).toBeLessThanOrEqual(WIDTH);
      expect(memberName.textContent!.trim()).toBe(longName);
      expect(memberName.scrollWidth).toBeGreaterThan(memberName.clientWidth);
      expect(el.querySelector('.admin-badge')!.getBoundingClientRect().right).toBeLessThanOrEqual(WIDTH + 0.5);
      expect(button.getBoundingClientRect().right).toBeLessThanOrEqual(WIDTH + 0.5);
      expect(button.getBoundingClientRect().width).toBeGreaterThanOrEqual(44);
      const add = (el.querySelector('.btn-add-member') as HTMLElement).getBoundingClientRect();
      expect(add.right).toBeLessThanOrEqual(WIDTH + 0.5);
      expect(add.bottom).toBeLessThanOrEqual(el.querySelector('.member-list')!.getBoundingClientRect().top + 0.5);
    });

    // Codex-Implementierungsreview 2 F-003: Statusfehler als Kachel, Touch-Ziel ≥ 44 px auch bei normaler Schrift
    it('Statusfehler-Kachel (normale Schrift): mindestens 44 px hoch, innerhalb der Breite, Text und Icon sichtbar', async () => {
      const translate = TestBed.inject(TranslateService);
      translate.setTranslation('de', de);
      translate.use('de');
      const sheet = create();
      answer(loads.length - 1, wgMembers());
      await settle();
      sheet.fixture.detectChanges();
      invitationCalls.filter(c => c.kind === 'get').pop()!.resolve({ status: 'error' });
      await settle();
      const { fixture, el } = sheet;
      Object.assign(el.style, { position: 'fixed', bottom: '0', left: '0', width: `${WIDTH}px`, display: 'block' });
      fixture.detectChanges();
      await ionicReady(el);
      await new Promise(resolve => requestAnimationFrame(resolve));

      const tile = el.querySelector('.invitation-status-error')!.getBoundingClientRect();
      expect(tile.height).toBeGreaterThanOrEqual(44);
      expect(tile.right).toBeLessThanOrEqual(WIDTH + 0.5);
      expect(el.scrollWidth).toBeLessThanOrEqual(WIDTH);
      const label = el.querySelector('.invitation-status-error-text')!.getBoundingClientRect();
      const icon = el.querySelector('.invitation-status-error ion-icon[slot="end"]')!.getBoundingClientRect();
      expect(label.width).toBeGreaterThan(0);
      expect(icon.width).toBeGreaterThan(0);
      expect(icon.left).toBeGreaterThanOrEqual(label.right - 0.5);
      expect(icon.right).toBeLessThanOrEqual(WIDTH + 0.5);
    });

    // Abbrechen bei offener Tastatur: Die Liste erscheint sofort, 'keyboardWillHide' entfernt den Offset erst danach.
    // Mit Offset wäre die Liste kurz bis zu 90vh hoch (Flackern über die ganze Seite) – nur die Eingabe nutzt ihn.
    describe('Tastatur-Offset', () => {
      afterEach(() => document.documentElement.style.removeProperty('--keyboard-offset'));

      it('gilt nur in der Eingabe, nicht in der Liste', async () => {
        document.documentElement.style.setProperty('--keyboard-offset', '300px');
        const { fixture, component, el } = await loaded();
        const sheet = () => el.querySelector('.members-sheet') as HTMLElement;
        const vh90 = window.innerHeight * 0.9;

        component.openAdd();
        fixture.detectChanges();
        expect(getComputedStyle(sheet()).marginBottom).toBe('300px');
        expect(parseFloat(getComputedStyle(sheet()).maxHeight)).toBeCloseTo(vh90 - 300, 0);

        component.cancelAdd();
        fixture.detectChanges();
        expect(getComputedStyle(sheet()).marginBottom).toBe('0px');
        expect(parseFloat(getComputedStyle(sheet()).maxHeight)).toBeCloseTo(vh90, 0);
      });
    });

    // Codex F-004: Android-Schriftgröße als Root-Schrift (am Dokument), Wirkung per getComputedStyle nachgewiesen
    describe('200 % Schrift', () => {
      afterEach(() => document.documentElement.style.fontSize = '');

      // Ohne Loader zeigt die Pipe lange, unumbrechbare Schlüssel; für die Breite zählen die echten Texte
      beforeEach(() => {
        const translate = TestBed.inject(TranslateService);
        translate.setTranslation('de', { groups: { members_sheet: {
          title: 'Mitglieder verwalten', add_title: 'Mitglied hinzufügen', btn_add_member: 'Mitglied hinzufügen',
          section_members: 'MITGLIEDER', admin_badge: 'Admin', admin_hint: 'Der Gruppenadmin kann Mitglieder entfernen.',
          email_label: 'E-Mail-Adresse', btn_cancel: 'Abbrechen', btn_add: 'Hinzufügen',
        } } }, true);
        translate.use('de');
      });

      async function at200(el: HTMLElement, fixture: ComponentFixture<MembersSheetComponent>) {
        fixture.detectChanges();
        const title = el.querySelector('h2') as HTMLElement;
        const before = parseFloat(getComputedStyle(title).fontSize);
        Object.assign(el.style, { position: 'fixed', bottom: '0', left: '0', width: `${WIDTH}px`, display: 'block' });
        document.documentElement.style.fontSize = '200%';
        fixture.detectChanges();
        await ionicReady(el);
        await new Promise(resolve => requestAnimationFrame(resolve));
        await new Promise(resolve => requestAnimationFrame(resolve));
        expect(parseFloat(getComputedStyle(title).fontSize)).toBeGreaterThanOrEqual(before * 1.9);
      }

      it('Liste: kein Überlauf, Badge, ⋮ und „Mitglied hinzufügen“ innerhalb der Breite, Name gekürzt statt verdrängt', async () => {
        const { fixture, el } = await loaded(wgMembers({ ownerName: 'Maximiliane Beispielhausen' }));
        await at200(el, fixture);

        expect(el.scrollWidth).toBeLessThanOrEqual(WIDTH);
        for (const sel of ['.admin-badge', '.member-menu-button', '.btn-add-member', '.btn-close']) {
          const r = el.querySelector(sel)!.getBoundingClientRect();
          expect(r.width).withContext(sel).toBeGreaterThan(0);
          expect(r.right).withContext(sel).toBeLessThanOrEqual(WIDTH + 0.5);
        }
        expect(el.querySelector('.member-name')!.getBoundingClientRect().width).toBeGreaterThan(0);
      });

      // Codex-Implementierungsreview F-001: Kopf schrumpft nicht; ein Gruppenname mit 200 Zeichen darf Liste, Feld und
      // Buttons nicht aus dem auf 90vh begrenzten Sheet drängen. Höhe wie ein 640 px hohes Handy über das Karma-iframe.
      for (const view of ['list', 'add'] as MembersSheetView[]) {
        it(`Gruppenname mit 200 Zeichen (Ansicht „${view}“): Untertitel höchstens zwei Zeilen, Inhalt und Aktionen sichtbar`, async () => {
          const frame = window.frameElement as HTMLElement | null;
          const frameHeight = frame?.style.height ?? '';
          try {
            if (frame) frame.style.height = '711px'; // 90vh = 640 px
            const longName = 'Wohngemeinschaft '.repeat(12).slice(0, 200);
            const sheet = create(WG, longName);
            answer(loads.length - 1, wgMembers());
            await settle();
            if (view === 'add') sheet.component.openAdd();
            await at200(sheet.el, sheet.fixture);

            const box = sheet.el.querySelector('.members-sheet')!.getBoundingClientRect();
            const subtitle = sheet.el.querySelector('.sheet-subtitle') as HTMLElement;
            const lineHeight = parseFloat(getComputedStyle(subtitle).fontSize) * 1.5;
            expect(subtitle.getBoundingClientRect().height).toBeLessThanOrEqual(lineHeight * 2 + 1);
            expect(subtitle.textContent!.trim()).toBe(longName.trim());
            const body = sheet.el.querySelector('.sheet-body')!.getBoundingClientRect();
            const visible = view === 'list' ? ['.btn-add-member'] : ['ion-item.member-email-field'];
            for (const sel of visible) {
              const r = sheet.el.querySelector(sel)!.getBoundingClientRect();
              expect(r.height).withContext(sel).toBeGreaterThan(0);
              expect(r.top).withContext(sel).toBeGreaterThanOrEqual(body.top - 0.5);
              expect(r.bottom).withContext(sel).toBeLessThanOrEqual(body.bottom + 0.5);
            }
            if (view === 'add') {
              for (const sel of ['.btn-cancel', '.btn-add']) {
                const r = sheet.el.querySelector(sel)!.getBoundingClientRect();
                expect(r.bottom).withContext(sel).toBeLessThanOrEqual(box.bottom + 0.5);
                expect(r.top).withContext(sel).toBeGreaterThanOrEqual(box.top - 0.5);
              }
            }
          } finally {
            if (frame) frame.style.height = frameHeight;
          }
        });
      }

      // DIV-126 Phase 4 (AK5): Einladung bei 200 % Schrift, mit den echten Texten (es hat die längsten)
      describe('Einladung (DIV-126)', () => {
        const active: GroupInvitationDto = { code: 'K7MX-9P4R', createdAt: '2025-06-15T10:00:00Z', expiresAt: '2999-01-01T00:00:00Z' };
        const answerGet = (inv: GroupInvitationDto | null) => {
          const call = invitationCalls.filter(c => c.kind === 'get').pop()!;
          call.resolve({ status: 'ok', invitation: inv });
        };
        const useLanguage = (lang: 'de' | 'es') => {
          const translate = TestBed.inject(TranslateService);
          translate.setTranslation(lang, lang === 'de' ? de : es);
          translate.use(lang);
        };
        const withinWidth = (el: HTMLElement, selectors: string[]) => {
          expect(el.scrollWidth).toBeLessThanOrEqual(WIDTH);
          for (const sel of selectors) {
            const r = el.querySelector(sel)!.getBoundingClientRect();
            expect(r.width).withContext(sel).toBeGreaterThan(0);
            expect(r.left).withContext(sel).toBeGreaterThanOrEqual(-0.5);
            expect(r.right).withContext(sel).toBeLessThanOrEqual(WIDTH + 0.5);
          }
        };
        async function adminList(inv: GroupInvitationDto | null, name = 'WG') {
          const sheet = create(WG, name);
          answer(loads.length - 1, wgMembers());
          await settle();
          sheet.fixture.detectChanges();
          answerGet(inv);
          await settle();
          return sheet;
        }
        /** wie inviteView: `null` = Liste kannte eine Einladung, das Neuladen beim Öffnen liefert keine mehr */
        async function invite(inv: GroupInvitationDto | null, name = 'WG') {
          const sheet = await adminList(inv ?? active, name);
          sheet.component.openInvite();
          answerGet(inv);
          await settle();
          return sheet;
        }

        for (const lang of ['de', 'es'] as const) {
          it(`Liste (${lang}): „Personen einladen“, „Mitglied hinzufügen“ und Statuszeile ohne Überlauf`, async () => {
            useLanguage(lang);
            const { fixture, el } = await adminList(active);
            await at200(el, fixture);
            withinWidth(el, ['.btn-invite', '.btn-add-member', '.invitation-status', '.invitation-status-code']);
          });

          it(`aktive Einladung (${lang}): Code vollständig, Kopieren ≥ 44 px, Teilen und Deaktivieren innerhalb der Breite`, async () => {
            useLanguage(lang);
            const { fixture, el } = await invite(active);
            await at200(el, fixture);

            withinWidth(el, ['.invite-code-card', '.invite-code', '.btn-copy-code', '.invite-validity',
              '.btn-share-invitation', '.invite-hint', '.btn-revoke-invitation']);
            const code = el.querySelector('.invite-code') as HTMLElement;
            expect(code.textContent!.trim()).toBe('K7MX-9P4R');
            expect(code.scrollWidth).toBeLessThanOrEqual(code.clientWidth);
            // einzeilig: nicht mitten im Code umgebrochen
            const codeStyle = getComputedStyle(code);
            const oneLine = parseFloat(codeStyle.lineHeight) || parseFloat(codeStyle.fontSize) * 1.5;
            expect(code.getBoundingClientRect().height).toBeLessThanOrEqual(oneLine + 1);
            const copy = el.querySelector('.btn-copy-code')!.getBoundingClientRect();
            expect(copy.width).toBeGreaterThanOrEqual(44);
            expect(copy.height).toBeGreaterThanOrEqual(44);
          });

          it(`Statusfehler (${lang}): Kachel ≥ 44 px, ohne Überlauf`, async () => {
            useLanguage(lang);
            const sheet = create();
            answer(loads.length - 1, wgMembers());
            await settle();
            sheet.fixture.detectChanges();
            invitationCalls.filter(c => c.kind === 'get').pop()!.resolve({ status: 'error' });
            await settle();
            await at200(sheet.el, sheet.fixture);
            withinWidth(sheet.el, ['.invitation-status-error', '.invitation-status-error-text']);
            expect(sheet.el.querySelector('.invitation-status-error')!.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
          });

          it(`keine aktive Einladung (${lang}): Einleitung, „Einladung erstellen“ und Hinweis ohne Überlauf`, async () => {
            useLanguage(lang);
            const { fixture, el } = await invite(null);
            await at200(el, fixture);
            withinWidth(el, ['.invite-intro', '.btn-create-invitation', '.invite-hint']);
          });
        }

        it('Gruppenname mit 200 Zeichen in der Einladungsansicht: Untertitel höchstens zwei Zeilen, Code-Karte sichtbar', async () => {
          const frame = window.frameElement as HTMLElement | null;
          const frameHeight = frame?.style.height ?? '';
          try {
            if (frame) frame.style.height = '711px'; // 90vh = 640 px
            useLanguage('de');
            const longName = 'Wohngemeinschaft '.repeat(12).slice(0, 200);
            const { fixture, el } = await invite(active, longName);
            await at200(el, fixture);

            const subtitle = el.querySelector('.sheet-subtitle') as HTMLElement;
            const lineHeight = parseFloat(getComputedStyle(subtitle).fontSize) * 1.5;
            expect(subtitle.getBoundingClientRect().height).toBeLessThanOrEqual(lineHeight * 2 + 1);
            expect(subtitle.textContent!.trim()).toBe(longName.trim());
            const body = el.querySelector('.sheet-body')!.getBoundingClientRect();
            const card = el.querySelector('.invite-code-card')!.getBoundingClientRect();
            expect(card.top).toBeGreaterThanOrEqual(body.top - 0.5);
            expect(card.top).toBeLessThan(body.bottom);
            expect(el.scrollWidth).toBeLessThanOrEqual(WIDTH);
            // Rest der Ansicht per Scroll im Body erreichbar, der Kopf bleibt stehen
            const bodyEl = el.querySelector('.sheet-body') as HTMLElement;
            bodyEl.scrollTop = bodyEl.scrollHeight;
            await new Promise(resolve => requestAnimationFrame(resolve));
            const revoke = el.querySelector('.btn-revoke-invitation')!.getBoundingClientRect();
            expect(revoke.bottom).toBeLessThanOrEqual(el.querySelector('.sheet-body')!.getBoundingClientRect().bottom + 0.5);
            expect(revoke.top).toBeGreaterThanOrEqual(body.top - 0.5);
          } finally {
            if (frame) frame.style.height = frameHeight;
          }
        });
      });

      it('„Mitglied hinzufügen“: Feld und beide Buttons erreichbar, kein Überlauf', async () => {
        const { fixture, component, el } = await loaded();
        component.openAdd();
        await at200(el, fixture);

        expect(el.scrollWidth).toBeLessThanOrEqual(WIDTH);
        for (const sel of ['.member-email-input', '.btn-cancel', '.btn-add']) {
          const r = el.querySelector(sel)!.getBoundingClientRect();
          expect(r.width).withContext(sel).toBeGreaterThan(0);
          expect(r.right).withContext(sel).toBeLessThanOrEqual(WIDTH + 0.5);
        }
      });
    });
  });
});
