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
import { applyMembersChange, applyOwnerChange } from 'src/app/service/group-events';
import { ionicReady } from 'src/testing/ionic-ready';
import { aGroupOverview, aLoggedInUser, aUser, REFERENCE_NOON } from 'src/testing/test-data';
import { alertServiceSpy, authServiceStub, provideServiceTesting } from 'src/testing/test-providers';
import { GROUP_GONE_ROLE } from '../group-sheet-roles';
import { GroupOverview } from '../model/group-overview';
import {
  INVITATION_TICK_MS, MEMBERS_SHEET_INVITE_DONE_ROLE, MEMBERS_SHEET_LEFT_ROLE, MembersSheetComponent, MembersSheetView,
} from './members-sheet.component';
import { OverviewService } from 'src/app/domains/overview/service/overview.service';
import { ScientificCurrencyPipe } from 'src/app/pipe/scientific.pipe';
import { AlertService } from 'src/app/service/alert.service';
import { GroupInvitationService, InvitationRequestOptions } from 'src/app/service/group-invitation.service';
import { ShareService } from 'src/app/service/share.service';
import { LanguageService } from 'src/app/service/language.service';
import { CreateInvitationRequest, GroupInvitationDto } from '../model/group-invitation-dto';
import { InvitationCostShareFieldComponent } from './invitation-cost-share-field/invitation-cost-share-field.component';
import { CostShareValue } from './invitation-cost-share';
import de from 'src/assets/i18n/de.json';
import en from 'src/assets/i18n/en.json';
import es from 'src/assets/i18n/es.json';

/** Offener Request an den GroupInvitationService-Fake (DIV-126). */
interface InvitationCall {
  kind: 'get' | 'create' | 'revoke';
  groupId: number;
  /** Body von `createInvitation` (DIV-135). */
  request?: unknown;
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
  let loads: { groupId: number; options: LoadOptions; resolve: (ok: boolean) => void; promise: Promise<boolean>; atStart: GroupMembers }[];
  let changeGroupOwner: jasmine.Spy;
  let removeMemberFromGroup: jasmine.Spy;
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
  /** Gruppenbeginn der WG (DIV-135: Untergrenze der Auswahl, „ab Gruppenbeginn“). */
  const GROUP_START = '2025-03-01';
  const URLAUB = 8;
  const wgMembers = (overrides: Partial<GroupMembers> = {}): GroupMembers =>
    ({ id: WG, name: 'WG', ownerId: anna.id, ownerName: 'Anna', members: [ben, cleo], ...overrides });

  /**
   * Antwort auf einen Ladeaufruf wie GroupService: übernimmt nur, solange `isCurrent()` gilt und – mit
   * `discardIfChanged` (DIV-135) – die Liste seit dem Start dieselbe ist.
   */
  const answer = (index: number, members: GroupMembers) => {
    const load = loads[index];
    const changed = !!load.options.discardIfChanged && groupMembers() !== load.atStart;
    if ((load.options.isCurrent?.() ?? true) && !changed) {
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
    overview = signal<GroupOverview[]>([
      aGroupOverview({ id: WG, name: 'WG', startDate: GROUP_START }), aGroupOverview({ id: URLAUB, name: 'Urlaub' }),
    ]);
    session = new BehaviorSubject<User | null>(anna);
    loads = [];
    changeGroupOwner = jasmine.createSpy('changeGroupOwner').and.resolveTo(true);
    removeMemberFromGroup = jasmine.createSpy('removeMemberFromGroup').and.resolveTo(true);
    // Ohne offenen Saldo bleibt der bisherige Bestätigungs-Alert (DIV-109)
    loadUserBalances = jasmine.createSpy('loadUserBalances').and.resolveTo([]);
    alerts = alertServiceSpy();
    sessionNo = 1;
    invitationCalls = [];
    shareService = jasmine.createSpyObj<ShareService>('ShareService', ['copy', 'share']);
    shareService.copy.and.resolveTo(true);
    shareService.share.and.resolveTo('shared');
    const invitationRequest = (kind: InvitationCall['kind']) =>
      (groupId: number, options: InvitationRequestOptions = {}, request?: unknown) =>
        new Promise(resolve => invitationCalls.push({ kind, groupId, options, resolve, request }));
    const auth = authServiceStub(null);
    (Object.getOwnPropertyDescriptor(auth, 'user')!.get as jasmine.Spy).and.returnValue(session);
    TestBed.configureTestingModule({
      declarations: [MembersSheetComponent],
      imports: [IonicModule.forRoot(), TranslateModule, ReactiveFormsModule, InvitationCostShareFieldComponent],
      providers: [
        ...provideServiceTesting(),
        { provide: ModalController, useValue: modalCtrl },
        { provide: AlertController, useValue: { create: alertCreate } },
        { provide: AuthService, useValue: auth },
        { provide: OverviewService, useValue: { loadUserBalances } },
        { provide: AlertService, useValue: alerts },
        { provide: ShareService, useValue: shareService },
        // Auswahl-Feld (DIV-135): der echte LanguageService würde die Testsprache beim Erzeugen umstellen
        { provide: LanguageService, useValue: { currentLang: signal('de') } },
        {
          provide: GroupInvitationService, useValue: {
            getActiveInvitation: jasmine.createSpy('getActiveInvitation').and.callFake(invitationRequest('get')),
            // DIV-135: Request an zweiter Stelle
            createInvitation: jasmine.createSpy('createInvitation').and.callFake(
              (groupId: number, request: unknown, options: InvitationRequestOptions = {}) =>
                invitationRequest('create')(groupId, options, request)),
            revokeInvitation: jasmine.createSpy('revokeInvitation').and.callFake(invitationRequest('revoke')),
          },
        },
        {
          provide: GroupService, useValue: {
            groupMembers,
            groupMembersWithOwner: computed(() => [
              { id: groupMembers().ownerId, userName: groupMembers().ownerName, membershipStart: groupMembers().ownerMembershipStart },
              ...groupMembers().members,
            ]),
            groupOverviewList: overview,
            // DIV-126: invalidierbar wie GroupService.sessionGuard (Sitzungswechsel per `sessionNo++`)
            sessionGuard: () => { const started = sessionNo; return () => sessionNo === started; },
            getGroupMembers: jasmine.createSpy('getGroupMembers').and.callFake((groupId: number, options: LoadOptions) => {
              let resolve!: (ok: boolean) => void;
              const promise = new Promise<boolean>(r => resolve = r);
              loads.push({ groupId, options, resolve, promise, atStart: groupMembers() });
              return promise;
            }),
            changeGroupOwner, removeMemberFromGroup,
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

    it('Überschrift „Mitglieder · n“ zählt den Admin mit; nur der Admin → 1 (DIV-156, F2)', async () => {
      const translate = TestBed.inject(TranslateService);
      translate.setTranslation('de', { groups: { members_sheet: { section_members_count: 'MITGLIEDER · {{count}}' } } }, true);
      translate.use('de');
      const header = (el: HTMLElement) => el.querySelector('.member-list ion-list-header')!.textContent!.trim();
      const sheet = await loaded();
      expect(header(sheet.el)).toBe('MITGLIEDER · 3');

      groupMembers.set(wgMembers({ members: [] }));
      sheet.fixture.detectChanges();
      expect(header(sheet.el)).toBe('MITGLIEDER · 1');
      expect(names(sheet.el)).toEqual(['Anna']);
      expect(sheet.el.querySelector('.admin-badge')).not.toBeNull();
      expect(sheet.el.querySelector('.admin-hint')).not.toBeNull();
    });

    it('zeigt Mitglieder einer vorher geöffneten Gruppe nicht: Ladezustand ohne Zeilen und Aktionen (Codex F-003)', () => {
      groupMembers.set(wgMembers());

      const { el } = create(URLAUB, 'Urlaub');

      expect(el.querySelector('ion-spinner')).not.toBeNull();
      expect(names(el)).toEqual([]);
      expect(menuButtons(el)).toBe(0);
      expect(el.querySelector('.btn-invite')).toBeNull();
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
    it('Admin: „Personen einladen“ als einzige Hinzufüge-Aktion, kein E-Mail-Hinzufügen, ⋮ bei allen außer der Admin-Zeile (AC 7, 8; DIV-129)', async () => {
      const { el } = await loaded();

      expect(el.querySelector('.btn-invite')).not.toBeNull();
      expect(el.querySelector('.btn-add-member')).toBeNull();
      expect(el.querySelector('.member-email-input')).toBeNull();
      const withMenu = Array.from(el.querySelectorAll('.member-row')).map(row => !!row.querySelector('.member-menu-button'));
      expect(withMenu).toEqual([false, true, true]);
    });

    it('Mitglied: keine Hinzufüge-Aktion, ⋮ nur in der eigenen Zeile', async () => {
      session.next(aLoggedInUser({ id: ben.id, name: 'Ben' }));
      const { el } = await loaded();

      expect(el.querySelector('.btn-invite')).toBeNull();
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
      expect(el.querySelector('.btn-invite')).toBeNull();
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
  // DIV-135 (AK 6, T28): Beginn der aktuellen Mitgliedschaft je Person inkl. Owner
  describe('Mitglied seit', () => {
    const withStarts = (overrides: Partial<GroupMembers> = {}) => wgMembers({
      ownerMembershipStart: '2026-01-15',
      members: [{ ...ben, membershipStart: '2026-10-01' }, { ...cleo, membershipStart: '2028-02-29' }],
      ...overrides,
    });
    /** Text von „Mitglied seit“ je Zeile, `null` ohne Zeile. */
    const since = (el: HTMLElement) => Array.from(el.querySelectorAll('.member-row'))
      .map(row => row.querySelector('.member-since')?.textContent!.trim() ?? null);
    const useGerman = () => {
      const translate = TestBed.inject(TranslateService);
      translate.setTranslation('de', de);
      translate.use('de');
    };
    /** Owner-Wechsel auf Ben wie GroupService.changeGroupOwner: Liste per applyOwnerChange (ohne Beginne, D2). */
    const ownerChangeToBen = () => changeGroupOwner.and.callFake(async () => {
      groupMembers.update(members => applyOwnerChange(members, { groupId: WG, newOwner: { id: ben.id, userName: 'Ben' } }));
      return true;
    });

    it('zeigt den Beginn für Owner und Mitglieder als dd.MM.yyyy ohne Tagesverschiebung', async () => {
      useGerman();
      const { fixture, el } = await loaded(withStarts());
      await ionicReady(el);
      fixture.detectChanges();

      expect(since(el)).toEqual(['Mitglied seit 15.01.2026', 'Mitglied seit 01.10.2026', 'Mitglied seit 29.02.2028']);
      // Name bleibt per CSS gekürzt (DIV-79), die neue Zeile ändert daran nichts
      expect(getComputedStyle(el.querySelector('.member-name')!).textOverflow).toBe('ellipsis');
    });

    it('ohne gültigen Beginn (null, fehlend, unmöglicher Tag) keine Zeile', async () => {
      const { el } = await loaded(wgMembers({
        ownerMembershipStart: null,
        members: [ben, { ...cleo, membershipStart: '2026-02-31' }],
      }));

      expect(since(el)).toEqual([null, null, null]);
    });

    it('Live-Owner-Wechsel: beide getauschten Personen ohne „Mitglied seit“, die übrigen unverändert, kein Request (D2)', async () => {
      const { fixture, el } = await loaded(withStarts());

      groupMembers.update(members => applyOwnerChange(members, { groupId: WG, newOwner: { id: ben.id, userName: 'Ben' } }));
      fixture.detectChanges();

      expect(names(el)).toEqual(['Ben', 'Cleo', 'Anna']);
      expect(since(el).map(text => text !== null)).toEqual([false, true, false]);
      expect(loads.length).toBe(1);
    });

    describe('eigener Owner-Wechsel (Revision 8/9)', () => {
      it('lädt danach genau einmal still neu und zeigt den Server-Wert für beide', async () => {
        const { fixture, component, el } = await loaded(withStarts());
        ownerChangeToBen();

        await component.makeAdmin(ben);
        fixture.detectChanges();
        expect(since(el).map(text => text !== null)).toEqual([false, true, false]);
        expect(loads.length).toBe(2);
        expect(loads[1].groupId).toBe(WG);
        expect(loads[1].options).toEqual(jasmine.objectContaining({ silent: true, discardIfChanged: true }));

        answer(1, wgMembers({
          ownerId: ben.id, ownerName: 'Ben', ownerMembershipStart: '2026-12-14',
          members: [{ ...cleo, membershipStart: '2028-02-29' }, { id: anna.id, userName: 'Anna', membershipStart: '2026-12-14' }],
        }));
        await settle();
        fixture.detectChanges();

        expect(component.rows().map(row => component.memberSince(row))).toEqual(['14.12.2026', '29.02.2028', '14.12.2026']);
        expect(since(el).every(text => text !== null)).toBeTrue();
      });

      it('GET schlägt fehl: Liste bleibt, beide ohne „Mitglied seit“, kein Toast', async () => {
        const { fixture, component, el } = await loaded(withStarts());
        ownerChangeToBen();
        await component.makeAdmin(ben);
        const afterChange = groupMembers();

        loads[1].resolve(false); // stilles Laden: Fehler lässt den Stand unverändert
        await settle();
        fixture.detectChanges();

        expect(groupMembers()).toBe(afterChange);
        expect(names(el)).toEqual(['Ben', 'Cleo', 'Anna']);
        expect(since(el).map(text => text !== null)).toEqual([false, true, false]);
        expect(alerts.showToast).not.toHaveBeenCalled();
        expect(component.loadState()).toBe('loaded');
      });

      it('verzögerte Antwort nach Live-Event mit Beginn-Werten: verworfen, die Werte aus dem Event bleiben', async () => {
        const { component } = await loaded(withStarts());
        ownerChangeToBen();
        await component.makeAdmin(ben);
        const result = loads[1].promise;

        groupMembers.update(members => applyMembersChange(members, wgMembers({
          ownerId: ben.id, ownerName: 'Ben', ownerMembershipStart: '2026-12-14',
          members: [{ ...cleo, membershipStart: '2028-02-29' }, { id: anna.id, userName: 'Anna', membershipStart: '2026-12-14' }],
        })));
        const live = groupMembers();
        answer(1, wgMembers({ ownerId: ben.id, ownerName: 'Ben', ownerMembershipStart: '2020-01-01', members: [cleo] }));

        expect(await result).toBeFalse();
        expect(groupMembers()).toBe(live);
        expect(component.rows().map(row => component.memberSince(row))).toEqual(['14.12.2026', '29.02.2028', '14.12.2026']);
      });

      it('verzögerte Antwort nach erneutem Owner-Wechsel-Event: verworfen, die beiden Getauschten ohne Beginn', async () => {
        const { component } = await loaded(withStarts());
        ownerChangeToBen();
        await component.makeAdmin(ben);
        const result = loads[1].promise;

        groupMembers.update(members => applyOwnerChange(members, { groupId: WG, newOwner: { id: cleo.id, userName: 'Cleo' } }));
        const live = groupMembers();
        answer(1, withStarts({ ownerId: ben.id, ownerName: 'Ben' }));

        expect(await result).toBeFalse();
        expect(groupMembers()).toBe(live);
        expect(component.rows().map(row => [row.userName, component.memberSince(row)])).toEqual([
          ['Cleo', null], ['Anna', null], ['Ben', null],
        ]);
      });

      it('Wechsel schlägt fehl: kein GET', async () => {
        const { component } = await loaded(withStarts());
        changeGroupOwner.and.resolveTo(false);

        await component.makeAdmin(ben);

        expect(loads.length).toBe(1);
      });

      it('Sheet vor der Antwort geschlossen: Antwort verworfen', async () => {
        const { fixture, component } = await loaded(withStarts());
        ownerChangeToBen();
        await component.makeAdmin(ben);
        const afterChange = groupMembers();

        fixture.destroy();
        answer(1, withStarts());

        expect(groupMembers()).toBe(afterChange);
      });

      it('Sitzungswechsel vor der Antwort: Antwort verworfen', async () => {
        const { component } = await loaded(withStarts());
        ownerChangeToBen();
        await component.makeAdmin(ben);
        const afterChange = groupMembers();

        sessionNo++;
        answer(1, withStarts());

        expect(groupMembers()).toBe(afterChange);
      });
    });
  });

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
     * Einladungsansicht geöffnet, frisches GET mit `status` beantwortet: Die Liste kannte eine gültige Einladung, darum lädt
     * das Öffnen den Status (DIV-135, D1). `null` heißt: Das Neuladen liefert keine mehr – die Ansicht zeigt die Auswahl.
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
    const click = (el: HTMLElement, sel: string) => (el.querySelector(sel) as HTMLElement).click();

    describe('Liste (AK1)', () => {
      it('Admin: „Personen einladen“ als Hauptaktion, Status wird geladen', async () => {
        const { el } = await adminSheet();

        const invite = el.querySelector('.btn-invite') as HTMLElement;
        expect(text(el, '.btn-invite')).toBe('groups.members_sheet.btn_invite');
        expect(invite.getAttribute('fill')).toBeNull();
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

        // Status noch unbekannt: Das Öffnen lädt ihn (DIV-135, D1) – nie ein POST
        expect(calls('get').length).toBe(2);
        await reply(last('get'), ok(invitation()), fixture);
        expect(el.querySelector('.invite-body ion-spinner')).toBeNull();
        expect(text(el, '.invite-code')).toBe('K7MX-9P4R');
        expect(calls('create')).toEqual([]);
      });

      // DIV-135 (D1, T24): Öffnen erstellt nie einen Code; ohne gültigen Code erscheint die Auswahl
      describe('Öffnen ohne automatisches Erstellen (D1)', () => {
        it('keine aktive Einladung bestätigt: Auswahl mit „Ab Beitritt“ und „Code erstellen“, kein Request', async () => {
          const { fixture, component, el } = await adminSheet(null);

          component.openInvite();
          fixture.detectChanges();

          expect(component.inviteStep()).toBe('settings');
          expect(component.costShareForm.getRawValue()).toEqual({ mode: 'JOIN_DATE', customDate: null });
          expect(el.querySelector('app-invitation-cost-share-field')).not.toBeNull();
          expect(text(el, '.btn-create-invitation')).toBe('groups.invitation.cost_share.btn_create');
          expect(el.querySelector('.btn-cancel-change')).withContext('kein Code, zu dem es zurückginge').toBeNull();
          expect(el.querySelector('.invite-body ion-spinner')).toBeNull();
          expect(calls('create')).toEqual([]);
          expect(calls('get').length).withContext('kein zusätzliches Status-GET').toBe(1);
        });

        it('gültige Einladung bekannt: Öffnen lädt nur den Status neu, kein POST', async () => {
          const { component } = await adminSheet(invitation());

          component.openInvite();
          expect(component.inviteStep()).toBe('code');
          expect(calls('get').length).toBe(2);
          expect(calls('create')).toEqual([]);
        });

        it('bekannte Einladung inzwischen abgelaufen: Auswahl mit Hinweis, vorbelegt mit ihrer Einstellung, kein Request', async () => {
          const { fixture, component, el } = await adminSheet(
            invitation({ expiresAt: '2000-01-01T00:00:00Z', costShareStart: '2025-05-10' }));

          component.openInvite();
          fixture.detectChanges();

          expect(component.inviteStep()).toBe('settings');
          expect(text(el, '.invite-expired')).toBe('groups.invitation.expired');
          expect(component.costShareForm.getRawValue()).toEqual({ mode: 'CUSTOM', customDate: '2025-05-10' });
          expect(invitationCalls.length).toBe(1);
        });

        it('Status-GET der Liste läuft noch: Öffnen lädt neu; das ältere GET wird verworfen', async () => {
          const { fixture, component, el } = await adminSheet();
          const olderGet = last('get');

          component.openInvite();
          fixture.detectChanges();
          expect(el.querySelector('.invite-body ion-spinner')).not.toBeNull();
          await reply(last('get'), ok(invitation()), fixture);
          await reply(olderGet, ok(null), fixture);

          expect(text(el, '.invite-code')).toBe('K7MX-9P4R');
          expect(calls('create')).toEqual([]);
        });

        it('Statusfehler in der Liste: Öffnen lädt den Status; ohne Code danach die Auswahl', async () => {
          const { fixture, component } = await adminSheet();
          await reply(last('get'), failed, fixture);

          component.openInvite();
          expect(calls('get').length).toBe(2);
          await reply(last('get'), ok(null), fixture);

          expect(component.inviteStep()).toBe('settings');
          expect(calls('create')).toEqual([]);
        });

        it('Laden beim Öffnen fehlgeschlagen: „Erneut versuchen“ ohne Toast; erneuter Versuch lädt', async () => {
          const { fixture, component, el } = await adminSheet();
          await reply(last('get'), failed, fixture);
          component.openInvite();
          await reply(last('get'), failed, fixture);

          expect(component.invitationState()).toBe('error');
          expect(text(el, '.invite-body .load-error p')).toBe('groups.invitation.load_error');
          expect(toastKeys()).toEqual([]);

          click(el, '.btn-retry-invite');
          expect(calls('get').length).toBe(3);
          await reply(last('get'), ok(invitation()), fixture);
          expect(text(el, '.invite-code')).toBe('K7MX-9P4R');
          expect(calls('create')).toEqual([]);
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
        expect(text(el, '.invite-setting-label')).toBe('groups.invitation.cost_share.label');
        expect(text(el, '.invite-setting-mode')).toBe('groups.invitation.cost_share.join_date');
        expect(el.querySelector('.invite-setting-date')).toBeNull();
        // Gültigkeit in der Code-Karte; „Teilen“ Primär-, „Einstellungen ändern“ Textlink (DIV-156, F4)
        expect(el.querySelector('.invite-code-card .invite-validity')).not.toBeNull();
        expect(el.querySelector('.btn-share-invitation')!.getAttribute('fill')).toBeNull();
        expect(text(el, '.btn-change-cost-share')).toBe('groups.invitation.cost_share.btn_change');
        expect(el.querySelector('.btn-change-cost-share')!.getAttribute('fill')).toBe('clear');
        // Deaktivieren destruktiv und abgegrenzt: rot, hinter dem Trenner, als letzte Aktion
        const revoke = el.querySelector('.btn-revoke-invitation')!;
        expect(revoke.getAttribute('color')).toBe('danger');
        expect(revoke.previousElementSibling?.classList).toContain('sheet-divider');
        expect(el.querySelector('.invite-rollback-notice')).toBeNull();
        expect(el.querySelector('a, [href], img, canvas, [class*="qr"]')).toBeNull();
        expect(el.textContent).not.toContain('http');
      });

      it('Neuladen liefert keine aktive Einladung mehr: Auswahl; „Code erstellen“ sendet „Ab Beitritt“ und zeigt den Code', async () => {
        const { fixture, component, el } = await inviteView(null);

        expect(component.inviteStep()).toBe('settings');
        expect(el.querySelector('.btn-revoke-invitation')).toBeNull();

        click(el, '.btn-create-invitation');
        expect(calls('create').map(call => [call.groupId, call.request])).toEqual([[WG, { costShareMode: 'JOIN_DATE' }]]);
        expect(component.saving()).toBeTrue();
        await reply(last('create'), ok(invitation()), fixture);

        expect(component.saving()).toBeFalse();
        expect(component.inviteStep()).toBe('code');
        expect(text(el, '.invite-code')).toBe('K7MX-9P4R');
        expect(toastKeys()).toEqual([]);
      });

      it('Erstellen fehlgeschlagen: Toast, Auswahl bleibt', async () => {
        const { fixture, component, el } = await inviteView(null);

        component.submitCostShare();
        await reply(last('create'), failed, fixture);

        expect(toastKeys()).toEqual(['groups.invitation.create_error']);
        expect(component.inviteStep()).toBe('settings');
        expect(el.querySelector('.btn-create-invitation')).not.toBeNull();
        expect(component.invitationState()).toBe('loaded');
      });

      it('Doppeltipp auf „Code erstellen“: ein Request', async () => {
        const { fixture, component } = await inviteView(null);

        component.submitCostShare();
        component.submitCostShare();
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

    // DIV-135 (T24, T39): Beteiligungsbeginn wählen, Einstellung anzeigen, Konflikt nur ausdrücklich ersetzen, Echo-Prüfung
    describe('Beteiligungsbeginn (DIV-135; AK 1, 2, 9)', () => {
      const conflict = (active: unknown) => ({ status: 'conflict', active });
      /** Auswahl offen (keine aktive Einladung), Modus und ggf. Datum gesetzt. */
      async function settingsWith(mode: 'JOIN_DATE' | 'GROUP_START' | 'CUSTOM', customDate: string | null = null) {
        const sheet = await inviteView(null);
        sheet.component.costShareForm.setValue({ mode, customDate });
        sheet.fixture.detectChanges();
        return sheet;
      }

      beforeEach(() => jasmine.clock().install().mockDate(REFERENCE_NOON)); // UTC-Tag 2025-06-15
      afterEach(() => jasmine.clock().uninstall());
      /** Wie `reply`, aber ohne setTimeout (die Uhr ist installiert). */
      async function answerCall(call: InvitationCall, result: unknown, fixture: ComponentFixture<MembersSheetComponent>) {
        call.resolve(call.options.isCurrent?.() === false ? staleFor(call.kind) : result);
        for (let i = 0; i < 10; i++) await Promise.resolve();
        fixture.detectChanges();
      }
      async function inviteView(status: GroupInvitationDto | null) {
        const sheet = create();
        answer(0, wgMembers());
        for (let i = 0; i < 10; i++) await Promise.resolve();
        sheet.fixture.detectChanges();
        await answerCall(last('get'), ok(status ?? invitation()), sheet.fixture);
        sheet.component.openInvite();
        await answerCall(last('get'), ok(status), sheet.fixture);
        return sheet;
      }

      it('drei Optionen, Hinweise nur bei festem Datum (AK 1)', async () => {
        const { fixture, component, el } = await settingsWith('JOIN_DATE');

        expect(el.querySelectorAll('.cost-share-option').length).toBe(3);
        expect(el.querySelector('.cost-share-hints')).toBeNull();
        component.costShareForm.controls.mode.setValue('GROUP_START');
        fixture.detectChanges();
        expect(el.querySelectorAll('.cost-share-hints li').length).toBe(4);
        component.costShareForm.controls.mode.setValue('CUSTOM');
        fixture.detectChanges();
        expect(el.querySelectorAll('.cost-share-hints li').length).toBe(4);
      });

      [
        { name: 'ab Beitritt', mode: 'JOIN_DATE' as const, date: null, body: { costShareMode: 'JOIN_DATE' } },
        { name: 'ab Gruppenbeginn', mode: 'GROUP_START' as const, date: null, body: { costShareMode: 'GROUP_START' } },
        {
          name: 'ab Datum', mode: 'CUSTOM' as const, date: '2025-04-20',
          body: { costShareMode: 'CUSTOM', costShareStart: '2025-04-20' },
        },
        { name: 'ab Datum = heute', mode: 'CUSTOM' as const, date: '2025-06-15',
          body: { costShareMode: 'CUSTOM', costShareStart: '2025-06-15' } },
      ].forEach(({ name, mode, date, body }) => {
        it(`Erstellen ${name}: Body ohne replaceExisting, ein POST`, async () => {
          const { component } = await settingsWith(mode, date);

          component.submitCostShare();

          expect(calls('create').map(call => call.request)).toEqual([body]);
        });
      });

      it('ab Datum ohne Datum bzw. außerhalb des Bereichs: Feldfehler, kein Request', async () => {
        const { fixture, component, el } = await settingsWith('CUSTOM');

        component.submitCostShare();
        fixture.detectChanges();
        expect(text(el, '.error-cost-share-date')).toBe('groups.invitation.cost_share.date_required');

        component.costShareForm.controls.customDate.setValue('2025-02-28'); // vor dem Gruppenbeginn
        component.submitCostShare();
        fixture.detectChanges();
        expect(text(el, '.error-cost-share-date')).toBe('groups.invitation.cost_share.date_out_of_range');

        component.costShareForm.controls.customDate.setValue('2025-06-16'); // nach dem UTC-Tag
        component.submitCostShare();
        expect(calls('create')).toEqual([]);
      });

      [
        { name: 'null → ab Beitritt', start: null, expected: { modeKey: 'groups.invitation.cost_share.join_date', date: null } },
        {
          name: 'fehlend (altes Backend) → ab Beitritt', start: undefined,
          expected: { modeKey: 'groups.invitation.cost_share.join_date', date: null },
        },
        {
          name: 'Gruppenbeginn → ab Gruppenbeginn', start: GROUP_START,
          expected: { modeKey: 'groups.invitation.cost_share.group_start', date: '01.03.2025' },
        },
        {
          name: 'anderer Tag → ab einem bestimmten Datum', start: '2025-04-20',
          expected: { modeKey: 'groups.invitation.cost_share.custom', date: '20.04.2025' },
        },
      ].forEach(({ name, start, expected }) => {
        it(`Einstellung des aktiven Codes als eigene Karte: ${name} (AK 1; DIV-156 AK3.2)`, async () => {
          const active = invitation(start === undefined ? {} : { costShareStart: start });
          const { el, component } = await inviteView(active);

          expect(component.activeSetting()).toEqual(expected);
          expect(text(el, '.invite-setting-mode')).toBe(expected.modeKey);
          expect(text(el, '.invite-setting-date') ?? null).toBe(expected.date);
        });
      });

      it('„Einladungseinstellungen ändern“: Auswahl mit der aktuellen Einstellung; „Abbrechen“ zurück ohne Request', async () => {
        const { fixture, component, el } = await inviteView(invitation({ costShareStart: GROUP_START }));
        const before = invitationCalls.length;

        click(el, '.btn-change-cost-share');
        fixture.detectChanges();
        expect(component.inviteStep()).toBe('settings');
        expect(component.costShareForm.getRawValue()).toEqual({ mode: 'GROUP_START', customDate: null });

        click(el, '.btn-cancel-change');
        fixture.detectChanges();
        expect(component.inviteStep()).toBe('code');
        expect(text(el, '.invite-code')).toBe('K7MX-9P4R');
        expect(invitationCalls.length).toBe(before);
      });

      describe('409 Konflikt (AK 2; DIV-156 AK4)', () => {
        async function inConflict(active: unknown,
                                  value: CostShareValue = { mode: 'CUSTOM', customDate: '2025-04-20' }) {
          const sheet = await inviteView(invitation());
          sheet.component.openSettings();
          sheet.component.costShareForm.setValue(value);
          sheet.component.submitCostShare();
          await answerCall(last('create'), conflict(active), sheet.fixture);
          return sheet;
        }
        const row = (el: HTMLElement, which: 'previous' | 'new') =>
          el.querySelector(`.replace-${which} .replace-setting`)!.textContent!.replace(/\s+/g, ' ').trim();

        it('Bestätigungsfrage „Einladung ersetzen?“: Kopf ohne Gruppennamen, Intro, Warnung, kurze Buttons; ohne Tipp kein weiterer Request', async () => {
          const { component, el } = await inConflict({ known: true, costShareStart: null });

          expect(component.inviteStep()).toBe('conflict');
          expect(component.replaceHeader()).toBeTrue();
          expect(text(el, '.sheet-header h2')).toBe('groups.invitation.cost_share.replace_title');
          expect((el.querySelector('.sheet-header > ion-icon') as HTMLIonIconElement).name).toBe('sync-outline');
          expect(el.querySelector('.sheet-subtitle')).withContext('F3: kein Gruppenname').toBeNull();
          expect(text(el, '.invite-conflict')).toBe('groups.invitation.cost_share.replace_intro');
          expect(el.querySelector('.invite-conflict')!.getAttribute('role')).toBe('alert');
          expect(text(el, '.replace-previous .replace-caption')).toBe('groups.invitation.cost_share.replace_previous');
          expect(text(el, '.replace-new .replace-caption')).toBe('groups.invitation.cost_share.replace_new');
          expect(text(el, '.replace-warning span')).toBe('groups.invitation.cost_share.replace_warning');
          expect(text(el, '.btn-replace-invitation')).toBe('groups.invitation.cost_share.btn_replace');
          expect(text(el, '.btn-keep-invitation')).toBe('groups.invitation.cost_share.btn_keep');
          expect(el.querySelector('.btn-keep-invitation')!.getAttribute('fill')).toBe('outline');
          expect(calls('create').length).toBe(1);
          expect(calls('create')[0].request).toEqual({ costShareMode: 'CUSTOM', costShareStart: '2025-04-20' });
          expect(calls('revoke')).toEqual([]);
        });

        [
          {
            name: 'ab Beitritt → eigenes Datum', active: { known: true, costShareStart: null },
            value: { mode: 'CUSTOM' as const, customDate: '2025-04-20' },
            previous: 'groups.invitation.cost_share.join_date', next: 'groups.invitation.cost_share.custom (20.04.2025)',
          },
          {
            name: 'ab Gruppenbeginn → ab Beitritt', active: { known: true, costShareStart: GROUP_START },
            value: { mode: 'JOIN_DATE' as const, customDate: null },
            previous: 'groups.invitation.cost_share.group_start (01.03.2025)', next: 'groups.invitation.cost_share.join_date',
          },
          {
            name: 'eigenes Datum → ab Gruppenbeginn', active: { known: true, costShareStart: '2025-04-20' },
            value: { mode: 'GROUP_START' as const, customDate: null },
            previous: 'groups.invitation.cost_share.custom (20.04.2025)',
            next: 'groups.invitation.cost_share.group_start (01.03.2025)',
          },
        ].forEach(({ name, active, value, previous, next }) => {
          it(`Gegenüberstellung bisherig/neu: ${name}`, async () => {
            const { el } = await inConflict(active, value);

            expect(row(el, 'previous')).toBe(previous);
            expect(row(el, 'new')).toBe(next);
          });
        });

        it('gewähltes Datum gleich dem Gruppenbeginn bleibt „Ab einem bestimmten Datum“ (gewählter Modus, Codex-Review 2)', async () => {
          const { el, component } = await inConflict({ known: true, costShareStart: null },
            { mode: 'CUSTOM', customDate: GROUP_START });

          expect(component.conflictComparison()!.requested)
            .toEqual({ modeKey: 'groups.invitation.cost_share.custom', date: '01.03.2025' });
          expect(row(el, 'new')).toBe('groups.invitation.cost_share.custom (01.03.2025)');
        });

        it('Details fehlen/ungültig: bisherige Einladung neutral (nie „ab Beitritt“), beide Buttons (F-003)', async () => {
          const { el, component } = await inConflict({ known: false });

          expect(component.conflictComparison()!.previous).toBeNull();
          expect(row(el, 'previous')).toBe('groups.invitation.cost_share.replace_previous_unknown');
          expect(el.querySelector('.replace-previous')!.textContent).not.toContain('cost_share.join_date');
          expect(el.querySelector('.btn-replace-invitation')).not.toBeNull();
          expect(el.querySelector('.btn-keep-invitation')).not.toBeNull();
        });

        it('Schließen im Konfliktschritt sendet keinen Replace-Request', async () => {
          const { el } = await inConflict({ known: true, costShareStart: null });

          click(el, '.btn-close');

          expect(calls('create').length).toBe(1);
          expect(calls('create').some(call => (call.request as CreateInvitationRequest).replaceExisting)).toBeFalse();
          expect(calls('revoke')).toEqual([]);
        });

        it('„Neuen Code … erstellen“: POST mit gleicher Auswahl und replaceExisting; danach der neue Code', async () => {
          const { fixture, component, el } = await inConflict({ known: true, costShareStart: null });

          click(el, '.btn-replace-invitation');
          expect(calls('create').map(call => call.request)).toEqual([
            { costShareMode: 'CUSTOM', costShareStart: '2025-04-20' },
            { costShareMode: 'CUSTOM', costShareStart: '2025-04-20', replaceExisting: true },
          ]);
          await answerCall(last('create'), ok(invitation({ code: 'NEU1-CODE', costShareStart: '2025-04-20' })), fixture);

          expect(component.inviteStep()).toBe('code');
          expect(text(el, '.invite-code')).toBe('NEU1-CODE');
          expect(component.activeSetting()).toEqual({ modeKey: 'groups.invitation.cost_share.custom', date: '20.04.2025' });
          expect(el.querySelector('.invite-rollback-notice')).toBeNull();
        });

        it('„Aktuellen Code behalten“: GET, dann der aktive Code; kein POST', async () => {
          const { fixture, component, el } = await inConflict({ known: true, costShareStart: null });
          const gets = calls('get').length;

          click(el, '.btn-keep-invitation');
          expect(calls('get').length).toBe(gets + 1);
          await answerCall(last('get'), ok(invitation({ code: 'ALT1-CODE' })), fixture);

          expect(component.inviteStep()).toBe('code');
          expect(text(el, '.invite-code')).toBe('ALT1-CODE');
          expect(calls('create').length).toBe(1);
          expect((calls('create')[0].request as CreateInvitationRequest).replaceExisting).toBeUndefined();
          // Kopf wieder „Personen einladen“ mit Gruppennamen
          expect(component.replaceHeader()).toBeFalse();
          expect(text(el, '.sheet-header h2')).toBe('groups.invitation.title');
          expect(text(el, '.sheet-subtitle')).toBe('WG');
        });

        it('„Aktuellen Code behalten“, GET schlägt fehl: Toast, Konflikt bleibt', async () => {
          const { fixture, component } = await inConflict({ known: true, costShareStart: null });

          component.keepCurrentInvitation();
          await answerCall(last('get'), failed, fixture);

          expect(toastKeys()).toEqual(['groups.invitation.load_error']);
          expect(component.inviteStep()).toBe('conflict');
        });
      });

      it('400 ungültiger Beginn: Toast, Auswahl bleibt, kein weiterer Request', async () => {
        const { fixture, component } = await settingsWith('CUSTOM', '2025-04-20');

        component.submitCostShare();
        await answerCall(last('create'), { status: 'invalid_start' }, fixture);

        expect(toastKeys()).toEqual(['groups.invitation.cost_share.start_invalid_error']);
        expect(component.inviteStep()).toBe('settings');
        expect(calls('create').length).toBe(1);
      });

      describe('Echo fehlt (Backend-Rollback, AK 9)', () => {
        [
          { mode: 'CUSTOM' as const, date: '2025-04-20' },
          { mode: 'GROUP_START' as const, date: null },
        ].forEach(({ mode, date }) => {
          it(`${mode}: Code angezeigt, Einstellung „ab Beitritt“, Hinweis; genau ein POST, kein DELETE`, async () => {
            const { fixture, component, el } = await settingsWith(mode, date);

            component.submitCostShare();
            await answerCall(last('create'), ok(invitation({ costShareStart: null })), fixture);

            expect(text(el, '.invite-code')).toBe('K7MX-9P4R');
            expect(text(el, '.invite-setting-mode')).toBe('groups.invitation.cost_share.join_date');
            expect(el.querySelector('.invite-setting-date')).toBeNull();
            expect(text(el, '.invite-rollback-notice')).toBe('groups.invitation.cost_share.rollback_notice');
            expect(calls('create').length).toBe(1);
            expect(calls('revoke')).toEqual([]);
          });
        });

        it('ab Beitritt angefordert: kein Hinweis', async () => {
          const { fixture, component, el } = await settingsWith('JOIN_DATE');

          component.submitCostShare();
          await answerCall(last('create'), ok(invitation({ costShareStart: null })), fixture);

          expect(el.querySelector('.invite-rollback-notice')).toBeNull();
        });

        it('Hinweis verschwindet bei der nächsten Aktion', async () => {
          const { fixture, component } = await settingsWith('CUSTOM', '2025-04-20');
          component.submitCostShare();
          await answerCall(last('create'), ok(invitation({ costShareStart: null })), fixture);
          expect(component.rollbackNotice()).toBeTrue();

          component.openSettings();
          expect(component.rollbackNotice()).toBeFalse();
        });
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

        // zurück zur Liste, Statuszeile weg; erneutes „Personen einladen“ zeigt die Auswahl (DIV-135, D1)
        expect(component.view()).toBe('list');
        expect(component.invitation()).toBeNull();
        expect(el.querySelector('.member-list')).not.toBeNull();
        expect(el.querySelector('.invitation-section')).toBeNull();
        expect(el.querySelector('.btn-invite')).not.toBeNull();
        expect(toastKeys()).toEqual([]);

        component.openInvite();
        fixture.detectChanges();
        expect(component.inviteStep()).toBe('settings');
        expect(calls('create')).toEqual([]);
        component.submitCostShare();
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
        component.submitCostShare();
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
        component.submitCostShare();

        groupMembers.set(ownerBen());
        fixture.detectChanges();
        await reply(last('create'), failed, fixture);

        expect(toastKeys()).toEqual([]);
        expect(component.invitation()).toBeNull();
      });

      it('POST-/DELETE-Ergebnis nach dem Schließen oder nach Sitzungswechsel: kein Toast, kein State-Update (F-002)', async () => {
        const a = await inviteView(null);
        a.component.submitCostShare();
        a.fixture.destroy();
        await reply(last('create'), failed);

        const b = await inviteView(invitation());
        const revoking = b.component.revokeInvitation();
        await settle();
        sessionNo++;
        await reply(last('revoke'), 'error', b.fixture);
        await revoking;

        const c = await inviteView(null);
        c.component.submitCostShare();
        c.fixture.destroy();
        await reply(last('create'), ok(invitation()));

        expect(toastKeys()).toEqual([]);
        expect(b.component.invitation()).toEqual(invitation());
        expect(c.component.invitation()).toBeNull();
      });
    });

    describe('Einstieg aus dem Empty State (entry = invite)', () => {
      /** Sheet wie aus `openInviteSheet`: Einladungsansicht, Mitgliederliste noch nicht beantwortet. */
      function inviteEntry() {
        const fixture = TestBed.createComponent(MembersSheetComponent);
        const component = fixture.componentInstance;
        Object.assign(component, {
          modalId: MODAL_ID, groupId: WG, groupName: 'WG', saving: signal(false), view: signal<MembersSheetView>('invite'),
          entry: 'invite',
        });
        fixture.detectChanges();
        return { fixture, component, el: fixture.nativeElement as HTMLElement };
      }
      const allein = () => wgMembers({ members: [] });

      it('lädt den Status erst, wenn die geladene Liste den Nutzer als Admin bestätigt; dann Code bzw. Auswahl, nie POST', async () => {
        const { fixture, component, el } = inviteEntry();
        expect(invitationCalls).withContext('vor der Mitgliederliste kein Einladungs-Request').toEqual([]);
        expect(el.querySelector('.invite-body ion-spinner')).not.toBeNull();

        answer(0, allein());
        await settle();
        fixture.detectChanges();

        expect(calls('get').map(call => call.groupId)).toEqual([WG]);
        await reply(last('get'), ok(invitation()), fixture);
        expect(component.view()).toBe('invite');
        expect(text(el, '.invite-code')).toBe('K7MX-9P4R');
        expect(el.querySelector('.member-list')).toBeNull();
        expect(calls('create')).toEqual([]);
      });

      it('ohne aktive Einladung: Auswahl im Empty-State-Einstieg', async () => {
        const { fixture, component, el } = inviteEntry();
        answer(0, allein());
        await settle();
        fixture.detectChanges();
        await reply(last('get'), ok(null), fixture);

        expect(component.inviteStep()).toBe('settings');
        expect(el.querySelector('app-invitation-cost-share-field')).not.toBeNull();
        expect(calls('create')).toEqual([]);
      });

      it('Teilen lässt das Sheet offen und in der Einladungsansicht', async () => {
        const { fixture, component } = inviteEntry();
        answer(0, allein());
        await settle();
        fixture.detectChanges();
        await reply(last('get'), ok(invitation()), fixture);

        await component.shareInvitation();

        expect(shareService.share).toHaveBeenCalledTimes(1);
        expect(component.view()).toBe('invite');
        expect(modalCtrl.dismiss).not.toHaveBeenCalled();
      });

      it('Deaktivieren schließt das Sheet (zurück zur Seite) statt zur Mitgliederliste zu wechseln', async () => {
        const { fixture, component } = inviteEntry();
        answer(0, allein());
        await settle();
        fixture.detectChanges();
        await reply(last('get'), ok(invitation()), fixture);

        const revoking = component.revokeInvitation();
        await settle();
        await reply(last('revoke'), 'ok', fixture);
        await revoking;

        expect(component.view()).toBe('invite');
        expect(modalCtrl.dismiss).toHaveBeenCalledOnceWith(undefined, MEMBERS_SHEET_INVITE_DONE_ROLE, MODAL_ID);
      });

      it('keine Admin-Rolle (Liste bestätigt) bzw. Rollenverlust: schließt ohne Einladungs-Request', async () => {
        const ownerBen = wgMembers({ ownerId: ben.id, ownerName: 'Ben', members: [{ id: anna.id, userName: 'Anna' }] });
        const { fixture } = inviteEntry();
        answer(0, ownerBen);
        await settle();
        fixture.detectChanges();

        expect(invitationCalls).toEqual([]);
        expect(modalCtrl.dismiss).toHaveBeenCalledOnceWith(undefined, MEMBERS_SHEET_INVITE_DONE_ROLE, MODAL_ID);
      });

      it('Rollenverlust bei offenem Code (Live-Event): schließt das Sheet', async () => {
        const { fixture } = inviteEntry();
        answer(0, allein());
        await settle();
        fixture.detectChanges();
        await reply(last('get'), ok(invitation()), fixture);

        groupMembers.set(wgMembers({ ownerId: ben.id, ownerName: 'Ben', members: [{ id: anna.id, userName: 'Anna' }] }));
        fixture.detectChanges();

        expect(modalCtrl.dismiss).toHaveBeenCalledOnceWith(undefined, MEMBERS_SHEET_INVITE_DONE_ROLE, MODAL_ID);
      });

      it('Ladefehler der Mitglieder: „Erneut versuchen“ in der Einladungsansicht statt Dauer-Spinner; danach der Status', async () => {
        const { fixture, el } = inviteEntry();
        fail(0);
        await settle();
        fixture.detectChanges();

        expect(el.querySelector('.invite-body ion-spinner')).toBeNull();
        expect(text(el, '.members-load-error p')).toBe('groups.members_sheet.load_error');
        expect(invitationCalls).toEqual([]);

        (el.querySelector('.btn-retry-members') as HTMLElement).click();
        expect(loads.length).toBe(2);
        answer(1, allein());
        await settle();
        fixture.detectChanges();
        expect(el.querySelector('.members-load-error')).toBeNull();
        expect(calls('get').length).toBe(1);
        expect(calls('create')).toEqual([]);
      });

      it('Einstieg manage bleibt unverändert: Admin-Liste lädt nur den Status, kein POST', async () => {
        await adminSheet();
        expect(calls('get').length).toBe(1);
        expect(calls('create')).toEqual([]);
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
        component.loadInvitation(); // Neuladen läuft, während „Code erstellen“ getippt wird
        const olderGet = last('get');

        component.submitCostShare();
        await reply(last('create'), ok(invitation()), fixture);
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

        // ohne UI-Weg (im Code-Schritt gibt es kein „Code erstellen“), prüft die Fehlerbehandlung jeder Mutation
        component.submitCostShare();
        await reply(last('create'), failed, fixture);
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

      it('Restgültigkeit tickt; nach dem Ablauf die Auswahl statt des Codes, „Code erstellen“ ersetzt per POST', async () => {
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
        fixture.detectChanges(); // der Effect wechselt in die Auswahl
        expect(el.querySelector('.invite-code')).toBeNull();
        expect(component.inviteStep()).toBe('settings');
        expect(text(el, '.invite-expired')).toBe('groups.invitation.expired');
        expect(el.querySelector('.btn-revoke-invitation')).toBeNull();
        expect(calls('create')).withContext('Ablauf allein sendet nichts').toEqual([]);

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
        component.submitCostShare();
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
    for (const view of ['list', 'invite'] as MembersSheetView[]) {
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

    it('schließt auch während eines Requests; das spätere Ergebnis bewirkt nichts mehr', async () => {
      let resolve!: (ok: boolean) => void;
      alertRole = 'confirm';
      changeGroupOwner.and.returnValue(new Promise(r => resolve = r));
      const { fixture, component } = await loaded();
      const pending = component.makeAdmin(ben);
      await settle();
      expect(changeGroupOwner).toHaveBeenCalledTimes(1);

      overview.set([]);
      fixture.detectChanges();
      expect(modalCtrl.dismiss).toHaveBeenCalledOnceWith(undefined, GROUP_GONE_ROLE, MODAL_ID);

      resolve(true);
      await pending;
      expect(component.view()).toBe('list');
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

    it('kein Überlauf; langer Name per Ellipsis, voller Text im DOM; ⋮ mindestens 44 px; „Personen einladen“ über der Liste', async () => {
      // Ohne Loader zeigt die Pipe den Schlüssel; für die Breite zählen die echten (kurzen) Texte
      const translate = TestBed.inject(TranslateService);
      translate.setTranslation('de', { groups: { members_sheet: { admin_badge: 'Admin', section_members_count: 'MITGLIEDER · {{count}}', btn_invite: 'Personen einladen' } } }, true);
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
      const invite = (el.querySelector('.btn-invite') as HTMLElement).getBoundingClientRect();
      expect(invite.right).toBeLessThanOrEqual(WIDTH + 0.5);
      expect(invite.bottom).toBeLessThanOrEqual(el.querySelector('.member-list')!.getBoundingClientRect().top + 0.5);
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

    // Codex F-004: Android-Schriftgröße als Root-Schrift (am Dokument), Wirkung per getComputedStyle nachgewiesen
    describe('200 % Schrift', () => {
      afterEach(() => document.documentElement.style.fontSize = '');

      // Ohne Loader zeigt die Pipe lange, unumbrechbare Schlüssel; für die Breite zählen die echten Texte
      beforeEach(() => {
        const translate = TestBed.inject(TranslateService);
        translate.setTranslation('de', { groups: { members_sheet: {
          title: 'Mitglieder verwalten', btn_invite: 'Personen einladen',
          section_members_count: 'MITGLIEDER · {{count}}', admin_badge: 'Admin', admin_hint: 'Der Gruppenadmin kann Mitglieder entfernen.',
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

      it('Liste: kein Überlauf, Badge, ⋮ und „Personen einladen“ innerhalb der Breite, Name gekürzt statt verdrängt', async () => {
        const { fixture, el } = await loaded(wgMembers({ ownerName: 'Maximiliane Beispielhausen' }));
        await at200(el, fixture);

        expect(el.scrollWidth).toBeLessThanOrEqual(WIDTH);
        for (const sel of ['.admin-badge', '.member-menu-button', '.btn-invite', '.btn-close']) {
          const r = el.querySelector(sel)!.getBoundingClientRect();
          expect(r.width).withContext(sel).toBeGreaterThan(0);
          expect(r.right).withContext(sel).toBeLessThanOrEqual(WIDTH + 0.5);
        }
        expect(el.querySelector('.member-name')!.getBoundingClientRect().width).toBeGreaterThan(0);
      });

      // Codex-Implementierungsreview F-001: Kopf schrumpft nicht; ein Gruppenname mit 200 Zeichen darf Liste und
      // Aktionen nicht aus dem auf 90vh begrenzten Sheet drängen. Höhe wie ein 640 px hohes Handy über das Karma-iframe.
      // Die Einladungsansicht prüft der eigene Test unter „Einladung (DIV-126)“.
      it('Gruppenname mit 200 Zeichen (Liste): Untertitel höchstens zwei Zeilen, „Personen einladen“ sichtbar', async () => {
        const frame = window.frameElement as HTMLElement | null;
        const frameHeight = frame?.style.height ?? '';
        try {
          if (frame) frame.style.height = '711px'; // 90vh = 640 px
          const longName = 'Wohngemeinschaft '.repeat(12).slice(0, 200);
          const sheet = create(WG, longName);
          answer(loads.length - 1, wgMembers());
          await settle();
          await at200(sheet.el, sheet.fixture);

          const subtitle = sheet.el.querySelector('.sheet-subtitle') as HTMLElement;
          const lineHeight = parseFloat(getComputedStyle(subtitle).fontSize) * 1.5;
          expect(subtitle.getBoundingClientRect().height).toBeLessThanOrEqual(lineHeight * 2 + 1);
          expect(subtitle.textContent!.trim()).toBe(longName.trim());
          const body = sheet.el.querySelector('.sheet-body')!.getBoundingClientRect();
          const r = sheet.el.querySelector('.btn-invite')!.getBoundingClientRect();
          expect(r.height).toBeGreaterThan(0);
          expect(r.top).toBeGreaterThanOrEqual(body.top - 0.5);
          expect(r.bottom).toBeLessThanOrEqual(body.bottom + 0.5);
        } finally {
          if (frame) frame.style.height = frameHeight;
        }
      });

      // DIV-126 Phase 4 (AK5): Einladung bei 200 % Schrift, mit den echten Texten (es hat die längsten)
      describe('Einladung (DIV-126)', () => {
        const active: GroupInvitationDto = { code: 'K7MX-9P4R', createdAt: '2025-06-15T10:00:00Z', expiresAt: '2999-01-01T00:00:00Z' };
        const answerGet = (inv: GroupInvitationDto | null) => {
          const call = invitationCalls.filter(c => c.kind === 'get').pop()!;
          call.resolve({ status: 'ok', invitation: inv });
        };
        const useLanguage = (lang: 'de' | 'en' | 'es') => {
          const translate = TestBed.inject(TranslateService);
          translate.setTranslation(lang, { de, en, es }[lang]);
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
          sheet.fixture.detectChanges(); // ohne Code: der Effect wechselt in die Auswahl (DIV-135)
          return sheet;
        }

        for (const lang of ['de', 'en', 'es'] as const) {
          it(`Liste (${lang}): „Personen einladen“ und Statuszeile ohne Überlauf`, async () => {
            useLanguage(lang);
            const { fixture, el } = await adminList(active);
            await at200(el, fixture);
            withinWidth(el, ['.btn-invite', '.invitation-status', '.invitation-status-code']);
          });

          it(`aktive Einladung (${lang}): Code vollständig, Kopieren ≥ 44 px, Teilen und Deaktivieren innerhalb der Breite`, async () => {
            useLanguage(lang);
            const { fixture, el } = await invite(active);
            await at200(el, fixture);

            withinWidth(el, ['.invite-code-card', '.invite-code', '.btn-copy-code', '.invite-validity', '.invite-setting',
              '.invite-setting-label', '.invite-setting-mode',
              '.btn-share-invitation', '.btn-change-cost-share', '.invite-hint', '.btn-revoke-invitation']);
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

          // DIV-156: Datumszeile nur bei „Ab einem bestimmten Datum“ – beide Zustände bei kleiner Breite
          it(`keine aktive Einladung, ab Gruppenbeginn (${lang}): Karten, Hinweisbox und „Code erstellen“ ohne Überlauf, keine Datumszeile`, async () => {
            useLanguage(lang);
            const { fixture, component, el } = await invite(null);
            component.costShareForm.controls.mode.setValue('GROUP_START');
            await at200(el, fixture);
            withinWidth(el, ['.cost-share-question', '.option-join-date', '.option-group-start', '.option-custom',
              '.cost-share-hints', '.hints-toggle', '.btn-create-invitation']);
            expect(el.querySelector('.cost-share-date-item')).toBeNull();
            expect(el.querySelector('.hints-toggle')!.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
          });

          it(`keine aktive Einladung, ab einem bestimmten Datum (${lang}): Datumszeile und Hinweisbox ohne Überlauf`, async () => {
            useLanguage(lang);
            const { fixture, component, el } = await invite(null);
            component.costShareForm.setValue({ mode: 'CUSTOM', customDate: '2025-04-20' });
            await at200(el, fixture);
            withinWidth(el, ['.option-custom', '.cost-share-date-item', '.cost-share-hints', '.btn-create-invitation']);
          });

          it(`Konflikt (${lang}): Meldung und beide Buttons ohne Überlauf, Ersetzen-Text vollständig`, async () => {
            useLanguage(lang);
            const { fixture, component, el } = await invite(null);
            component.submitCostShare();
            invitationCalls.filter(c => c.kind === 'create').pop()!
              .resolve({ status: 'conflict', active: { known: true, costShareStart: null } });
            await settle();
            await at200(el, fixture);
            withinWidth(el, ['.invite-conflict', '.replace-comparison', '.replace-previous .replace-setting',
              '.replace-new .replace-setting', '.replace-warning', '.btn-replace-invitation', '.btn-keep-invitation']);
            const replace = el.querySelector('.btn-replace-invitation') as HTMLElement;
            expect(replace.textContent!.trim()).toBe({ de, en, es }[lang].groups.invitation.cost_share.btn_replace);
            expect(replace.scrollWidth).toBeLessThanOrEqual(replace.clientWidth + 0.5);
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
    });
  });
});
