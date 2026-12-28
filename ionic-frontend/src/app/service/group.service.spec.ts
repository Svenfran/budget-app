import { HttpTestingController, TestRequest } from '@angular/common/http/testing';
import { effect } from '@angular/core';
import { fakeAsync, flushMicrotasks, TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { TranslateService } from '@ngx-translate/core';
import { BehaviorSubject } from 'rxjs';
import { AuthService } from 'src/app/auth/auth.service';
import { User } from 'src/app/auth/user';
import { Init } from 'src/app/constants/default-values';
import { Zeitraum } from 'src/app/domains/cartlist/new-edit-cart/model/gmh-zeitraum';
import { GroupMembers } from 'src/app/groupmembers/model/groupmembers-dto';
import { GroupOverview } from 'src/app/groupoverview/model/group-overview';
import { JoinedGroupDto } from 'src/app/groupoverview/model/joined-group-dto';
import { Group, NewGroupRequest } from 'src/app/model/group';
import { environment } from 'src/environments/environment';
import { aGroup, aGroupOverview, aLoggedInUser, aUser, REFERENCE_DATE } from 'src/testing/test-data';
import { alertServiceSpy, authServiceStub, provideServiceTesting, storageServiceFake } from 'src/testing/test-providers';
import { AlertService } from './alert.service';
import { GroupService } from './group.service';
import {
  applyMemberAddedToOverview, applyMemberRemovedFromOverview, applyMembersChange, applyOwnerChange, applyOwnerChangeToOverview,
  GroupMembersEvent,
} from './group-events';
import { OnboardingService } from '../onboarding/service/onboarding.service';
import { StorageService } from './storage.service';

/** Request „Gruppe anlegen“ (DIV-133: ohne id/dateCreated). */
const aNewGroup = (overrides: Partial<NewGroupRequest> = {}): NewGroupRequest =>
  ({ name: 'Neue Gruppe', currencyCode: 'EUR', ...overrides });

describe('GroupService', () => {
  let service: GroupService;
  let http: HttpTestingController;
  let alerts: jasmine.SpyObj<AlertService>;
  let storage: StorageService;
  let navigate: jasmine.Spy;
  let me: User;
  const api = `${environment.apiBaseUrl}/api/groups`;
  const notOwnerOfGroup = 'User with Id 5 is not the owner of the Group';
  const forbidden = { status: 403, statusText: 'Forbidden' };
  const ids = (groups: { id: number }[]) => groups.map(g => g.id);

  const anOverview = (group: Group, overrides: Partial<GroupOverview> = {}): GroupOverview =>
    aGroupOverview({ id: group.id, name: group.name, dateCreated: group.dateCreated, ...overrides });
  const someMembers = (overrides: Partial<GroupMembers> = {}): GroupMembers =>
    ({ id: 1, name: 'WG', ownerName: 'Anna', ownerId: 1, members: [aUser()], ...overrides });

  /** Seitenleiste und Übersicht bewusst unterschiedlich belegt, damit ein vertauschter Snapshot auffällt. */
  function givenGroups() {
    const wg = aGroup({ id: 1, name: 'WG' });
    const urlaub = aGroup({ id: 2, name: 'Urlaub' });
    const sideNav = [wg, urlaub];
    const overview = [anOverview(wg, { memberCount: 3 }), anOverview(urlaub), anOverview(aGroup({ id: 3 }))];
    service.groupsSideNav.set(sideNav);
    service.groupOverviewList.set(overview);
    return { wg, urlaub, sideNav, overview };
  }

  beforeEach(() => {
    alerts = alertServiceSpy();
    storage = storageServiceFake();
    me = aLoggedInUser({ name: 'Anna' });
    TestBed.configureTestingModule({
      providers: [
        ...provideServiceTesting(),
        { provide: AlertService, useValue: alerts },
        { provide: StorageService, useValue: storage },
        { provide: AuthService, useValue: authServiceStub(me) },
      ],
    });
    service = TestBed.inject(GroupService);
    http = TestBed.inject(HttpTestingController);
    navigate = spyOn(TestBed.inject(Router), 'navigateByUrl').and.resolveTo(true);
  });

  afterEach(() => http.verify());

  describe('getGroupsForSideNav', () => {
    it('macht ohne gespeicherte aktive Gruppe die erste Gruppe aktiv und speichert sie', fakeAsync(() => {
      const groups = [aGroup({ id: 1 }), aGroup({ id: 2 })];

      service.getGroupsForSideNav();
      http.expectOne(`${api}/sidenav`).flush(groups);
      flushMicrotasks();

      expect(service.groupsSideNav()).toEqual(groups);
      expect(service.activeGroup()).toEqual(jasmine.objectContaining({ id: 1, name: groups[0].name }));
      let stored: Group | null = null;
      storage.getItem<Group>('ACTIVE_GROUP').then(g => stored = g);
      flushMicrotasks();
      expect(stored).toEqual(jasmine.objectContaining({ id: 1, name: groups[0].name }));
      expect(navigate).not.toHaveBeenCalled();
    }));

    it('übernimmt den neuen Namen der gespeicherten aktiven Gruppe', fakeAsync(() => {
      storage.setItem('ACTIVE_GROUP', aGroup({ id: 2, name: 'Alter Name' }));

      service.getGroupsForSideNav();
      http.expectOne(`${api}/sidenav`).flush([aGroup({ id: 1 }), aGroup({ id: 2, name: 'Neuer Name' })]);
      flushMicrotasks();

      expect(service.activeGroup()).toEqual(jasmine.objectContaining({ id: 2, name: 'Neuer Name' }));
    }));

    // DIV-77: gespeicherte aktive Gruppe von vor DIV-77 (ohne Währung) und Währungswechsel
    it('ergänzt die Währung einer gespeicherten aktiven Gruppe ohne currencyCode (activeCurrency vorher EUR)', fakeAsync(() => {
      storage.setItem('ACTIVE_GROUP', aGroup({ id: 2, name: 'WG' }));
      service.activeGroup.set(aGroup({ id: 2, name: 'WG' }));
      expect(service.activeCurrency()).toBe('EUR');

      service.getGroupsForSideNav();
      http.expectOne(`${api}/sidenav`).flush([aGroup({ id: 2, name: 'WG', currencyCode: 'USD' })]);
      flushMicrotasks();

      expect(service.activeGroup()).toEqual(jasmine.objectContaining({ id: 2, currencyCode: 'USD' }));
      expect(service.activeCurrency()).toBe('USD');
      let stored: Group | null = null;
      storage.getItem<Group>('ACTIVE_GROUP').then(g => stored = g);
      flushMicrotasks();
      expect(stored).toEqual(jasmine.objectContaining({ id: 2, currencyCode: 'USD' }));
    }));

    // DIV-133: gespeicherte aktive Gruppe von vor dem Update (ohne Gruppenbeginn) bei gleichem Namen und gleicher Währung
    it('ergänzt den Gruppenbeginn einer gespeicherten aktiven Gruppe ohne startDate und speichert ihn', fakeAsync(() => {
      storage.setItem('ACTIVE_GROUP', aGroup({ id: 2, name: 'WG', currencyCode: 'EUR' }));

      service.getGroupsForSideNav();
      http.expectOne(`${api}/sidenav`).flush([aGroup({ id: 2, name: 'WG', currencyCode: 'EUR', startDate: '2019-01-01' })]);
      flushMicrotasks();

      expect(service.activeGroup().startDate).toBe('2019-01-01');
      let stored: Group | null = null;
      storage.getItem<Group>('ACTIVE_GROUP').then(g => stored = g);
      flushMicrotasks();
      expect(stored).toEqual(jasmine.objectContaining({ id: 2, startDate: '2019-01-01' }));
    }));

    it('macht die erste Gruppe aktiv, wenn die gespeicherte Gruppe nicht mehr existiert', fakeAsync(() => {
      storage.setItem('ACTIVE_GROUP', aGroup({ id: 99 }));

      service.getGroupsForSideNav();
      http.expectOne(`${api}/sidenav`).flush([aGroup({ id: 1 }), aGroup({ id: 2 })]);
      flushMicrotasks();

      expect(service.activeGroup().id).toBe(1);
    }));

    it('setzt ohne Gruppen die Platzhalter-Gruppe und leitet zur Ersteinrichtung', fakeAsync(() => {
      storage.setItem('ACTIVE_GROUP', aGroup({ id: 99 }));

      service.getGroupsForSideNav();
      http.expectOne(`${api}/sidenav`).flush([]);
      flushMicrotasks();

      expect(service.activeGroup()).toEqual(Init.DEFAULT_GROUP);
      expect(service.hasNoGroups()).toBeTrue();
      expect(navigate).toHaveBeenCalledWith('/onboarding/start', { replaceUrl: true });
    }));

    it('leert die Seitenleiste bei einem Ladefehler', fakeAsync(() => {
      service.groupsSideNav.set([aGroup()]);

      service.getGroupsForSideNav();
      http.expectOne(`${api}/sidenav`).flush('Server error', { status: 500, statusText: 'Server Error' });
      flushMicrotasks();

      expect(service.groupsSideNav()).toEqual([]);
      expect(navigate).not.toHaveBeenCalled();
    }));
  });

  describe('stilles Laden (Resync, DIV-36)', () => {
    const serverError = { status: 500, statusText: 'Server Error' };
    let stored: jasmine.Spy;

    /** Aktive Gruppe direkt setzen (ohne Storage), danach Storage-Schreibzugriffe beobachten. */
    function givenActive(group: Group) {
      service.activeGroup.set(group);
      stored = spyOn(storage, 'setItem').and.callThrough();
    }

    function resyncSideNav(groups: Group[], isCurrent?: () => boolean) {
      service.getGroupsForSideNav({ silent: true, isCurrent });
      http.expectOne(`${api}/sidenav`).flush(groups);
      flushMicrotasks();
    }

    it('lässt die aktive Gruppe unverändert (dieselbe Referenz, kein Storage-Write), wenn sie unverändert existiert', fakeAsync(() => {
      const wg = aGroup({ id: 1, name: 'WG' });
      givenActive(wg);
      const loaded = [aGroup({ id: 1, name: 'WG' }), aGroup({ id: 2 })];

      resyncSideNav(loaded);

      expect(service.groupsSideNav()).toEqual(loaded);
      expect(service.activeGroup()).toBe(wg);
      expect(stored).not.toHaveBeenCalled();
      expect(navigate).not.toHaveBeenCalled();
    }));

    it('übernimmt einen geänderten Namen der aktiven Gruppe, ohne die Gruppen-ID zu ändern', fakeAsync(() => {
      givenActive(aGroup({ id: 1, name: 'WG' }));

      resyncSideNav([aGroup({ id: 1, name: 'Neue WG' })]);

      expect(service.activeGroup().name).toBe('Neue WG');
      expect(service.activeGroupId()).toBe(1);
    }));

    it('übernimmt eine reine Währungsänderung der aktiven Gruppe (DIV-77)', fakeAsync(() => {
      givenActive(aGroup({ id: 1, name: 'WG', currencyCode: 'EUR' }));

      resyncSideNav([aGroup({ id: 1, name: 'WG', currencyCode: 'CHF' })]);

      expect(service.activeGroup()).toEqual(jasmine.objectContaining({ id: 1, name: 'WG', currencyCode: 'CHF' }));
      expect(service.activeCurrency()).toBe('CHF');
      expect(stored).toHaveBeenCalledWith('ACTIVE_GROUP', jasmine.objectContaining({ currencyCode: 'CHF' }));
    }));

    // DIV-133 (Codex-Plan-Review 1, F-001): der stille Pfad ruft updateActiveGroup nicht auf
    it('ergänzt den Gruppenbeginn der aktiven Gruppe bei gleichem Namen und gleicher Währung', fakeAsync(() => {
      givenActive(aGroup({ id: 1, name: 'WG', currencyCode: 'EUR' }));

      resyncSideNav([aGroup({ id: 1, name: 'WG', currencyCode: 'EUR', startDate: '2026-12-01' })]);

      expect(service.activeGroup()).toEqual(jasmine.objectContaining({ id: 1, name: 'WG', startDate: '2026-12-01' }));
      expect(stored).toHaveBeenCalledWith('ACTIVE_GROUP', jasmine.objectContaining({ startDate: '2026-12-01' }));
    }));

    it('lässt eine aktive Gruppe mit unverändertem Gruppenbeginn unverändert (kein Storage-Write)', fakeAsync(() => {
      const wg = aGroup({ id: 1, name: 'WG', currencyCode: 'EUR', startDate: '2026-12-01' });
      givenActive(wg);

      resyncSideNav([aGroup({ id: 1, name: 'WG', currencyCode: 'EUR', startDate: '2026-12-01' })]);

      expect(service.activeGroup()).toBe(wg);
      expect(stored).not.toHaveBeenCalled();
    }));

    it('macht die erste Gruppe aktiv, wenn die aktive Gruppe nicht mehr existiert', fakeAsync(() => {
      givenActive(aGroup({ id: 99 }));

      resyncSideNav([aGroup({ id: 1 }), aGroup({ id: 2 })]);

      expect(service.activeGroupId()).toBe(1);
      expect(navigate).not.toHaveBeenCalled();
    }));

    it('setzt ohne Gruppen die Platzhalter-Gruppe und leitet zur Ersteinrichtung', fakeAsync(() => {
      givenActive(aGroup({ id: 1 }));

      resyncSideNav([]);

      expect(service.activeGroup()).toEqual(Init.DEFAULT_GROUP);
      expect(service.hasNoGroups()).toBeTrue();
      expect(navigate).toHaveBeenCalledWith('/onboarding/start', { replaceUrl: true });
    }));

    it('verlässt die Ersteinrichtung, wenn nach einer Zeit ohne Gruppen wieder eine Gruppe existiert (z. B. Einladung offline erhalten)', fakeAsync(() => {
      givenActive(Init.DEFAULT_GROUP);
      service.hasNoGroups.set(true);
      const wg = aGroup({ id: 5, name: 'WG' });

      resyncSideNav([wg]);

      expect(service.activeGroup()).toEqual(jasmine.objectContaining({ id: 5, name: 'WG' }));
      expect(service.hasNoGroups()).toBeFalse();
      expect(navigate).toHaveBeenCalledWith('/domains/tabs/overview', { replaceUrl: true });
    }));

    it('lässt Seitenleiste und aktive Gruppe bei einem Fehler unverändert', fakeAsync(() => {
      spyOn(console, 'warn');
      const { sideNav, wg } = givenGroups();
      givenActive(wg);

      service.getGroupsForSideNav({ silent: true });
      http.expectOne(`${api}/sidenav`).flush('Server error', serverError);
      flushMicrotasks();

      expect(service.groupsSideNav()).toBe(sideNav);
      expect(service.activeGroup()).toBe(wg);
      expect(navigate).not.toHaveBeenCalled();
    }));

    it('verwirft eine überholte Seitenleisten-Antwort (isCurrent beim Eintreffen false)', fakeAsync(() => {
      const { sideNav, wg } = givenGroups();
      givenActive(wg);

      resyncSideNav([aGroup({ id: 9 })], () => false);

      expect(service.groupsSideNav()).toBe(sideNav);
      expect(service.activeGroup()).toBe(wg);
    }));

    it('Übersicht: ersetzt bei Erfolg, bleibt bei Fehler oder überholter Antwort unverändert', () => {
      spyOn(console, 'warn');
      const { overview } = givenGroups();
      const loaded = [anOverview(aGroup({ id: 7 }))];

      service.getGroupsForOverview({ silent: true });
      http.expectOne(`${api}/overview`).flush('Server error', serverError);
      expect(service.groupOverviewList()).toBe(overview);

      service.getGroupsForOverview({ silent: true, isCurrent: () => false });
      http.expectOne(`${api}/overview`).flush(loaded);
      expect(service.groupOverviewList()).toBe(overview);

      service.getGroupsForOverview({ silent: true, isCurrent: () => true });
      http.expectOne(`${api}/overview`).flush(loaded);
      expect(service.groupOverviewList()).toEqual(loaded);
    });

    it('Mitglieder: ersetzt bei Erfolg, bleibt bei Fehler unverändert (kein Platzhalter)', () => {
      spyOn(console, 'warn');
      const current = someMembers({ id: 1 });
      service.groupMembers.set(current);

      service.getGroupMembers(1, { silent: true });
      http.expectOne(`${api}/members/1`).flush(notOwnerOfGroup, forbidden);
      expect(service.groupMembers()).toBe(current);

      const loaded = someMembers({ id: 1, ownerName: 'Ben' });
      service.getGroupMembers(1, { silent: true });
      http.expectOne(`${api}/members/1`).flush(loaded);
      expect(service.groupMembers()).toEqual(loaded);
    });

    it('Mitglieder: verwirft die Antwort für Gruppe 1, wenn inzwischen die Mitglieder von Gruppe 2 geöffnet sind', () => {
      service.groupMembers.set(someMembers({ id: 1 }));

      service.getGroupMembers(1, { silent: true });
      const opened = someMembers({ id: 2 });
      service.groupMembers.set(opened);
      http.expectOne(`${api}/members/1`).flush(someMembers({ id: 1, ownerName: 'Ben' }));

      expect(service.groupMembers()).toBe(opened);
    });

    it('Mitglieder: verwirft eine überholte Antwort (isCurrent false, z. B. Nutzerwechsel)', () => {
      const current = someMembers({ id: 1 });
      service.groupMembers.set(current);

      service.getGroupMembers(1, { silent: true, isCurrent: () => false });
      http.expectOne(`${api}/members/1`).flush(someMembers({ id: 1, ownerName: 'Ben' }));

      expect(service.groupMembers()).toBe(current);
    });

    it('activeGroupId löst einen Effect nur bei Gruppenwechsel aus, nicht bei Umbenennung', () => {
      const runs: number[] = [];
      TestBed.runInInjectionContext(() => effect(() => { runs.push(service.activeGroupId()); }));
      service.setActiveGroup(aGroup({ id: 1, name: 'WG' }));
      TestBed.flushEffects();

      service.setActiveGroup(aGroup({ id: 1, name: 'Neue WG' }));
      TestBed.flushEffects();
      service.setActiveGroup(aGroup({ id: 2, name: 'Urlaub' }));
      TestBed.flushEffects();

      expect(runs).toEqual([1, 2]);
    });
  });

  describe('Laden', () => {
    it('lädt die Gruppenübersicht', () => {
      const loaded = [anOverview(aGroup())];

      service.getGroupsForOverview();
      http.expectOne(`${api}/overview`).flush(loaded);

      expect(service.groupOverviewList()).toEqual(loaded);
    });

    it('leert die Gruppenübersicht bei einem Ladefehler', () => {
      service.groupOverviewList.set([anOverview(aGroup())]);

      service.getGroupsForOverview();
      http.expectOne(`${api}/overview`).flush('Server error', { status: 500, statusText: 'Server Error' });

      expect(service.groupOverviewList()).toEqual([]);
    });

    it('lädt die Mitglieder der Gruppe', () => {
      const members = someMembers();

      service.getGroupMembers(1);
      http.expectOne(`${api}/members/1`).flush(members);

      expect(service.groupMembers()).toEqual(members);
    });

    it('setzt die Platzhalter-Mitglieder bei einem Ladefehler', () => {
      service.groupMembers.set(someMembers());

      service.getGroupMembers(1);
      http.expectOne(`${api}/members/1`).flush(notOwnerOfGroup, forbidden);

      expect(service.groupMembers()).toEqual(Init.DEFAULT_GROUP_MEMBERS);
    });

    // DIV-80: Ladezustand des Mitglieder-Sheets
    describe('getGroupMembers – Ergebnis', () => {
      it('meldet true, wenn die Antwort übernommen wurde', async () => {
        const result = service.getGroupMembers(1);
        http.expectOne(`${api}/members/1`).flush(someMembers());

        expect(await result).toBeTrue();
      });

      it('meldet false bei einem Fehler (Zustand wie bisher Platzhalter)', async () => {
        const result = service.getGroupMembers(1);
        http.expectOne(`${api}/members/1`).flush(notOwnerOfGroup, forbidden);

        expect(await result).toBeFalse();
        expect(service.groupMembers()).toEqual(Init.DEFAULT_GROUP_MEMBERS);
      });

      it('meldet false und lässt den Zustand unverändert, wenn isCurrent die Antwort verwirft', async () => {
        const current = someMembers({ id: 2 });
        service.groupMembers.set(current);

        const result = service.getGroupMembers(1, { isCurrent: () => false });
        http.expectOne(`${api}/members/1`).flush(someMembers({ id: 1 }));

        expect(await result).toBeFalse();
        expect(service.groupMembers()).toBe(current);
      });

      it('meldet false bei einem Netzwerkfehler, der von isCurrent verworfen wird, ohne den Zustand zu ändern', async () => {
        const current = someMembers({ id: 2 });
        service.groupMembers.set(current);

        const result = service.getGroupMembers(1, { isCurrent: () => false });
        http.expectOne(`${api}/members/1`).error(new ProgressEvent('error'));

        expect(await result).toBeFalse();
        expect(service.groupMembers()).toBe(current);
      });
    });

    // DIV-135: Mitgliedschaftsbeginn aus dem erweiterten DTO (DIV-134)
    describe('Mitgliedschaftsbeginn', () => {
      const withStarts = (): GroupMembers => someMembers({
        ownerMembershipStart: '2026-01-01',
        members: [{ id: 30, userName: 'Ben', membershipStart: '2026-10-01' }, { id: 40, userName: 'Cleo', membershipStart: null }],
      });

      it('übernimmt die Beginne aus GET unverändert als String', () => {
        service.getGroupMembers(1);
        http.expectOne(`${api}/members/1`).flush(withStarts());

        expect(service.groupMembers().ownerMembershipStart).toBe('2026-01-01');
        expect(service.groupMembers().members.map(member => member.membershipStart)).toEqual(['2026-10-01', null]);
      });

      it('groupMembersWithOwner trägt den Beginn des Owners in der Owner-Zeile', () => {
        service.groupMembers.set(withStarts());

        expect(service.groupMembersWithOwner().map(member => [member.id, member.membershipStart])).toEqual([
          [1, '2026-01-01'], [30, '2026-10-01'], [40, null],
        ]);
      });
    });

    // DIV-135: stilles Neuladen nach eigenem Owner-Wechsel darf einen neueren lokalen Stand nicht überschreiben
    describe('getGroupMembers – discardIfChanged', () => {
      const anna = (membershipStart: string) => ({ id: 30, userName: 'Anna', membershipStart });

      it('verwirft die Antwort, wenn sich die Liste vor dem Eintreffen geändert hat', async () => {
        service.groupMembers.set(someMembers({ members: [anna('2026-01-01')] }));
        const updatesBefore = service.memberUpdated();

        const result = service.getGroupMembers(1, { silent: true, discardIfChanged: true });
        service.groupMembers.update(members => applyMembersChange(members, someMembers({ members: [anna('2026-10-01')] })));
        const live = service.groupMembers();
        http.expectOne(`${api}/members/1`).flush(someMembers({ members: [anna('2026-01-01')] }));

        expect(await result).toBeFalse();
        expect(service.groupMembers()).toBe(live);
        expect(service.groupMembers().members[0].membershipStart).toBe('2026-10-01');
        expect(service.memberUpdated()).toBe(updatesBefore);
      });

      it('übernimmt die Antwort, wenn sich die Liste nicht geändert hat', async () => {
        service.groupMembers.set(someMembers({ members: [anna('2026-01-01')] }));
        const loaded = someMembers({ ownerMembershipStart: '2025-12-01', members: [anna('2026-01-01')] });

        const result = service.getGroupMembers(1, { silent: true, discardIfChanged: true });
        http.expectOne(`${api}/members/1`).flush(loaded);

        expect(await result).toBeTrue();
        expect(service.groupMembers()).toEqual(loaded);
      });

      it('übernimmt ohne die Option wie bisher auch nach einer zwischenzeitlichen Änderung', async () => {
        service.groupMembers.set(someMembers({ members: [anna('2026-01-01')] }));
        const loaded = someMembers({ members: [anna('2026-01-01')] });

        const result = service.getGroupMembers(1, { silent: true });
        service.groupMembers.update(members => applyMembersChange(members, someMembers({ members: [anna('2026-10-01')] })));
        http.expectOne(`${api}/members/1`).flush(loaded);

        expect(await result).toBeTrue();
        expect(service.groupMembers()).toEqual(loaded);
      });
    });

    it('lädt die Mitgliedschaftszeiträume des Nutzers in der Gruppe', () => {
      const history = [{ startDate: REFERENCE_DATE, endDate: REFERENCE_DATE, groupId: 1, userId: 2 }];

      service.getGroupMembershipHistoryForGroupAndUser(aGroup({ id: 1 }));
      http.expectOne(`${api}/history-by-group-and-user/1`).flush(history);

      expect(service.groupMembershipHistory()).toEqual(history);
    });

    it('leert die Mitgliedschaftszeiträume bei einem Ladefehler', () => {
      service.groupMembershipHistory.set([{ startDate: REFERENCE_DATE, endDate: REFERENCE_DATE, groupId: 1, userId: 2 }]);

      service.getGroupMembershipHistoryForGroupAndUser(aGroup({ id: 1 }));
      http.expectOne(`${api}/history-by-group-and-user/1`).flush('Server error', { status: 500, statusText: 'Server Error' });

      expect(service.groupMembershipHistory()).toEqual([]);
    });
  });

  describe('addGroup', () => {
    it('fügt die neue Gruppe nach dem Speichern in beide Listen ein, macht sie aktiv und speichert sie (ohne zu navigieren)', async () => {
      const { sideNav, overview } = givenGroups();
      const newGroup = aNewGroup({ name: 'Verein' });

      const result = service.addGroup(newGroup);
      const req = http.expectOne(`${api}/add`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual(newGroup);
      req.flush({ id: 4, name: 'Verein', dateCreated: REFERENCE_DATE });

      // ohne currencyCode in der Antwort (Backend vor DIV-77) gilt EUR; neue Gruppe hat noch keine Buchungen
      const created = { id: 4, name: 'Verein', dateCreated: REFERENCE_DATE, currencyCode: 'EUR' };
      expect(await result).toBe('ok');
      expect(service.groupsSideNav()).toEqual([...sideNav, created]);
      expect(service.groupOverviewList()).toEqual([...overview,
        { ...created, ownerName: 'Anna', ownerId: me.id, memberCount: 0, hasBookings: false }]);
      expect(service.activeGroup()).toEqual(jasmine.objectContaining(created));
      // DIV-112: als ACTIVE_GROUP gespeichert, damit ein Neustart nach der Ersteinrichtung in dieser Gruppe startet
      expect(await storage.getItem<Group>('ACTIVE_GROUP')).toEqual(jasmine.objectContaining({ id: 4, name: 'Verein' }));
      expect(navigate).not.toHaveBeenCalled();
      expect(alerts.showToast).not.toHaveBeenCalled();
    });

    // DIV-133: Gruppenbeginn aus der Antwort in Seitenleiste, Übersicht, aktive Gruppe und ACTIVE_GROUP
    it('übernimmt den Gruppenbeginn der Antwort in beide Listen und die aktive Gruppe', async () => {
      const result = service.addGroup(aNewGroup({ name: 'WG' }));
      http.expectOne(`${api}/add`).flush(aGroup({ id: 4, name: 'WG', currencyCode: 'EUR', startDate: '2026-12-01' }));

      expect(await result).toBe('ok');
      expect(service.groupsSideNav()[0].startDate).toBe('2026-12-01');
      expect(service.groupOverviewList()[0].startDate).toBe('2026-12-01');
      expect(service.activeGroup().startDate).toBe('2026-12-01');
      expect(await storage.getItem<Group>('ACTIVE_GROUP')).toEqual(jasmine.objectContaining({ startDate: '2026-12-01' }));
    });

    it('sendet genau einen POST mit Name und gewählter Währung (DIV-114)', async () => {
      const result = service.addGroup(aNewGroup({ name: 'Reisekasse', currencyCode: 'CHF' }));
      const req = http.expectOne(`${api}/add`);

      expect(req.request.body).toEqual(jasmine.objectContaining({ name: 'Reisekasse', currencyCode: 'CHF' }));
      req.flush(aGroup({ id: 4, name: 'Reisekasse', currencyCode: 'CHF' }));
      expect(await result).toBe('ok');
    });

    it('lässt beide Listen und die aktive Gruppe bei einem Fehler unverändert, meldet error und zeigt einen Hinweis', async () => {
      const { wg, sideNav, overview } = givenGroups();
      service.activeGroup.set(wg);

      const result = service.addGroup(aNewGroup());
      http.expectOne(`${api}/add`).flush('Server error', { status: 500, statusText: 'Server Error' });

      expect(await result).toBe('error');
      expect(service.groupsSideNav()).toEqual(sideNav);
      expect(service.groupOverviewList()).toEqual(overview);
      expect(service.activeGroup()).toBe(wg);
      expect(navigate).not.toHaveBeenCalled();
      expect(alerts.showToast).toHaveBeenCalledOnceWith('alerts.group.error.add_group');
    });

    it('meldet bei einem Netzwerkfehler error (weist nicht zurück)', async () => {
      const result = service.addGroup(aNewGroup());
      http.expectOne(`${api}/add`).error(new ProgressEvent('error'));

      expect(await result).toBe('error');
    });

    // DIV-133: Gruppenbeginn beim Anlegen
    describe('Gruppenbeginn (DIV-133)', () => {
      const requested = aNewGroup({ name: 'WG', startDate: '2026-12-01' });
      const startAlert = (kind: string) =>
        [`alerts.group.${kind}.header`, `alerts.group.${kind}.message`] as const;

      it('ohne Auswahl: Request-Body ohne startDate; mit Auswahl: mit startDate', async () => {
        const ohne = service.addGroup(aNewGroup({ name: 'WG' }));
        const req1 = http.expectOne(`${api}/add`);
        // exakt Name und Währung: keine Platzhalter-ID, kein Gründungsdatum, kein startDate
        expect(req1.request.body).toEqual({ name: 'WG', currencyCode: 'EUR' });
        req1.flush(aGroup({ id: 4, name: 'WG', startDate: '2026-12-20' }));
        expect(await ohne).toBe('ok');

        const mit = service.addGroup(requested);
        const req2 = http.expectOne(`${api}/add`);
        expect(req2.request.body).toEqual({ name: 'WG', currencyCode: 'EUR', startDate: '2026-12-01' });
        req2.flush(aGroup({ id: 5, name: 'WG', startDate: '2026-12-01' }));
        expect(await mit).toBe('ok');

        expect(alerts.showErrorAlert).not.toHaveBeenCalled();
      });

      it('400 GROUP_START_DATE_INVALID: eigener Hinweis, State unverändert, error (AC5)', async () => {
        const { wg, sideNav, overview } = givenGroups();
        service.activeGroup.set(wg);

        const result = service.addGroup(requested);
        http.expectOne(`${api}/add`).flush(
          { code: 'GROUP_START_DATE_INVALID', message: 'Group start date must not be in the future' },
          { status: 400, statusText: 'Bad Request' });

        expect(await result).toBe('error');
        expect(service.groupsSideNav()).toEqual(sideNav);
        expect(service.groupOverviewList()).toEqual(overview);
        expect(service.activeGroup()).toBe(wg);
        expect(alerts.showToast).toHaveBeenCalledOnceWith('alerts.group.error.start_date_invalid');
      });

      [
        { fall: '400 ohne Code', body: { message: 'egal' }, status: 400 },
        { fall: '400 mit Text-Body (älteres Backend)', body: 'Group start date must not be in the future', status: 400 },
        { fall: '400 mit null', body: null, status: 400 },
      ].forEach(({ fall, body, status }) => {
        it(`${fall}: generischer Hinweis`, async () => {
          const result = service.addGroup(requested);
          http.expectOne(`${api}/add`).flush(body, { status, statusText: 'Bad Request' });

          expect(await result).toBe('error');
          expect(alerts.showToast).toHaveBeenCalledOnceWith('alerts.group.error.add_group');
        });
      });

      it('Netzwerkfehler (ProgressEvent): generischer Hinweis', async () => {
        const result = service.addGroup(requested);
        http.expectOne(`${api}/add`).error(new ProgressEvent('error'));

        expect(await result).toBe('error');
        expect(alerts.showToast).toHaveBeenCalledOnceWith('alerts.group.error.add_group');
      });

      it('Beginn fehlt in der Antwort: Gruppe bleibt (ok), Alert „nicht gespeichert“, genau ein Request (AC6)', async () => {
        const result = service.addGroup(requested);
        http.expectOne(`${api}/add`).flush(aGroup({ id: 4, name: 'WG', currencyCode: 'EUR' }));

        expect(await result).toBe('ok');
        expect(service.groupsSideNav().map(g => g.id)).toEqual([4]);
        expect(service.groupOverviewList().map(g => g.id)).toEqual([4]);
        expect(service.activeGroup().id).toBe(4);
        expect('startDate' in service.activeGroup()).toBeFalse();
        expect(alerts.showErrorAlert).toHaveBeenCalledOnceWith(...startAlert('start_date_not_saved'));
        expect(alerts.showToast).not.toHaveBeenCalled();
        // afterEach http.verify(): kein zweiter Request, kein DELETE
      });

      it('Beginn weicht ab: Gruppe mit dem gespeicherten Beginn übernommen, Alert mit Datum', async () => {
        const instant = spyOn(TestBed.inject(TranslateService), 'instant').and.callThrough();

        const result = service.addGroup(requested);
        http.expectOne(`${api}/add`).flush(aGroup({ id: 4, name: 'WG', startDate: '2026-12-20' }));

        expect(await result).toBe('ok');
        expect(service.activeGroup().startDate).toBe('2026-12-20');
        expect(service.groupOverviewList()[0].startDate).toBe('2026-12-20');
        expect(alerts.showErrorAlert).toHaveBeenCalledOnceWith(...startAlert('start_date_differs'));
        expect(instant).toHaveBeenCalledWith('alerts.group.start_date_differs.message', { date: '20.12.2026' });
        expect(instant).not.toHaveBeenCalledWith('alerts.group.start_date_not_saved.message');
      });

      it('Beginn wie gewünscht: kein Alert', async () => {
        const result = service.addGroup(requested);
        http.expectOne(`${api}/add`).flush(aGroup({ id: 4, name: 'WG', startDate: '2026-12-01' }));

        expect(await result).toBe('ok');
        expect(alerts.showErrorAlert).not.toHaveBeenCalled();
      });
    });
  });

  describe('activeGroupIcon (DIV-127)', () => {
    it('folgt Mitgliederzahl der Übersicht und aktiver Gruppe; ohne Übersichtseintrag person-outline', () => {
      service.setActiveGroup(aGroup({ id: 1, name: 'WG' }));
      expect(service.activeGroupIcon()).withContext('Übersicht leer').toBe('person-outline');

      service.groupOverviewList.set([aGroupOverview({ id: 1, memberCount: 2 }), aGroupOverview({ id: 2, memberCount: 0 })]);
      expect(service.activeGroupIcon()).toBe('people-outline');

      service.setActiveGroup(aGroup({ id: 2, name: 'Allein' }));
      expect(service.activeGroupIcon()).withContext('Gruppenwechsel').toBe('person-outline');

      service.groupOverviewList.set([aGroupOverview({ id: 2, memberCount: 1 })]);
      expect(service.activeGroupIcon()).withContext('Mitglied beigetreten').toBe('people-outline');
    });
  });

  describe('addJoinedGroup (DIV-127)', () => {
    const overviewUrl = `${api}/overview`;
    const sideNavUrl = `${api}/sidenav`;
    // wie die Antwort von acceptInvitation: GroupSideNavDto mit Owner
    const joined = (overrides: Partial<JoinedGroupDto> = {}): JoinedGroupDto => ({
      id: 42, name: 'Urlaub Norwegen', dateCreated: REFERENCE_DATE, currencyCode: 'NOK',
      userDto: { id: 9, userName: 'Montse' }, ...overrides,
    });
    const joinedSideNav: Group = { id: 42, name: 'Urlaub Norwegen', dateCreated: REFERENCE_DATE, currencyCode: 'NOK' };
    const provisional: GroupOverview = {
      id: 42, name: 'Urlaub Norwegen', dateCreated: REFERENCE_DATE, ownerName: 'Montse', ownerId: 9,
      memberCount: 1, currencyCode: 'NOK',
    };

    it('hängt die Gruppe an Seitenleiste und Übersicht (vorläufig mit Owner) an, macht sie aktiv und speichert sie', async () => {
      const { wg, sideNav, overview } = givenGroups();
      service.activeGroup.set(wg);

      service.addJoinedGroup(joined());

      expect(service.groupsSideNav()).toEqual([...sideNav, joinedSideNav]);
      expect(service.groupOverviewList()).toEqual([...overview, provisional]);
      expect(service.activeGroup()).toEqual(jasmine.objectContaining(joinedSideNav));
      expect(await storage.getItem<Group>('ACTIVE_GROUP')).toEqual(jasmine.objectContaining({ id: 42 }));
      expect(navigate).not.toHaveBeenCalled();
      expect(alerts.showToast).not.toHaveBeenCalled();

      // still nachladen: echte Mitgliederzahl und hasBookings kommen von dort
      const real = { ...provisional, memberCount: 2, hasBookings: true };
      http.expectOne(overviewUrl).flush([...overview, real]);
      expect(service.groupOverviewList()).toEqual([...overview, real]);
    });

    it('übernimmt den Gruppenbeginn in Seitenleiste, vorläufige Übersicht und aktive Gruppe (DIV-133)', () => {
      service.addJoinedGroup(joined({ startDate: '2019-01-01' }));
      http.expectOne(overviewUrl).flush([]);

      expect(service.groupsSideNav()[0].startDate).toBe('2019-01-01');
      expect(service.activeGroup().startDate).toBe('2019-01-01');
    });

    it('übernimmt den Gruppenbeginn in den vorläufigen Übersichtseintrag (DIV-133)', () => {
      service.addJoinedGroup(joined({ startDate: '2019-01-01' }));

      expect(service.groupOverviewList()[0].startDate).toBe('2019-01-01');
      http.expectOne(overviewUrl).flush([]);
    });

    it('ohne Währung in der Antwort gilt EUR', () => {
      service.addJoinedGroup(joined({ currencyCode: undefined }));
      http.expectOne(overviewUrl).flush([]);

      expect(service.groupsSideNav()[0].currencyCode).toBe('EUR');
      expect(service.activeCurrency()).toBe('EUR');
    });

    it('scheitert das Nachladen, bleibt der vorläufige Eintrag mit korrektem Admin stehen', () => {
      spyOn(console, 'warn');
      const { overview } = givenGroups();

      service.addJoinedGroup(joined());
      http.expectOne(overviewUrl).flush('boom', { status: 500, statusText: 'Server Error' });

      expect(service.groupOverviewList()).toEqual([...overview, provisional]);
      expect(alerts.showToast).not.toHaveBeenCalled();
    });

    it('schon geladen (paralleler Resync): kein Duplikat in Seitenleiste und Übersicht', () => {
      const already = anOverview(joinedSideNav, { memberCount: 3, ownerName: 'Montse', ownerId: 9 });
      service.groupsSideNav.set([joinedSideNav]);
      service.groupOverviewList.set([already]);

      service.addJoinedGroup(joined());
      http.expectOne(overviewUrl).flush([already]);

      expect(ids(service.groupsSideNav())).toEqual([42]);
      expect(service.groupOverviewList()).toEqual([already]);
      expect(service.activeGroupId()).toBe(42);
    });

    it('ein vor dem Beitritt laufender Sidenav-Abruf wird verworfen und neu geladen', fakeAsync(() => {
      service.getGroupsForSideNav();
      const olderLoad = http.expectOne(sideNavUrl);

      service.addJoinedGroup(joined());
      http.expectOne(overviewUrl).flush([provisional]);
      olderLoad.flush([aGroup({ id: 1 })]);
      flushMicrotasks();

      expect(ids(service.groupsSideNav())).toEqual([42]);
      expect(service.activeGroupId()).toBe(42);
      http.expectOne(sideNavUrl).flush([aGroup({ id: 1 }), joinedSideNav]);
      flushMicrotasks();
      expect(ids(service.groupsSideNav())).toEqual([1, 42]);
      expect(service.activeGroupId()).toBe(42);
    }));

    // Regression Codex-Review 1 (Plan), F-001: veraltete Übersichtsantwort
    it('ein vor dem Beitritt gestarteter Übersichtsabruf, der zuletzt antwortet, entfernt die Gruppe nicht', () => {
      const { overview } = givenGroups();
      service.getGroupsForOverview();
      const olderLoad = http.expectOne(overviewUrl);

      service.addJoinedGroup(joined());
      const real = { ...provisional, memberCount: 2 };
      http.expectOne(overviewUrl).flush([...overview, real]);
      olderLoad.flush(overview);

      expect(service.groupOverviewList()).toEqual([...overview, real]);
    });

    it('ein vor dem Beitritt gestarteter Übersichtsabruf, der mit Fehler antwortet, leert die Liste nicht', () => {
      spyOn(console, 'error');
      const { overview } = givenGroups();
      service.getGroupsForOverview();
      const olderLoad = http.expectOne(overviewUrl);

      service.addJoinedGroup(joined());
      const newerLoad = http.expectOne(overviewUrl);
      olderLoad.flush('boom', { status: 500, statusText: 'Server Error' });

      expect(service.groupOverviewList()).toEqual([...overview, provisional]);
      newerLoad.flush([...overview, provisional]);
    });
  });

  // Regression Codex-Implementierungsreview DIV-127, F-001: Beitritt mit unbekanntem Ausgang, danach „bereits Mitglied“
  describe('reloadAfterConfirmedJoin (DIV-127)', () => {
    const overviewUrl = `${api}/overview`;
    const sideNavUrl = `${api}/sidenav`;
    const wg = aGroup({ id: 1, name: 'WG' });
    const urlaub = aGroup({ id: 42, name: 'Urlaub Norwegen' });

    it('lädt Seitenleiste und Übersicht still nach', fakeAsync(() => {
      service.reloadAfterConfirmedJoin();

      http.expectOne(sideNavUrl).flush([wg, urlaub]);
      http.expectOne(overviewUrl).flush([anOverview(wg), anOverview(urlaub)]);
      flushMicrotasks();

      expect(ids(service.groupsSideNav())).toEqual([1, 42]);
      expect(ids(service.groupOverviewList())).toEqual([1, 42]);
      expect(navigate).not.toHaveBeenCalled();
    }));

    it('ein vor dem Commit gestarteter Resync, der zuletzt antwortet, entfernt die Gruppe nicht wieder', fakeAsync(() => {
      service.groupsSideNav.set([wg]);
      service.groupOverviewList.set([anOverview(wg)]);
      // Resync vor dem Beitritt: Sein Stand kennt Gruppe 42 noch nicht
      service.getGroupsForSideNav({ silent: true });
      service.getGroupsForOverview({ silent: true });
      const olderSideNav = http.expectOne(sideNavUrl);
      const olderOverview = http.expectOne(overviewUrl);

      service.reloadAfterConfirmedJoin();
      const [newerSideNav] = http.match(sideNavUrl);
      const [newerOverview] = http.match(overviewUrl);
      newerSideNav.flush([wg, urlaub]);
      newerOverview.flush([anOverview(wg), anOverview(urlaub)]);
      flushMicrotasks();
      expect(ids(service.groupsSideNav())).toEqual([1, 42]);

      olderSideNav.flush([wg]);
      olderOverview.flush([anOverview(wg)]);
      flushMicrotasks();

      expect(ids(service.groupsSideNav())).withContext('ältere Sidenav-Antwort verworfen').toEqual([1, 42]);
      expect(ids(service.groupOverviewList())).withContext('ältere Übersichtsantwort verworfen').toEqual([1, 42]);
      // die verworfene Sidenav-Antwort lädt neu (Verhalten von getGroupsForSideNav)
      http.expectOne(sideNavUrl).flush([wg, urlaub]);
      flushMicrotasks();
      expect(ids(service.groupsSideNav())).toEqual([1, 42]);
    }));
  });

  describe('getGroupsForOverview – letzter Abruf gewinnt (DIV-127)', () => {
    const overviewUrl = `${api}/overview`;

    it('ein einzelner Abruf übernimmt die Antwort wie bisher', () => {
      service.getGroupsForOverview();
      http.expectOne(overviewUrl).flush([aGroupOverview({ id: 5 })]);

      expect(ids(service.groupOverviewList())).toEqual([5]);
    });

    it('antwortet der ältere von zwei Abrufen zuerst, wirkt nur der neuere', () => {
      service.getGroupsForOverview();
      service.getGroupsForOverview();
      const [older, newer] = http.match(overviewUrl);

      older.flush([aGroupOverview({ id: 1 })]);
      expect(service.groupOverviewList()).toEqual([]);
      newer.flush([aGroupOverview({ id: 2 })]);
      expect(ids(service.groupOverviewList())).toEqual([2]);
    });
  });

  describe('updateGroup', () => {
    it('benennt die aktive Gruppe nach dem Speichern in beiden Listen um und speichert sie neu', async () => {
      const { wg, urlaub, overview } = givenGroups();
      service.activeGroup.set(wg);
      const renamed = { ...wg, name: 'Wohngemeinschaft' };

      const result = service.updateGroup(renamed);
      const req = http.expectOne(`${api}/update`);
      expect(req.request.method).toBe('PUT');
      expect(req.request.body).toEqual(renamed);
      req.flush(renamed);

      expect(await result).toBe('ok');
      expect(service.groupsSideNav()).toEqual([renamed, urlaub]);
      expect(service.groupOverviewList()).toEqual([{ ...overview[0], name: 'Wohngemeinschaft' }, overview[1], overview[2]]);
      expect(service.activeGroup()).toEqual(jasmine.objectContaining({ id: 1, name: 'Wohngemeinschaft' }));
      expect(await storage.getItem('ACTIVE_GROUP')).toEqual(jasmine.objectContaining({ id: 1, name: 'Wohngemeinschaft' }));
    });

    it('übernimmt die Währung der Antwort in Seitenleiste, Übersicht und aktive Gruppe; hasBookings bleibt (DIV-77)', async () => {
      const { wg, urlaub, overview } = givenGroups();
      service.groupOverviewList.set([{ ...overview[0], currencyCode: 'EUR', hasBookings: true }, overview[1], overview[2]]);
      service.activeGroup.set({ ...wg, currencyCode: 'EUR' });

      const result = service.updateGroup({ ...wg, currencyCode: 'USD' });
      http.expectOne(`${api}/update`).flush({ ...wg, currencyCode: 'USD' });

      expect(await result).toBe('ok');
      expect(service.groupsSideNav()).toEqual([{ ...wg, currencyCode: 'USD' }, urlaub]);
      expect(service.groupOverviewList()[0]).toEqual({ ...overview[0], currencyCode: 'USD', hasBookings: true });
      expect(service.activeCurrency()).toBe('USD');
      expect(await storage.getItem('ACTIVE_GROUP')).toEqual(jasmine.objectContaining({ id: wg.id, currencyCode: 'USD' }));
    });

    it('lässt die aktive Gruppe unverändert, wenn eine andere Gruppe umbenannt wird', () => {
      const { wg, urlaub } = givenGroups();
      service.activeGroup.set(wg);

      service.updateGroup({ ...urlaub, name: 'Sommerurlaub' });
      http.expectOne(`${api}/update`).flush({ ...urlaub, name: 'Sommerurlaub' });

      expect(service.groupsSideNav()[1].name).toBe('Sommerurlaub');
      expect(service.activeGroup()).toBe(wg);
    });

    it('lässt beide Listen bei einem Fehler unverändert, meldet „error“ und zeigt einen Hinweis', async () => {
      const { wg, sideNav, overview } = givenGroups();
      service.activeGroup.set(wg);

      const result = service.updateGroup({ ...wg, name: 'Wohngemeinschaft' });
      http.expectOne(`${api}/update`).flush(notOwnerOfGroup, forbidden);

      expect(await result).toBe('error');
      expect(service.groupsSideNav()).toEqual(sideNav);
      expect(service.groupOverviewList()).toEqual(overview);
      expect(service.activeGroup()).toBe(wg);
      expect(alerts.showToast).toHaveBeenCalledOnceWith('alerts.group.error.update_group');
    });

    // DIV-77/DIV-108: Währungswechsel ohne Bestätigung bei vorhandenen Buchungen (Code, Vertrag S1)
    it('409 CURRENCY_CHANGE_CONFIRMATION_REQUIRED: meldet confirmation-required ohne Hinweis, ändert nichts außer hasBookings der Gruppe', async () => {
      const { wg, urlaub, sideNav, overview } = givenGroups();
      service.activeGroup.set({ ...wg, currencyCode: 'EUR' });
      const activeBefore = service.activeGroup();

      const result = service.updateGroup({ ...wg, currencyCode: 'USD' });
      const req = http.expectOne(`${api}/update`);
      expect(req.request.body).toEqual({ ...wg, currencyCode: 'USD' });
      req.flush({ code: 'CURRENCY_CHANGE_CONFIRMATION_REQUIRED', message: 'Changing the currency of a group with bookings requires confirmation' },
        { status: 409, statusText: 'Conflict' });

      expect(await result).toBe('confirmation-required');
      expect(alerts.showToast).not.toHaveBeenCalled();
      expect(service.groupsSideNav()).toEqual(sideNav);
      expect(service.groupOverviewList()).toEqual([{ ...overview[0], hasBookings: true }, overview[1], overview[2]]);
      expect(service.activeGroup()).toBe(activeBefore);
      expect(urlaub.currencyCode).toBeUndefined();
    });

    it('409 ohne Code (z. B. Text-Body): allgemeiner Fehler mit Hinweis, keine Rückfrage', async () => {
      const { wg, overview } = givenGroups();
      service.activeGroup.set({ ...wg, currencyCode: 'EUR' });

      const result = service.updateGroup({ ...wg, currencyCode: 'USD' });
      http.expectOne(`${api}/update`).flush('Changing the currency of a group with bookings requires confirmation',
        { status: 409, statusText: 'Conflict' });

      expect(await result).toBe('error');
      expect(service.groupOverviewList()).toEqual(overview);
      expect(alerts.showToast).toHaveBeenCalledOnceWith('alerts.group.error.update_group');
    });

    it('sendet die Bestätigung mit und übernimmt danach die neue Währung', async () => {
      const { wg } = givenGroups();
      service.activeGroup.set({ ...wg, currencyCode: 'EUR' });

      const result = service.updateGroup({ ...wg, currencyCode: 'GBP', confirmCurrencyChange: true });
      const req = http.expectOne(`${api}/update`);
      expect(req.request.body).toEqual(jasmine.objectContaining({ currencyCode: 'GBP', confirmCurrencyChange: true }));
      req.flush({ ...wg, currencyCode: 'GBP' });

      expect(await result).toBe('ok');
      expect(service.activeCurrency()).toBe('GBP');
      expect(service.groupOverviewList()[0].currencyCode).toBe('GBP');
    });

    it('ein Fehler verwirft keine zwischenzeitliche Änderung (z. B. Live-Event), Regression DIV-1', () => {
      const { wg, urlaub } = givenGroups();

      service.updateGroup({ ...wg, name: 'Wohngemeinschaft' });
      // während der Request läuft, benennt ein anderes Mitglied „Urlaub“ um (update-group-Event)
      service.groupsSideNav.update(groups => groups.map(g => g.id === urlaub.id ? { ...g, name: 'Sommerurlaub' } : g));
      service.groupOverviewList.update(groups => groups.map(g => g.id === urlaub.id ? { ...g, name: 'Sommerurlaub' } : g));
      http.expectOne(`${api}/update`).flush(notOwnerOfGroup, forbidden);

      expect(service.groupsSideNav()[1].name).toBe('Sommerurlaub');
      expect(service.groupOverviewList()[1].name).toBe('Sommerurlaub');
    });
  });

  // DIV-77 (D8): eigene Aufnahme → Seitenleiste und Übersicht still neu laden
  describe('refreshAfterMembershipEvent', () => {
    /** Gruppe, die in diesen Tests nie aktiv ist (DIV-135: dort löst ein fremder Beitritt keinen Trigger aus). */
    const NOT_ACTIVE = 99;

    it('lädt nach der eigenen Aufnahme genau einmal Seitenleiste und Übersicht', () => {
      service.refreshAfterMembershipEvent({ id: NOT_ACTIVE, updatedMember: aUser({ id: me.id }) }, me);

      http.expectOne(`${api}/sidenav`);
      http.expectOne(`${api}/overview`);
    });

    it('lädt nicht bei der Aufnahme eines anderen Mitglieds oder ohne angemeldeten Nutzer', () => {
      service.refreshAfterMembershipEvent({ id: NOT_ACTIVE, updatedMember: aUser({ id: me.id + 1 }) }, me);
      service.refreshAfterMembershipEvent({ id: NOT_ACTIVE, updatedMember: aUser({ id: me.id }) }, undefined);

      http.expectNone(`${api}/sidenav`);
      http.expectNone(`${api}/overview`);
    });

    // Regression überholende Nachrichten (Codex-Review 3 F-001): update-group(USD) kam vor add-group-member(EUR)
    it('korrigiert nach verspätetem Aufnahme-Event mit alter Währung Seitenleiste, Übersicht und aktive Währung', fakeAsync(() => {
      const wg = aGroup({ id: 7, name: 'WG', currencyCode: 'EUR' });
      service.groupsSideNav.set([wg]);
      service.groupOverviewList.set([aGroupOverview({ id: 7, name: 'WG', currencyCode: 'EUR' })]);
      service.activeGroup.set(wg);

      service.refreshAfterMembershipEvent({ id: NOT_ACTIVE, updatedMember: aUser({ id: me.id }) }, me);
      http.expectOne(`${api}/sidenav`).flush([{ ...wg, currencyCode: 'USD' }]);
      http.expectOne(`${api}/overview`).flush([aGroupOverview({ id: 7, name: 'WG', currencyCode: 'USD', hasBookings: true })]);
      flushMicrotasks();

      expect(service.groupsSideNav()[0].currencyCode).toBe('USD');
      expect(service.groupOverviewList()[0].currencyCode).toBe('USD');
      expect(service.activeCurrency()).toBe('USD');
      expect(alerts.showToast).not.toHaveBeenCalled();
    }));

    it('behält bei einem Fehler des stillen Neuladens den Stand, ohne Hinweis', fakeAsync(() => {
      const wg = aGroup({ id: 7, name: 'WG', currencyCode: 'EUR' });
      const overview = [aGroupOverview({ id: 7, currencyCode: 'EUR' })];
      service.groupsSideNav.set([wg]);
      service.groupOverviewList.set(overview);
      service.activeGroup.set(wg);

      service.refreshAfterMembershipEvent({ id: NOT_ACTIVE, updatedMember: aUser({ id: me.id }) }, me);
      http.expectOne(`${api}/sidenav`).flush('boom', { status: 500, statusText: 'Server Error' });
      http.expectOne(`${api}/overview`).flush('boom', { status: 500, statusText: 'Server Error' });
      flushMicrotasks();

      expect(service.groupsSideNav()).toEqual([wg]);
      expect(service.groupOverviewList()).toEqual(overview);
      expect(service.activeCurrency()).toBe('EUR');
      expect(alerts.showToast).not.toHaveBeenCalled();
    }));
  });

  // DIV-135 (T26, AK 7): fremder Beitritt in der aktiven Gruppe → genau ein Refetch über memberUpdated
  describe('refreshAfterMembershipEvent – memberUpdated', () => {
    const wg = aGroup({ id: 7, name: 'WG' });
    beforeEach(() => service.activeGroup.set(wg));

    it('fremder Beitritt in der aktiven Gruppe: memberUpdated genau +1, kein Request', () => {
      const before = service.memberUpdated();

      service.refreshAfterMembershipEvent({ id: wg.id, updatedMember: aUser({ id: me.id + 1 }) }, me);

      expect(service.memberUpdated()).toBe(before + 1);
      http.expectNone(() => true);
    });

    it('fremder Beitritt in einer anderen Gruppe: kein Trigger, kein Request', () => {
      const before = service.memberUpdated();

      service.refreshAfterMembershipEvent({ id: 8, updatedMember: aUser({ id: me.id + 1 }) }, me);

      expect(service.memberUpdated()).toBe(before);
      http.expectNone(() => true);
    });

    it('eigene Aufnahme in die aktive Gruppe: kein Trigger, die zwei stillen Requests wie bisher', () => {
      const before = service.memberUpdated();

      service.refreshAfterMembershipEvent({ id: wg.id, updatedMember: aUser({ id: me.id }) }, me);

      expect(service.memberUpdated()).toBe(before);
      http.expectOne(`${api}/sidenav`);
      http.expectOne(`${api}/overview`);
    });
  });

  // DIV-135, Phase 6b: fremdes Entfernen in der aktiven Gruppe → genau ein Refetch über memberUpdated
  describe('refreshAfterMemberRemoved', () => {
    const wg = aGroup({ id: 7, name: 'WG' });
    beforeEach(() => service.activeGroup.set(wg));

    it('anderes Mitglied aus der aktiven Gruppe entfernt: memberUpdated genau +1, kein Request', () => {
      const before = service.memberUpdated();

      service.refreshAfterMemberRemoved({ id: wg.id, updatedMember: aUser({ id: me.id + 1 }) }, me);

      expect(service.memberUpdated()).toBe(before + 1);
      http.expectNone(() => true);
    });

    it('Entfernen in einer anderen Gruppe: kein Trigger, kein Request', () => {
      const before = service.memberUpdated();

      service.refreshAfterMemberRemoved({ id: 8, updatedMember: aUser({ id: me.id + 1 }) }, me);

      expect(service.memberUpdated()).toBe(before);
      http.expectNone(() => true);
    });

    it('eigene Entfernung aus der aktiven Gruppe: kein Trigger, kein Request', () => {
      const before = service.memberUpdated();

      service.refreshAfterMemberRemoved({ id: wg.id, updatedMember: aUser({ id: me.id }) }, me);

      expect(service.memberUpdated()).toBe(before);
      http.expectNone(() => true);
    });
  });

  // DIV-135 (T27, AK 8): Resync vergleicht die Mitgliedschaftsbeginne der Liste der aktiven Gruppe
  describe('Resync der Mitgliederliste', () => {
    const wg = aGroup({ id: 1, name: 'WG' });
    const anna = (membershipStart: string | null) => ({ id: 30, userName: 'Anna', membershipStart });
    const loaded = (annaStart = '2026-03-01'): GroupMembers =>
      someMembers({ ownerMembershipStart: '2026-01-01', members: [anna(annaStart), { id: 40, userName: 'Ben', membershipStart: '2026-01-01' }] });
    const membersRequest = () => http.expectOne(`${api}/members/1`);
    let before: number;

    beforeEach(() => {
      service.activeGroup.set(wg);
      service.groupMembers.set(loaded());
      before = service.memberUpdated();
    });

    describe('getGroupMembers mit detectMembershipChange', () => {
      const detect = { silent: true, detectMembershipChange: true };

      it('(a) geänderte Mitgliedermenge → +1, Antwort übernommen', async () => {
        const response = someMembers({ ownerMembershipStart: '2026-01-01', members: [anna('2026-03-01')] });

        const result = service.getGroupMembers(1, detect);
        membersRequest().flush(response);

        expect(await result).toBeTrue();
        expect(service.memberUpdated()).toBe(before + 1);
        expect(service.groupMembers()).toEqual(response);
      });

      it('(b) gleiche IDs, anderer Beginn (Anna) → +1', async () => {
        const result = service.getGroupMembers(1, detect);
        membersRequest().flush(loaded('2026-12-10'));

        expect(await result).toBeTrue();
        expect(service.memberUpdated()).toBe(before + 1);
        expect(service.groupMembers().members[0].membershipStart).toBe('2026-12-10');
      });

      it('(c) unverändert → 0', async () => {
        const result = service.getGroupMembers(1, detect);
        membersRequest().flush(loaded());

        expect(await result).toBeTrue();
        expect(service.memberUpdated()).toBe(before);
      });

      it('Fehler → 0, Stand bleibt', async () => {
        const current = service.groupMembers();
        spyOn(console, 'warn');

        const result = service.getGroupMembers(1, detect);
        membersRequest().flush('boom', { status: 500, statusText: 'Server Error' });

        expect(await result).toBeFalse();
        expect(service.memberUpdated()).toBe(before);
        expect(service.groupMembers()).toBe(current);
      });

      it('aktive Gruppe inzwischen gewechselt → 0', async () => {
        const result = service.getGroupMembers(1, detect);
        service.activeGroup.set(aGroup({ id: 2 }));
        membersRequest().flush(loaded('2026-12-10'));

        await result;
        expect(service.memberUpdated()).toBe(before);
      });

      it('ohne die Option → 0 trotz Abweichung', async () => {
        const result = service.getGroupMembers(1, { silent: true });
        membersRequest().flush(loaded('2026-12-10'));

        expect(await result).toBeTrue();
        expect(service.memberUpdated()).toBe(before);
      });
    });

    describe('resyncGroupMembers (d)', () => {
      const isCurrent = () => true;

      it('Liste der aktiven Gruppe: ein GET mit Vergleich', () => {
        service.resyncGroupMembers(isCurrent);
        membersRequest().flush(loaded('2026-12-10'));

        expect(service.memberUpdated()).toBe(before + 1);
      });

      it('Liste einer anderen Gruppe: ein GET wie bisher, kein Vergleich, kein Trigger', () => {
        const urlaub = someMembers({ id: 2, name: 'Urlaub', members: [anna('2026-03-01')] });
        service.groupMembers.set(urlaub);

        service.resyncGroupMembers(isCurrent);
        const response = someMembers({ id: 2, name: 'Urlaub', members: [anna('2026-12-10')] });
        http.expectOne(`${api}/members/2`).flush(response);

        expect(service.memberUpdated()).toBe(before);
        expect(service.groupMembers()).toEqual(response);
      });

      it('Platzhalterliste: kein Request', () => {
        service.groupMembers.set(Init.DEFAULT_GROUP_MEMBERS);

        service.resyncGroupMembers(isCurrent);

        http.expectNone(() => true);
        expect(service.memberUpdated()).toBe(before);
      });

      it('verworfene Sitzung (isCurrent false): Antwort ohne Wirkung', () => {
        const current = service.groupMembers();

        service.resyncGroupMembers(() => false);
        membersRequest().flush(loaded('2026-12-10'));

        expect(service.groupMembers()).toBe(current);
        expect(service.memberUpdated()).toBe(before);
      });
    });

    // Review 2 F-002 / Review 3 F-001 / Review 4 F-001: überholte Resync-Antwort
    describe('zwischenzeitliche Änderung der Liste', () => {
      const ownerChangeToAnna = { groupId: 1, newOwner: { id: 30, userName: 'Anna' } };

      it('Live-Event mit Annas neuem Beginn, danach ältere Antwort: verworfen, kein Trigger, neuer Stand bleibt', async () => {
        const result = service.getGroupMembers(1, { silent: true, detectMembershipChange: true });
        service.groupMembers.update(members => applyMembersChange(members, loaded('2026-12-10')));
        const live = service.groupMembers();
        membersRequest().flush(loaded('2026-03-01'));

        expect(await result).toBeFalse();
        expect(service.memberUpdated()).toBe(before);
        expect(service.groupMembers()).toBe(live);
        expect(service.groupMembers().members[0].membershipStart).toBe('2026-12-10');
      });

      it('Owner-Wechsel dazwischen + verpasste Beginn-Änderung: +1, Live-Stand bleibt; nächstes Laden übernimmt', async () => {
        const result = service.getGroupMembers(1, { silent: true, detectMembershipChange: true });
        service.groupMembers.update(members => applyOwnerChange(members, { groupId: 1, newOwner: { id: 40, userName: 'Ben' } }));
        const live = service.groupMembers();
        membersRequest().flush(loaded('2026-12-10'));

        expect(await result).toBeFalse();
        expect(service.memberUpdated()).toBe(before + 1);
        expect(service.groupMembers()).toBe(live);
        expect(service.groupMembers().members.find(member => member.id === 30)!.membershipStart).toBe('2026-03-01');

        // akzeptierte Einschränkung (Risiko 21): erst das nächste normale Laden (z. B. Öffnen des Sheets) zeigt den Beginn
        service.getGroupMembers(1);
        membersRequest().flush(loaded('2026-12-10'));
        expect(service.groupMembers().members.find(member => member.id === 30)!.membershipStart).toBe('2026-12-10');
      });

      it('add-group-member dazwischen: insgesamt genau +2 (Event und Resync-Erkennung), Live-Stand bleibt', async () => {
        const joined = someMembers({
          ownerMembershipStart: '2026-01-01',
          members: [...loaded().members, { id: 50, userName: 'Cleo', membershipStart: '2026-12-14' }],
        });

        const result = service.getGroupMembers(1, { silent: true, detectMembershipChange: true });
        service.groupMembers.update(members => applyMembersChange(members, joined));
        service.refreshAfterMembershipEvent({ id: 1, updatedMember: { id: 50, userName: 'Cleo' } }, me);
        const live = service.groupMembers();
        membersRequest().flush(joined);

        expect(await result).toBeFalse();
        expect(service.memberUpdated()).toBe(before + 2);
        expect(service.groupMembers()).toBe(live);
      });

      it('fremder memberUpdated-Auslöser dazwischen: Resync löst trotzdem genau +1 aus (gesamt +2)', async () => {
        const result = service.getGroupMembers(1, { silent: true, detectMembershipChange: true });
        service.triggerUpdate();
        service.groupMembers.update(members => applyOwnerChange(members, ownerChangeToAnna));
        const live = service.groupMembers();
        membersRequest().flush(loaded('2026-12-10'));

        expect(await result).toBeFalse();
        expect(service.memberUpdated()).toBe(before + 2);
        expect(service.groupMembers()).toBe(live);
      });

      it('Antwort gleich dem Stand beim Request-Start: 0 Trigger, Live-Stand bleibt', async () => {
        const result = service.getGroupMembers(1, { silent: true, detectMembershipChange: true });
        service.groupMembers.update(members => applyOwnerChange(members, ownerChangeToAnna));
        const live = service.groupMembers();
        membersRequest().flush(loaded());

        expect(await result).toBeFalse();
        expect(service.memberUpdated()).toBe(before);
        expect(service.groupMembers()).toBe(live);
      });

      it('Gruppe inzwischen gewechselt: 0 Trigger trotz abweichender Antwort', async () => {
        const result = service.getGroupMembers(1, { silent: true, detectMembershipChange: true });
        service.groupMembers.update(members => applyOwnerChange(members, ownerChangeToAnna));
        service.activeGroup.set(aGroup({ id: 2 }));
        membersRequest().flush(loaded('2026-12-10'));

        expect(await result).toBeFalse();
        expect(service.memberUpdated()).toBe(before);
      });
    });
  });

  describe('deleteGroup', () => {
    it('entfernt die aktive Gruppe nach dem Löschen aus beiden Listen und macht die erste verbleibende aktiv', async () => {
      const { wg, urlaub } = givenGroups();
      service.activeGroup.set(wg);

      const result = service.deleteGroup(wg);
      const req = http.expectOne(`${api}/delete/1`);
      expect(req.request.method).toBe('DELETE');
      req.flush(null);

      expect(await result).toBeTrue();
      expect(ids(service.groupsSideNav())).toEqual([2]);
      expect(ids(service.groupOverviewList())).toEqual([2, 3]);
      expect(service.activeGroup()).toEqual(jasmine.objectContaining({ id: 2, name: urlaub.name }));
      expect(await storage.getItem('ACTIVE_GROUP')).toEqual(jasmine.objectContaining({ id: 2 }));
    });

    it('setzt nach dem Löschen der letzten Gruppe die Platzhalter-Gruppe aktiv', () => {
      const only = aGroup({ id: 1 });
      service.groupsSideNav.set([only]);
      service.groupOverviewList.set([anOverview(only)]);
      service.activeGroup.set(only);

      service.deleteGroup(only);
      http.expectOne(`${api}/delete/1`).flush(null);

      expect(service.groupsSideNav()).toEqual([]);
      expect(service.groupOverviewList()).toEqual([]);
      expect(service.activeGroup()).toEqual(Init.DEFAULT_GROUP);
    });

    it('lässt beide Listen und die aktive Gruppe bei einem Fehler unverändert, meldet false und zeigt einen Hinweis', async () => {
      const { wg, sideNav, overview } = givenGroups();
      service.activeGroup.set(wg);

      const result = service.deleteGroup(wg);
      http.expectOne(`${api}/delete/1`).flush(notOwnerOfGroup, forbidden);

      expect(await result).toBeFalse();
      expect(service.groupsSideNav()).toEqual(sideNav);
      expect(service.groupOverviewList()).toEqual(overview);
      expect(service.activeGroup()).toBe(wg);
      expect(alerts.showToast).toHaveBeenCalledOnceWith('alerts.group.error.delete_group');
    });
  });

  describe('removeMemberFromGroup', () => {
    const removeMember = (member = aUser()) => ({ id: 1, name: 'WG', member });
    const overviewUrl = `${api}/overview`;

    /** Seitenleiste wie beim App-Start vollständig laden, damit `groupsLoaded()` gilt (nur in `fakeAsync`). */
    function loadSideNav(groups: Group[]): void {
      service.getGroupsForSideNav();
      http.expectOne(`${api}/sidenav`).flush(groups);
      flushMicrotasks();
    }

    it('aktualisiert nach dem Entfernen Mitgliederzahl und geladene Mitgliederliste und meldet die Änderung', async () => {
      const { overview, sideNav } = givenGroups();
      const remaining = [aUser()];
      service.groupMembers.set(someMembers({ id: 1, members: [...remaining, aUser()] }));
      const updatesBefore = service.memberUpdated();
      const dto = removeMember();

      const result = service.removeMemberFromGroup(dto);
      const req = http.expectOne(`${api}/remove-member-from-group`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual(dto);
      req.flush(someMembers({ id: 1, members: remaining }));

      expect(await result).toBeTrue();
      expect(service.groupOverviewList()).toEqual([{ ...overview[0], memberCount: 1 }, overview[1], overview[2]]);
      expect(service.groupsSideNav()).toEqual(sideNav);
      expect(service.groupMembers().members).toEqual(remaining);
      expect(service.memberUpdated()).toBe(updatesBefore + 1);
      expect(navigate).not.toHaveBeenCalled();
    });

    it('entfernt die Gruppe nach dem eigenen Austritt aus Seitenleiste und Übersicht und wechselt die aktive Gruppe', async () => {
      const { wg, urlaub } = givenGroups();
      service.activeGroup.set(wg);

      const result = service.removeMemberFromGroup(removeMember({ id: me.id, userName: me.name }));
      http.expectOne(`${api}/remove-member-from-group`).flush(someMembers({ id: 1, members: [] }));

      expect(await result).toBeTrue();
      expect(ids(service.groupsSideNav())).toEqual([urlaub.id]);
      expect(ids(service.groupOverviewList())).toEqual([2, 3]);
      expect(service.activeGroupId()).toBe(urlaub.id);
      expect(navigate).not.toHaveBeenCalled();
      // DIV-162 (Phase 5): Übersicht still vom Server nachladen, wie beim 403 „schon ausgetreten“
      http.expectOne(overviewUrl).flush([anOverview(urlaub)]);
      expect(ids(service.groupOverviewList())).toEqual([urlaub.id]);
    });

    it('setzt nach dem eigenen Austritt „keine Gruppen“ nicht aus einer leeren Übersicht, solange die geladene Seitenleiste eine andere Gruppe enthält', fakeAsync(() => {
      const wg = aGroup({ id: 1, name: 'WG' });
      const urlaub = aGroup({ id: 2, name: 'Urlaub' });
      loadSideNav([wg, urlaub]);
      service.activeGroup.set(wg);
      service.groupOverviewList.set([]);
      let ok: boolean | undefined;

      service.removeMemberFromGroup(removeMember({ id: me.id, userName: me.name })).then(r => ok = r);
      http.expectOne(`${api}/remove-member-from-group`).flush(someMembers({ id: 1, members: [] }));
      flushMicrotasks();

      expect(ok).toBeTrue();
      expect(service.activeGroupId()).toBe(urlaub.id);
      expect(service.hasNoGroups()).toBeFalse();
      expect(navigate).not.toHaveBeenCalled();
      http.expectOne(overviewUrl).flush([anOverview(urlaub)]);
    }));

    it('ändert nach einer Erfolgsantwort aus einer beendeten Sitzung nichts und meldet false', async () => {
      const { overview, sideNav, wg } = givenGroups();
      service.activeGroup.set(wg);
      const members = someMembers({ id: 1 });
      service.groupMembers.set(members);
      const updatesBefore = service.memberUpdated();

      const result = service.removeMemberFromGroup(removeMember({ id: me.id, userName: me.name }));
      service.session.update(s => s + 1);
      http.expectOne(`${api}/remove-member-from-group`).flush(someMembers({ id: 1, members: [] }));

      expect(await result).toBeFalse();
      expect(service.groupOverviewList()).toEqual(overview);
      expect(service.groupsSideNav()).toEqual(sideNav);
      expect(service.groupMembers()).toBe(members);
      expect(service.memberUpdated()).toBe(updatesBefore);
    });

    it('leitet nach dem eigenen Austritt aus der letzten Gruppe zur Ersteinrichtung', fakeAsync(() => {
      const only = aGroup({ id: 1 });
      loadSideNav([only]);
      service.groupOverviewList.set([anOverview(only)]);
      let ok: boolean | undefined;

      service.removeMemberFromGroup(removeMember({ id: me.id, userName: me.name })).then(r => ok = r);
      http.expectOne(`${api}/remove-member-from-group`).flush(someMembers({ id: 1, members: [] }));
      // enterNoGroupsState navigiert erst nach dem Lesen des Willkommensstatus (DIV-112)
      flushMicrotasks();

      expect(ok).toBeTrue();
      expect(service.groupOverviewList()).toEqual([]);
      expect(service.activeGroup()).toEqual(Init.DEFAULT_GROUP);
      expect(service.hasNoGroups()).toBeTrue();
      expect(navigate).toHaveBeenCalledWith('/onboarding/start', { replaceUrl: true });
      http.expectOne(overviewUrl).flush([]);
    }));

    it('lässt Übersicht, Mitglieder und Zähler bei einem Fehler unverändert, meldet false und zeigt einen Hinweis', async () => {
      const { overview } = givenGroups();
      const members = someMembers();
      service.groupMembers.set(members);
      const updatesBefore = service.memberUpdated();

      const result = service.removeMemberFromGroup(removeMember());
      http.expectOne(`${api}/remove-member-from-group`).flush(notOwnerOfGroup, forbidden);

      expect(await result).toBeFalse();
      expect(service.groupOverviewList()).toEqual(overview);
      expect(service.groupMembers()).toBe(members);
      expect(service.memberUpdated()).toBe(updatesBefore);
      expect(navigate).not.toHaveBeenCalled();
      expect(alerts.showToast).toHaveBeenCalledOnceWith('alerts.group.error.remove_member');
    });

    // DIV-162: veralteter Stand – 403 mit Code (Vertrag G2/G3, CartControllerApiSpec) still auflösen
    describe('veralteter Stand (DIV-162)', () => {
      const removeUrl = `${api}/remove-member-from-group`;
      const membersUrl = `${api}/members/1`;
      const errorBody = (code: string) => ({ code, message: 'veraltet' });
      const leaveMyself = () => removeMember({ id: me.id, userName: me.name });

      describe('anderes Mitglied entfernen, 403 NOT_GROUP_MEMBER', () => {
        let ben: ReturnType<typeof aUser>;
        let cleo: ReturnType<typeof aUser>;

        beforeEach(() => {
          ben = aUser({ userName: 'Ben' });
          cleo = aUser({ userName: 'Cleo' });
          const { wg } = givenGroups();
          service.activeGroup.set(wg);
          service.groupMembers.set(someMembers({ id: 1, members: [ben, cleo] }));
        });

        it('lädt Mitglieder und Übersicht still nach und zeigt einen Hinweis, wenn der Server die Person nicht mehr führt', async () => {
          const instant = spyOn(TestBed.inject(TranslateService), 'instant').and.callThrough();
          const updatesBefore = service.memberUpdated();
          const serverOverview = [anOverview(aGroup({ id: 1, name: 'WG' }), { memberCount: 1 })];

          const result = service.removeMemberFromGroup(removeMember(ben));
          http.expectOne(removeUrl).flush(errorBody('NOT_GROUP_MEMBER'), forbidden);
          expect(alerts.showToast).not.toHaveBeenCalled();
          http.expectOne(membersUrl).flush(someMembers({ id: 1, members: [cleo] }));

          expect(await result).toBeTrue();
          expect(service.groupMembers().members).toEqual([cleo]);
          expect(service.memberUpdated()).toBe(updatesBefore + 1);
          expect(alerts.showToast).toHaveBeenCalledOnceWith('alerts.group.member_already_removed');
          expect(instant).toHaveBeenCalledWith('alerts.group.member_already_removed', { memberName: 'Ben' });

          // Übersicht läuft unabhängig: erst ihre eigene Antwort ändert die Liste
          http.expectOne(overviewUrl).flush(serverOverview);
          expect(service.groupOverviewList()).toEqual(serverOverview);
        });

        it('zeigt den Fehler-Toast, wenn der Server die Person beim Nachladen weiterhin führt (inkonsistenter Bestand)', async () => {
          const result = service.removeMemberFromGroup(removeMember(ben));
          http.expectOne(removeUrl).flush(errorBody('NOT_GROUP_MEMBER'), forbidden);
          http.expectOne(membersUrl).flush(someMembers({ id: 1, members: [ben, cleo] }));
          http.expectOne(overviewUrl).flush([]);

          expect(await result).toBeFalse();
          expect(alerts.showToast).toHaveBeenCalledOnceWith('alerts.group.error.remove_member');
        });

        it('zeigt den Fehler-Toast und behält die Liste, wenn das Nachladen fehlschlägt', async () => {
          const members = service.groupMembers();

          const result = service.removeMemberFromGroup(removeMember(ben));
          http.expectOne(removeUrl).flush(errorBody('NOT_GROUP_MEMBER'), forbidden);
          http.expectOne(membersUrl).flush('Server error', { status: 500, statusText: 'Server Error' });
          http.expectOne(overviewUrl).flush('Server error', { status: 500, statusText: 'Server Error' });

          expect(await result).toBeFalse();
          expect(service.groupMembers()).toBe(members);
          expect(alerts.showToast).toHaveBeenCalledOnceWith('alerts.group.error.remove_member');
        });

        it('zeigt keinen Hinweis ohne übernommene Serverantwort, auch wenn die lokale Liste die Person schon nicht mehr enthält', async () => {
          service.groupMembers.set(someMembers({ id: 1, members: [cleo] }));

          const result = service.removeMemberFromGroup(removeMember(ben));
          http.expectOne(removeUrl).flush(errorBody('NOT_GROUP_MEMBER'), forbidden);
          http.expectOne(membersUrl).flush('Server error', { status: 500, statusText: 'Server Error' });
          http.expectOne(overviewUrl).flush([]);

          expect(await result).toBeFalse();
          expect(alerts.showToast).toHaveBeenCalledOnceWith('alerts.group.error.remove_member');
        });

        it('zeigt keinen Hinweis, wenn die nachgeladene Antwort verworfen wird, weil sich die Liste inzwischen geändert hat', async () => {
          const result = service.removeMemberFromGroup(removeMember(ben));
          http.expectOne(removeUrl).flush(errorBody('NOT_GROUP_MEMBER'), forbidden);
          const changedMeanwhile = someMembers({ id: 1, members: [cleo] });
          service.groupMembers.set(changedMeanwhile);
          http.expectOne(membersUrl).flush(someMembers({ id: 1, members: [cleo] }));
          http.expectOne(overviewUrl).flush([]);

          expect(await result).toBeFalse();
          expect(service.groupMembers()).toBe(changedMeanwhile);
          expect(alerts.showToast).toHaveBeenCalledOnceWith('alerts.group.error.remove_member');
        });
      });

      describe('eigener Austritt, 403 NOT_GROUP_OWNER_OR_MEMBER', () => {
        it('entfernt die Gruppe wie beim erfolgreichen Austritt, ohne Toast', async () => {
          const { wg, urlaub } = givenGroups();
          service.activeGroup.set(wg);
          const updatesBefore = service.memberUpdated();

          const result = service.removeMemberFromGroup(leaveMyself());
          http.expectOne(removeUrl).flush(errorBody('NOT_GROUP_OWNER_OR_MEMBER'), forbidden);

          expect(await result).toBeTrue();
          expect(ids(service.groupsSideNav())).toEqual([urlaub.id]);
          expect(ids(service.groupOverviewList())).toEqual([2, 3]);
          expect(service.activeGroupId()).toBe(urlaub.id);
          expect(service.memberUpdated()).toBe(updatesBefore + 1);
          expect(alerts.showToast).not.toHaveBeenCalled();
          expect(navigate).not.toHaveBeenCalled();
          // Übersicht still vom Server nachladen (Review 2, F-001)
          http.expectOne(overviewUrl).flush([anOverview(urlaub)]);
          expect(ids(service.groupOverviewList())).toEqual([urlaub.id]);
        });

        it('leitet nach dem Austritt aus der letzten Gruppe zur Ersteinrichtung', fakeAsync(() => {
          const only = aGroup({ id: 1 });
          loadSideNav([only]);
          service.groupOverviewList.set([anOverview(only)]);
          let ok: boolean | undefined;

          service.removeMemberFromGroup(leaveMyself()).then(r => ok = r);
          http.expectOne(removeUrl).flush(errorBody('NOT_GROUP_OWNER_OR_MEMBER'), forbidden);
          flushMicrotasks();

          expect(ok).toBeTrue();
          expect(service.groupOverviewList()).toEqual([]);
          expect(service.activeGroup()).toEqual(Init.DEFAULT_GROUP);
          expect(service.hasNoGroups()).toBeTrue();
          expect(navigate).toHaveBeenCalledWith('/onboarding/start', { replaceUrl: true });
          http.expectOne(overviewUrl).flush([]);
        }));

        it('setzt „keine Gruppen“ nicht aus einer leeren Übersicht, solange die geladene Seitenleiste eine andere Gruppe enthält', fakeAsync(() => {
          const wg = aGroup({ id: 1, name: 'WG' });
          const urlaub = aGroup({ id: 2, name: 'Urlaub' });
          loadSideNav([wg, urlaub]);
          service.activeGroup.set(wg);
          // Übersicht noch nicht geladen bzw. ihr Abruf fehlgeschlagen
          service.groupOverviewList.set([]);
          let ok: boolean | undefined;

          service.removeMemberFromGroup(leaveMyself()).then(r => ok = r);
          http.expectOne(removeUrl).flush(errorBody('NOT_GROUP_OWNER_OR_MEMBER'), forbidden);
          flushMicrotasks();

          expect(ok).toBeTrue();
          expect(ids(service.groupsSideNav())).toEqual([urlaub.id]);
          expect(service.activeGroupId()).toBe(urlaub.id);
          expect(service.hasNoGroups()).toBeFalse();
          expect(navigate).not.toHaveBeenCalled();
          http.expectOne(overviewUrl).flush([anOverview(urlaub)]);
          expect(ids(service.groupOverviewList())).toEqual([urlaub.id]);
        }));

        it('schließt vor dem ersten vollständigen Laden der Seitenleiste nicht auf „keine Gruppen“', fakeAsync(() => {
          const only = aGroup({ id: 1 });
          service.groupsSideNav.set([only]);
          service.groupOverviewList.set([anOverview(only)]);
          service.activeGroup.set(only);
          expect(service.groupsLoaded()).toBeFalse();
          let ok: boolean | undefined;

          service.removeMemberFromGroup(leaveMyself()).then(r => ok = r);
          http.expectOne(removeUrl).flush(errorBody('NOT_GROUP_OWNER_OR_MEMBER'), forbidden);
          flushMicrotasks();

          expect(ok).toBeTrue();
          expect(service.groupsSideNav()).toEqual([]);
          expect(service.hasNoGroups()).toBeFalse();
          expect(navigate).not.toHaveBeenCalled();
          http.expectOne(overviewUrl).flush([]);
        }));

        it('verwirft einen vorher gestarteten Übersichtsabruf, der die Gruppe noch enthält, und lädt sie neu', async () => {
          const { wg, urlaub } = givenGroups();
          service.activeGroup.set(wg);
          service.getGroupsForOverview();
          const olderOverview = http.expectOne(overviewUrl);

          const result = service.removeMemberFromGroup(leaveMyself());
          http.expectOne(removeUrl).flush(errorBody('NOT_GROUP_OWNER_OR_MEMBER'), forbidden);
          expect(await result).toBeTrue();
          olderOverview.flush([anOverview(wg), anOverview(urlaub)]);

          expect(ids(service.groupOverviewList())).toEqual([2, 3]);
          http.expectOne(overviewUrl).flush([anOverview(urlaub)]);
          expect(ids(service.groupOverviewList())).toEqual([urlaub.id]);
        });
      });

      for (const code of ['NOT_GROUP_MEMBER', 'NOT_GROUP_OWNER_OR_MEMBER']) {
        it(`ändert nichts und zeigt keinen Toast bei einer verspäteten 403 ${code} aus einer beendeten Sitzung`, async () => {
          const { overview, sideNav, wg } = givenGroups();
          service.activeGroup.set(wg);
          const members = someMembers({ id: 1 });
          service.groupMembers.set(members);
          const dto = code === 'NOT_GROUP_MEMBER' ? removeMember(members.members[0]) : leaveMyself();

          const result = service.removeMemberFromGroup(dto);
          service.session.update(s => s + 1);
          http.expectOne(removeUrl).flush(errorBody(code), forbidden);

          expect(await result).toBeFalse();
          expect(service.groupOverviewList()).toEqual(overview);
          expect(service.groupsSideNav()).toEqual(sideNav);
          expect(service.groupMembers()).toBe(members);
          expect(alerts.showToast).not.toHaveBeenCalled();
        });
      }

      it('entfernt nichts lokal, wenn sich die eigenen Gruppen seit dem Austritts-Request bestätigt geändert haben (z. B. erneuter Beitritt)', async () => {
        const { wg, urlaub, sideNav, overview } = givenGroups();
        service.activeGroup.set(wg);

        const result = service.removeMemberFromGroup(leaveMyself());
        // bestätigte Gruppenänderung während des Requests (Beitritt per Code, WebSocket-Handler)
        service.markGroupsChanged();
        http.expectOne(removeUrl).flush(errorBody('NOT_GROUP_OWNER_OR_MEMBER'), forbidden);

        expect(await result).toBeFalse();
        expect(service.groupsSideNav()).toEqual(sideNav);
        expect(service.groupOverviewList()).toEqual(overview);
        expect(service.activeGroupId()).toBe(wg.id);
        expect(alerts.showToast).not.toHaveBeenCalled();
        // stattdessen still vom Server abgleichen
        http.expectOne(`${api}/sidenav`).flush([wg, urlaub]);
        http.expectOne(overviewUrl).flush([anOverview(wg), anOverview(urlaub)]);
        expect(ids(service.groupsSideNav())).toEqual([wg.id, urlaub.id]);
        expect(ids(service.groupOverviewList())).toEqual([wg.id, urlaub.id]);
      });

      const genericCases: { name: string, own: boolean, body: string | object, status: { status: number, statusText: string } }[] = [
        { name: 'eigener Austritt mit NOT_GROUP_MEMBER (inzwischen Owner)', own: true, body: errorBody('NOT_GROUP_MEMBER'), status: forbidden },
        { name: 'Entfernen eines anderen mit NOT_GROUP_OWNER_OR_MEMBER', own: false, body: errorBody('NOT_GROUP_OWNER_OR_MEMBER'), status: forbidden },
        { name: 'Status 500 mit NOT_GROUP_MEMBER', own: false, body: errorBody('NOT_GROUP_MEMBER'), status: { status: 500, statusText: 'Server Error' } },
        { name: 'Status 500 mit NOT_GROUP_OWNER_OR_MEMBER', own: true, body: errorBody('NOT_GROUP_OWNER_OR_MEMBER'), status: { status: 500, statusText: 'Server Error' } },
        { name: 'eigener Austritt, 403 mit Legacy-Text (älteres Backend)', own: true, body: 'User with ID 1 is either a member nor the owner of the group', status: forbidden },
      ];
      for (const c of genericCases) {
        it(`zeigt den Fehler-Toast und lässt den State unverändert: ${c.name}`, async () => {
          const { overview, sideNav, wg } = givenGroups();
          service.activeGroup.set(wg);
          const members = someMembers();
          service.groupMembers.set(members);
          const updatesBefore = service.memberUpdated();

          const result = service.removeMemberFromGroup(c.own ? leaveMyself() : removeMember());
          http.expectOne(removeUrl).flush(c.body, c.status);

          expect(await result).toBeFalse();
          expect(service.groupOverviewList()).toEqual(overview);
          expect(service.groupsSideNav()).toEqual(sideNav);
          expect(service.groupMembers()).toBe(members);
          expect(service.memberUpdated()).toBe(updatesBefore);
          expect(alerts.showToast).toHaveBeenCalledOnceWith('alerts.group.error.remove_member');
        });
      }
    });
  });

  describe('changeGroupOwner', () => {
    it('sendet den neuen Eigentümer und übernimmt ihn erst danach in Mitgliederliste und Übersicht', async () => {
      const { overview } = givenGroups();
      const ben = aUser({ userName: 'Ben' });
      const members = someMembers({ id: 1, ownerId: me.id, ownerName: 'Anna', members: [ben] });
      service.groupMembers.set(members);
      const body = { newOwner: ben, groupId: 1 };

      const result = service.changeGroupOwner(body);
      expect(service.groupMembers()).toBe(members);
      const req = http.expectOne(`${api}/change-groupowner`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual(body);
      req.flush(null);

      expect(await result).toBeTrue();
      // DIV-135 (D2): Beginn der Getauschten unbekannt bis zum nächsten Laden
      expect(service.groupMembers()).toEqual({
        ...members, ownerId: ben.id, ownerName: 'Ben', ownerMembershipStart: null, members: [{ id: me.id, userName: 'Anna' }],
      });
      expect(service.groupOverviewList()).toEqual([{ ...overview[0], ownerName: 'Ben', ownerId: ben.id }, overview[1], overview[2]]);
    });

    it('ändert bei einem Fehler keinen Zustand, meldet false und zeigt einen Hinweis', async () => {
      const { sideNav, overview } = givenGroups();
      const members = someMembers();
      service.groupMembers.set(members);

      const result = service.changeGroupOwner({ newOwner: aUser(), groupId: 1 });
      http.expectOne(`${api}/change-groupowner`).flush(notOwnerOfGroup, forbidden);

      expect(await result).toBeFalse();
      expect(service.groupsSideNav()).toEqual(sideNav);
      expect(service.groupOverviewList()).toEqual(overview);
      expect(service.groupMembers()).toBe(members);
      expect(alerts.showToast).toHaveBeenCalledOnceWith('alerts.group.error.change_owner');
      expect(alerts.showErrorAlert).not.toHaveBeenCalled();
    });
  });
});

describe('GroupService – Anmelde-Sitzung (DIV-36)', () => {
  let service: GroupService;
  let session: BehaviorSubject<User | null>;

  beforeEach(() => {
    session = new BehaviorSubject<User | null>(null);
    const auth = authServiceStub(null);
    (Object.getOwnPropertyDescriptor(auth, 'user')!.get as jasmine.Spy).and.returnValue(session);
    TestBed.configureTestingModule({
      providers: [
        ...provideServiceTesting(),
        { provide: AlertService, useValue: alertServiceSpy() },
        { provide: StorageService, useValue: storageServiceFake() },
        { provide: AuthService, useValue: auth },
      ],
    });
    service = TestBed.inject(GroupService);
  });

  it('zählt Login, Logout und Nutzerwechsel als neue Sitzung, nicht die erneute Emission desselben Nutzers', () => {
    const start = service.session();

    session.next(aLoggedInUser({ id: 7 }));
    expect(service.session()).withContext('Login').toBe(start + 1);
    session.next(aLoggedInUser({ id: 7 }));
    expect(service.session()).withContext('derselbe Nutzer erneut (z. B. updateUserName)').toBe(start + 1);
    session.next(null);
    expect(service.session()).withContext('Logout').toBe(start + 2);
    session.next(aLoggedInUser({ id: 7 }));
    expect(service.session()).withContext('derselbe Nutzer wieder angemeldet').toBe(start + 3);
    session.next(aLoggedInUser({ id: 8 }));
    expect(service.session()).withContext('Nutzerwechsel').toBe(start + 4);
  });

  // DIV-162 (Implementierungsreview F-001): die Einordnung „eigener Austritt“ darf nicht mit dem neuen Nutzer erfolgen
  for (const code of ['NOT_GROUP_OWNER_OR_MEMBER', 'NOT_GROUP_MEMBER']) {
    it(`removeMemberFromGroup: verspätete 403 ${code} nach Nutzerwechsel ändert nichts und zeigt keinen Toast`, async () => {
      const http = TestBed.inject(HttpTestingController);
      const alerts = TestBed.inject(AlertService) as jasmine.SpyObj<AlertService>;
      const anna = aLoggedInUser({ id: 7, name: 'Anna' });
      const ben = aLoggedInUser({ id: 8, name: 'Ben' });
      session.next(anna);
      const wg = aGroup({ id: 1, name: 'WG' });
      service.groupsSideNav.set([wg]);
      service.groupOverviewList.set([aGroupOverview({ id: 1, name: 'WG' })]);
      // NOT_GROUP_OWNER_OR_MEMBER: Anna tritt aus; NOT_GROUP_MEMBER: Anna entfernt Ben – nach dem Wechsel ist Ben angemeldet
      const member = code === 'NOT_GROUP_OWNER_OR_MEMBER' ? { id: anna.id, userName: anna.name } : { id: ben.id, userName: ben.name };

      const result = service.removeMemberFromGroup({ id: 1, name: 'WG', member });
      session.next(ben);
      http.expectOne(`${environment.apiBaseUrl}/api/groups/remove-member-from-group`)
        .flush({ code, message: 'veraltet' }, { status: 403, statusText: 'Forbidden' });

      expect(await result).toBeFalse();
      expect(service.groupsSideNav().map(g => g.id)).toEqual([1]);
      expect(alerts.showToast).not.toHaveBeenCalled();
      http.verify();
    });
  }

  it('sessionGuard (Resync-isCurrent) bleibt bei erneuter Emission desselben Nutzers gültig', () => {
    session.next(aLoggedInUser({ id: 7 }));
    const isCurrent = service.sessionGuard();

    session.next(aLoggedInUser({ id: 7 }));

    expect(isCurrent()).toBeTrue();
  });

  it('sessionGuard verwirft nach Logout und bleibt ungültig, auch wenn sich derselbe Nutzer wieder anmeldet', () => {
    session.next(aLoggedInUser({ id: 7 }));
    const isCurrent = service.sessionGuard();

    session.next(null);
    expect(isCurrent()).withContext('nach Logout').toBeFalse();
    session.next(aLoggedInUser({ id: 7 }));

    expect(isCurrent()).withContext('nach erneutem Login desselben Nutzers').toBeFalse();
  });

  it('setzt beim Logout die aktive Gruppe auf den Platzhalter', () => {
    session.next(aLoggedInUser({ id: 7 }));
    service.activeGroup.set(aGroup({ id: 5 }));

    session.next(null);

    expect(service.activeGroup()).toEqual(Init.DEFAULT_GROUP);
  });

  /** Gruppendaten des angemeldeten Nutzers, abweichend von allen Startwerten. */
  function givenGroupDataOfUser() {
    const group = aGroup({ id: 5, name: 'WG' });
    const sideNav = [group];
    const overview: GroupOverview[] = [aGroupOverview({ id: 5, name: 'WG', dateCreated: group.dateCreated, ownerId: 7, memberCount: 2 })];
    const members: GroupMembers = { id: 5, name: 'WG', ownerName: 'Anna', ownerId: 7, members: [aUser({ id: 8 })] };
    const history: Zeitraum[] = [{ startDate: REFERENCE_DATE, endDate: REFERENCE_DATE, groupId: 5, userId: 7 }];
    service.groupsSideNav.set(sideNav);
    service.groupOverviewList.set(overview);
    service.groupMembers.set(members);
    service.groupMembershipHistory.set(history);
    service.hasNoGroups.set(true);
    return { sideNav, overview, members, history };
  }

  it('setzt beim Logout Seitenleiste, Übersicht, Mitglieder, Mitgliedschaftszeiträume und hasNoGroups zurück (DIV-59)', () => {
    session.next(aLoggedInUser({ id: 7 }));
    givenGroupDataOfUser();

    session.next(null);

    expect(service.groupsSideNav()).withContext('Seitenleiste').toEqual([]);
    expect(service.groupOverviewList()).withContext('Übersicht').toEqual([]);
    expect(service.groupMembers()).withContext('Mitglieder').toEqual(Init.DEFAULT_GROUP_MEMBERS);
    expect(service.groupMembershipHistory()).withContext('Mitgliedschaftszeiträume').toEqual([]);
    expect(service.hasNoGroups()).withContext('hasNoGroups').toBeFalse();
  });

  it('leert bei erneuter Emission desselben Nutzers nichts (z. B. updateUserName)', () => {
    session.next(aLoggedInUser({ id: 7 }));
    const { sideNav, overview, members, history } = givenGroupDataOfUser();

    session.next(aLoggedInUser({ id: 7, name: 'Anna B.' }));

    expect(service.groupsSideNav()).withContext('Seitenleiste').toEqual(sideNav);
    expect(service.groupOverviewList()).withContext('Übersicht').toEqual(overview);
    expect(service.groupMembers()).withContext('Mitglieder').toEqual(members);
    expect(service.groupMembershipHistory()).withContext('Mitgliedschaftszeiträume').toEqual(history);
    expect(service.hasNoGroups()).withContext('hasNoGroups').toBeTrue();
  });
});

describe('GroupService – Antwort nach Sitzungswechsel (DIV-58)', () => {
  let service: GroupService;
  let http: HttpTestingController;
  let storage: StorageService;
  let navigate: jasmine.Spy;
  let session: BehaviorSubject<User | null>;
  const sideNavUrl = `${environment.apiBaseUrl}/api/groups/sidenav`;
  const serverError = { status: 500, statusText: 'Server Error' };
  const ids = (groups: { id: number }[]) => groups.map(g => g.id);

  const login = (id: number) => session.next(aLoggedInUser({ id }));
  const logout = () => session.next(null);

  function storedActiveGroup(): Group | null {
    let stored: Group | null = null;
    storage.getItem<Group>('ACTIVE_GROUP').then(group => stored = group);
    flushMicrotasks();
    return stored;
  }

  /**
   * Die ersten `count` Storage-Lesezugriffe bleiben offen, bis der Test sie auflöst; danach liest der Fake normal.
   * Das Array füllt sich erst mit den Zugriffen – per Index aufrufen, nicht vorab destrukturieren.
   */
  function holdStorageReads(count: number): ((group: Group | null) => void)[] {
    const read = storage.getItem.bind(storage);
    const pending: ((group: Group | null) => void)[] = [];
    spyOn(storage, 'getItem').and.callFake(<T>(key: string): Promise<T | null> => pending.length < count
      ? new Promise<T | null>(resolve => pending.push(resolve as (group: Group | null) => void))
      : read<T>(key));
    return pending;
  }

  beforeEach(() => {
    session = new BehaviorSubject<User | null>(null);
    const auth = authServiceStub(null);
    (Object.getOwnPropertyDescriptor(auth, 'user')!.get as jasmine.Spy).and.returnValue(session);
    storage = storageServiceFake();
    TestBed.configureTestingModule({
      providers: [
        ...provideServiceTesting(),
        { provide: AlertService, useValue: alertServiceSpy() },
        { provide: StorageService, useValue: storage },
        { provide: AuthService, useValue: auth },
      ],
    });
    service = TestBed.inject(GroupService);
    http = TestBed.inject(HttpTestingController);
    navigate = spyOn(TestBed.inject(Router), 'navigateByUrl').and.resolveTo(true);
  });

  afterEach(() => http.verify());

  describe('getGroupsForSideNav', () => {
    it('verwirft eine Antwort, die nach dem Logout eintrifft (Zustand, Storage, Navigation unverändert)', fakeAsync(() => {
      login(7);
      const stored = spyOn(storage, 'setItem').and.callThrough();
      service.getGroupsForSideNav();
      const request = http.expectOne(sideNavUrl);

      logout();
      request.flush([aGroup({ id: 1 }), aGroup({ id: 2 })]);
      flushMicrotasks();

      expect(service.groupsSideNav()).toEqual([]);
      expect(service.activeGroup()).toEqual(Init.DEFAULT_GROUP);
      expect(service.hasNoGroups()).toBeFalse();
      expect(stored).not.toHaveBeenCalled();
      expect(storedActiveGroup()).toBeNull();
      expect(navigate).not.toHaveBeenCalled();
    }));

    it('leitet bei einer leeren Antwort nach dem Logout nicht zur Ersteinrichtung', fakeAsync(() => {
      login(7);
      service.getGroupsForSideNav();
      const request = http.expectOne(sideNavUrl);

      logout();
      request.flush([]);
      flushMicrotasks();

      expect(service.hasNoGroups()).toBeFalse();
      expect(service.activeGroup()).toEqual(Init.DEFAULT_GROUP);
      expect(navigate).not.toHaveBeenCalled();
    }));

    it('lässt Seitenleiste und aktive Gruppe des neuen Nutzers stehen, wenn die alte Antwort danach eintrifft', fakeAsync(() => {
      const groupsOfOld = [aGroup({ id: 1 }), aGroup({ id: 2 })];
      const groupsOfNew = [aGroup({ id: 3 }), aGroup({ id: 4 })];
      login(7);
      service.getGroupsForSideNav();
      const oldRequest = http.expectOne(sideNavUrl);
      logout();
      login(8);
      service.getGroupsForSideNav();
      const newRequest = http.expectOne(sideNavUrl);

      newRequest.flush(groupsOfNew);
      flushMicrotasks();
      oldRequest.flush(groupsOfOld);
      flushMicrotasks();

      expect(ids(service.groupsSideNav())).toEqual([3, 4]);
      expect(service.activeGroup().id).toBe(3);
      expect(storedActiveGroup()?.id).toBe(3);
    }));

    it('ändert aktive Gruppe, Storage und Navigation nicht, wenn der Logout während des Storage-Lesens erfolgt', fakeAsync(() => {
      login(7);
      const storageReads = holdStorageReads(1);
      const stored = spyOn(storage, 'setItem').and.callThrough();
      service.getGroupsForSideNav();
      http.expectOne(sideNavUrl).flush([]);
      flushMicrotasks();

      logout();
      storageReads[0](null);
      flushMicrotasks();

      expect(service.activeGroup()).toEqual(Init.DEFAULT_GROUP);
      expect(service.hasNoGroups()).toBeFalse();
      expect(stored).not.toHaveBeenCalled();
      expect(storedActiveGroup()).toBeNull();
      expect(navigate).not.toHaveBeenCalled();
    }));

    it('leert die Seitenleiste der neuen Sitzung nicht, wenn eine alte Anfrage danach fehlschlägt', fakeAsync(() => {
      login(7);
      service.getGroupsForSideNav();
      const oldRequest = http.expectOne(sideNavUrl);
      logout();
      login(8);
      const groupsOfNew = [aGroup({ id: 3 })];
      service.groupsSideNav.set(groupsOfNew);

      oldRequest.flush('Server error', serverError);
      flushMicrotasks();

      expect(service.groupsSideNav()).toBe(groupsOfNew);
    }));

    it('übernimmt die Antwort bei erneuter Emission desselben Nutzers (gleiche Sitzung)', fakeAsync(() => {
      login(7);
      service.getGroupsForSideNav();
      const request = http.expectOne(sideNavUrl);

      login(7);
      request.flush([aGroup({ id: 1 }), aGroup({ id: 2 })]);
      flushMicrotasks();

      expect(ids(service.groupsSideNav())).toEqual([1, 2]);
      expect(service.activeGroup().id).toBe(1);
      expect(storedActiveGroup()?.id).toBe(1);
    }));

    it('innerhalb einer Sitzung gilt die zuletzt eingetroffene Antwort, auch wenn ihr Storage-Lesen zuerst fertig ist', fakeAsync(() => {
      login(7);
      const storageReads = holdStorageReads(2);
      service.getGroupsForSideNav();
      service.getGroupsForSideNav();
      const [first, second] = http.match(sideNavUrl);

      first.flush([aGroup({ id: 1 })]);
      second.flush([aGroup({ id: 2 }), aGroup({ id: 3 })]);
      storageReads[1](null);
      flushMicrotasks();
      storageReads[0](null);
      flushMicrotasks();

      expect(ids(service.groupsSideNav())).toEqual([2, 3]);
      expect(service.activeGroup().id).toBe(2);
    }));
  });

  describe('getGroupsForOverview', () => {
    const overviewUrl = `${environment.apiBaseUrl}/api/groups/overview`;
    const anOverview = (id: number): GroupOverview =>
      aGroupOverview({ id, name: `Gruppe ${id}` });

    it('verwirft eine Antwort, die nach dem Logout eintrifft', () => {
      login(7);
      service.getGroupsForOverview();
      const request = http.expectOne(overviewUrl);

      logout();
      request.flush([anOverview(1)]);

      expect(service.groupOverviewList()).toEqual([]);
    });

    it('lässt die Übersicht des neuen Nutzers stehen, wenn die alte Antwort danach eintrifft', () => {
      login(7);
      service.getGroupsForOverview();
      const oldRequest = http.expectOne(overviewUrl);
      logout();
      login(8);
      service.getGroupsForOverview();
      const newRequest = http.expectOne(overviewUrl);

      newRequest.flush([anOverview(3)]);
      oldRequest.flush([anOverview(1), anOverview(2)]);

      expect(ids(service.groupOverviewList())).toEqual([3]);
    });

    it('leert die Übersicht der neuen Sitzung nicht, wenn eine alte Anfrage danach fehlschlägt', () => {
      login(7);
      service.getGroupsForOverview();
      const oldRequest = http.expectOne(overviewUrl);
      logout();
      login(8);
      const overviewOfNew = [anOverview(3)];
      service.groupOverviewList.set(overviewOfNew);

      oldRequest.flush('Server error', serverError);

      expect(service.groupOverviewList()).toBe(overviewOfNew);
    });

    it('übernimmt die Antwort bei erneuter Emission desselben Nutzers (gleiche Sitzung)', () => {
      login(7);
      service.getGroupsForOverview();
      const request = http.expectOne(overviewUrl);

      login(7);
      request.flush([anOverview(1), anOverview(2)]);

      expect(ids(service.groupOverviewList())).toEqual([1, 2]);
    });
  });

  // DIV-60: gleiche Sitzungsprüfung für Mitglieder und Mitgliedschaftszeiträume
  describe('getGroupMembers', () => {
    const membersUrl = `${environment.apiBaseUrl}/api/groups/members/1`;
    const membersOf = (ownerName: string): GroupMembers =>
      ({ id: 1, name: 'WG', ownerName, ownerId: 1, members: [aUser()] });

    it('verwirft eine Antwort, die nach dem Logout eintrifft', () => {
      login(7);
      service.getGroupMembers(1);
      const request = http.expectOne(membersUrl);

      logout();
      request.flush(membersOf('Anna'));

      expect(service.groupMembers()).toEqual(Init.DEFAULT_GROUP_MEMBERS);
    });

    it('lässt die Mitglieder des neuen Nutzers stehen, wenn die alte Antwort danach eintrifft', () => {
      login(7);
      service.getGroupMembers(1);
      const oldRequest = http.expectOne(membersUrl);
      logout();
      login(8);
      const membersOfNew = membersOf('Ben');
      service.groupMembers.set(membersOfNew);

      oldRequest.flush(membersOf('Anna'));

      expect(service.groupMembers()).toBe(membersOfNew);
    });

    it('setzt keinen Platzhalter über die Mitglieder der neuen Sitzung, wenn eine alte Anfrage danach fehlschlägt', () => {
      login(7);
      service.getGroupMembers(1);
      const oldRequest = http.expectOne(membersUrl);
      logout();
      login(8);
      const membersOfNew = membersOf('Ben');
      service.groupMembers.set(membersOfNew);

      oldRequest.flush('Server error', serverError);

      expect(service.groupMembers()).toBe(membersOfNew);
    });

    it('übernimmt die Antwort bei erneuter Emission desselben Nutzers (gleiche Sitzung)', () => {
      login(7);
      service.getGroupMembers(1);
      const request = http.expectOne(membersUrl);

      login(7);
      const loaded = membersOf('Anna');
      request.flush(loaded);

      expect(service.groupMembers()).toEqual(loaded);
    });
  });

  describe('getGroupMembershipHistoryForGroupAndUser', () => {
    const historyUrl = `${environment.apiBaseUrl}/api/groups/history-by-group-and-user/1`;
    const group = aGroup({ id: 1 });
    const historyOf = (userId: number): Zeitraum[] =>
      [{ startDate: REFERENCE_DATE, endDate: REFERENCE_DATE, groupId: 1, userId }];

    it('verwirft eine Antwort, die nach dem Logout eintrifft', () => {
      login(7);
      service.getGroupMembershipHistoryForGroupAndUser(group);
      const request = http.expectOne(historyUrl);

      logout();
      request.flush(historyOf(7));

      expect(service.groupMembershipHistory()).toEqual([]);
    });

    it('lässt die Zeiträume des neuen Nutzers stehen, wenn die alte Antwort danach eintrifft', () => {
      login(7);
      service.getGroupMembershipHistoryForGroupAndUser(group);
      const oldRequest = http.expectOne(historyUrl);
      logout();
      login(8);
      const historyOfNew = historyOf(8);
      service.groupMembershipHistory.set(historyOfNew);

      oldRequest.flush(historyOf(7));

      expect(service.groupMembershipHistory()).toBe(historyOfNew);
    });

    it('leert die Zeiträume der neuen Sitzung nicht, wenn eine alte Anfrage danach fehlschlägt', () => {
      login(7);
      service.getGroupMembershipHistoryForGroupAndUser(group);
      const oldRequest = http.expectOne(historyUrl);
      logout();
      login(8);
      const historyOfNew = historyOf(8);
      service.groupMembershipHistory.set(historyOfNew);

      oldRequest.flush('Server error', serverError);

      expect(service.groupMembershipHistory()).toBe(historyOfNew);
    });

    it('übernimmt die Antwort bei erneuter Emission desselben Nutzers (gleiche Sitzung)', () => {
      login(7);
      service.getGroupMembershipHistoryForGroupAndUser(group);
      const request = http.expectOne(historyUrl);

      login(7);
      request.flush(historyOf(7));

      expect(service.groupMembershipHistory()).toEqual(historyOf(7));
    });
  });
});

// DIV-112: zentraler 0-Gruppen-Zustand (enterNoGroupsState/leaveNoGroupsState), Willkommensstatus und die Absicherung
// asynchroner Fortsetzungen gegen Sitzungswechsel, Gruppenbeitritt und spätere Onboarding-Navigation.
describe('GroupService – 0-Gruppen-Zustand (DIV-112)', () => {
  let service: GroupService;
  let http: HttpTestingController;
  let onboarding: OnboardingService;
  let storage: StorageService;
  let alerts: jasmine.SpyObj<AlertService>;
  let navigate: jasmine.Spy;
  let session: BehaviorSubject<User | null>;
  const sideNavUrl = `${environment.apiBaseUrl}/api/groups/sidenav`;
  const addUrl = `${environment.apiBaseUrl}/api/groups/add`;
  const userId = 7;

  const login = (id: number) => session.next(aLoggedInUser({ id }));

  function sideNav(groups: Group[], silent = false) {
    service.getGroupsForSideNav({ silent });
    http.expectOne(sideNavUrl).flush(groups);
    flushMicrotasks();
  }

  function pending(id = userId): boolean | undefined {
    let value: boolean | undefined;
    onboarding.isWelcomePending(id).then(v => value = v);
    flushMicrotasks();
    return value;
  }

  /** Der nächste Lesezugriff auf den Willkommensstatus bleibt offen, bis der Test ihn auflöst. */
  function holdWelcomeRead(): (value: boolean) => void {
    let release!: (value: boolean) => void;
    spyOn(onboarding, 'isWelcomePending').and.returnValue(new Promise<boolean>(resolve => release = resolve));
    return value => release(value);
  }

  const startNavigations = () => navigate.calls.allArgs().filter(([url]) => url === '/onboarding/start').length;

  beforeEach(() => {
    session = new BehaviorSubject<User | null>(null);
    const auth = authServiceStub(null);
    (Object.getOwnPropertyDescriptor(auth, 'user')!.get as jasmine.Spy).and.returnValue(session);
    alerts = alertServiceSpy();
    storage = storageServiceFake();
    TestBed.configureTestingModule({
      providers: [
        ...provideServiceTesting(),
        { provide: AlertService, useValue: alerts },
        { provide: StorageService, useValue: storage },
        { provide: AuthService, useValue: auth },
      ],
    });
    service = TestBed.inject(GroupService);
    onboarding = TestBed.inject(OnboardingService);
    http = TestBed.inject(HttpTestingController);
    navigate = spyOn(TestBed.inject(Router), 'navigateByUrl').and.resolveTo(true);
    login(userId);
  });

  afterEach(() => http.verify());

  it('ohne Gruppen: setzt den Zustand und navigiert genau einmal zur Ersteinrichtung', fakeAsync(() => {
    sideNav([]);

    expect(service.hasNoGroups()).toBeTrue();
    expect(startNavigations()).toBe(1);
  }));

  it('navigiert nicht erneut, wenn eine Onboarding-Seite schon offen ist', fakeAsync(() => {
    spyOnProperty(TestBed.inject(Router), 'url').and.returnValue('/onboarding/start');

    sideNav([]);

    expect(service.hasNoGroups()).toBeTrue();
    expect(navigate).not.toHaveBeenCalled();
  }));

  it('navigiert nicht, wenn die Sitzung während des Lesens wechselt (Logout bzw. anderer Nutzer)', fakeAsync(() => {
    const release = holdWelcomeRead();
    sideNav([]);

    login(8);
    release(false);
    flushMicrotasks();

    expect(navigate).not.toHaveBeenCalled();
  }));

  it('Race: ein inzwischen übernommener Gruppenbeitritt gewinnt gegen den älteren Eintritt', fakeAsync(() => {
    const release = holdWelcomeRead();
    sideNav([]);
    expect(service.hasNoGroups()).toBeTrue();

    sideNav([aGroup({ id: 5, name: 'WG' })], true);
    expect(navigate).toHaveBeenCalledWith('/domains/tabs/overview', { replaceUrl: true });

    release(false);
    flushMicrotasks();

    expect(startNavigations()).toBe(0);
    expect(service.hasNoGroups()).toBeFalse();
  }));

  it('Navigationszähler: eine inzwischen veranlasste Onboarding-Navigation wird nicht überschrieben', fakeAsync(() => {
    const release = holdWelcomeRead();
    sideNav([]);

    service.navigateInOnboarding('/somewhere-in-onboarding');
    release(true);
    flushMicrotasks();

    expect(startNavigations()).toBe(0);
    expect(navigate).toHaveBeenCalledOnceWith('/somewhere-in-onboarding', { replaceUrl: true });
  }));

  it('verlässt den Zustand beim Resync mit Gruppen und löscht ein offenes Willkommen', fakeAsync(() => {
    onboarding.markWelcomePending(userId);
    sideNav([]);
    navigate.calls.reset();

    sideNav([aGroup({ id: 5 })], true);

    expect(service.hasNoGroups()).toBeFalse();
    expect(navigate).toHaveBeenCalledOnceWith('/domains/tabs/overview', { replaceUrl: true });
    expect(pending()).toBeFalse();
  }));

  it('löscht ein veraltetes Willkommen beim normalen Start mit Gruppen ohne Navigation; danach führt der Verlust der letzten Gruppe nicht mehr dorthin', fakeAsync(() => {
    onboarding.markWelcomePending(userId);
    flushMicrotasks();
    const isPending = spyOn(onboarding, 'isWelcomePending').and.callThrough();

    sideNav([aGroup({ id: 5 })]);

    expect(navigate).not.toHaveBeenCalled();
    expect(pending()).toBeFalse();

    isPending.calls.reset();
    sideNav([], true);

    expect(isPending).toHaveBeenCalledOnceWith(userId);
    expect(startNavigations()).toBe(1);
  }));

  // Codex-Implementierungsreview F-001: Der reguläre Abruf löschte bei Gruppen nur den Status und ließ das Onboarding offen
  it('regulärer Abruf mit Gruppe bei offenem Willkommen: verlässt das Onboarding und macht laufende Fortsetzungen ungültig', fakeAsync(() => {
    spyOnProperty(TestBed.inject(Router), 'url').and.returnValue('/onboarding/welcome');
    const welcomeContinuation = service.onboardingGuard();

    sideNav([aGroup({ id: 5 })]);

    expect(navigate).toHaveBeenCalledOnceWith('/domains/tabs/overview', { replaceUrl: true });
    expect(service.hasNoGroups()).toBeFalse();
    expect(welcomeContinuation()).toBeFalse();
  }));

  it('regulärer Abruf mit Gruppe bei gesetztem 0-Gruppen-Zustand (z. B. im Profil): verlässt den Zustand', fakeAsync(() => {
    sideNav([]);
    navigate.calls.reset();

    sideNav([aGroup({ id: 5 })]);

    expect(navigate).toHaveBeenCalledOnceWith('/domains/tabs/overview', { replaceUrl: true });
    expect(service.hasNoGroups()).toBeFalse();
  }));

  // DIV-128, Codex-Review 2 F-004: Bis die Navigation eines Austritts abgeschlossen ist, zeigt der Router noch die
  // Onboarding-URL. Ein in dieser Zeit antwortender Gruppenabruf darf das Ziel (Ausgabenliste) nicht durch die Übersicht
  // ersetzen.
  describe('laufender Austritt wird nicht überschrieben (DIV-128)', () => {
    const CARTLIST = '/domains/tabs/cartlist';
    const OVERVIEW = '/domains/tabs/overview';
    /** Navigationen, die der Test einzeln abschließt. */
    let navigations: { url: string; finish: (result: boolean) => void }[];

    const navigatedTo = () => navigate.calls.allArgs().map(([url]) => url);

    beforeEach(fakeAsync(() => {
      spyOnProperty(TestBed.inject(Router), 'url').and.returnValue('/onboarding/start');
      sideNav([]);
      navigations = [];
      navigate.and.callFake((url: string) => new Promise<boolean>(resolve => navigations.push({ url, finish: resolve })));
      navigate.calls.reset();
    }));

    [
      { label: 'regulärer Abruf', silent: false },
      { label: 'stiller Abgleich', silent: true },
    ].forEach(({ label, silent }) => {
      it(`${label} während der Navigation zur Ausgabenliste: übernimmt die Gruppen, navigiert nicht`, fakeAsync(() => {
        const group = aGroup({ id: 5, name: 'WG' });
        service.leaveNoGroupsState(CARTLIST);

        sideNav([group], silent);

        expect(navigatedTo()).toEqual([CARTLIST]);
        expect(service.groupsSideNav()).toEqual([group]);
        expect(service.activeGroup().id).toBe(5);
        expect(service.hasNoGroups()).toBeFalse();
      }));
    });

    it('Navigation gescheitert: der nächste Abruf verlässt das Onboarding wieder (kein Festhängen)', fakeAsync(() => {
      service.leaveNoGroupsState(CARTLIST);
      navigations[0].finish(false);
      flushMicrotasks();

      sideNav([aGroup({ id: 5 })], true);

      expect(navigatedTo()).toEqual([CARTLIST, OVERVIEW]);
    }));

    it('Navigation mit Fehler abgebrochen: das Token wird ebenfalls freigegeben', fakeAsync(() => {
      navigate.and.callFake(() => Promise.reject(new Error('Guard-Fehler')));
      service.leaveNoGroupsState(CARTLIST);
      flushMicrotasks();
      navigate.and.resolveTo(true);

      sideNav([aGroup({ id: 5 })], true);

      expect(navigatedTo()).toEqual([CARTLIST, OVERVIEW]);
    }));

    it('Navigation abgeschlossen: Verhalten wie bisher – ein späterer Abruf auf einer Onboarding-URL verlässt sie', fakeAsync(() => {
      service.leaveNoGroupsState(CARTLIST);
      navigations[0].finish(true);
      flushMicrotasks();

      sideNav([aGroup({ id: 5 })], true);

      expect(navigatedTo()).toEqual([CARTLIST, OVERVIEW]);
    }));

    // Codex-Review 3 (optional, mit der Planfreigabe beschlossen): A gibt nur sein eigenes Token frei
    it('überlappende Austritte: automatischer A läuft, expliziter B startet, A endet mit false – ein Abruf navigiert nicht', fakeAsync(() => {
      service.leaveNoGroupsState(OVERVIEW);
      service.leaveNoGroupsState(CARTLIST);
      navigations[0].finish(false);
      flushMicrotasks();

      sideNav([aGroup({ id: 5 })], true);

      expect(navigatedTo()).toEqual([OVERVIEW, CARTLIST]);
    }));
  });

  // Codex-Implementierungsreviews 2 und 3: Eine ältere Gruppenantwort (Erfolg oder Fehler) überschrieb eine inzwischen
  // bestätigte Gruppenänderung; verworfen wurde sie dann so, dass ein unvollständiger Stand als geladen galt. Jetzt:
  // veraltete Antwort ändert nichts, gilt nicht als geladen und löst einen neuen Abruf aus.
  describe('ältere Gruppenantwort nach einer bestätigten Gruppenänderung', () => {
    [
      { abruf: 'regulär', silent: false },
      { abruf: 'still', silent: true },
    ].forEach(({ abruf, silent }) => {
      it(`${abruf}: Antwort [] nach erfolgreicher Anlage verdrängt die neue Gruppe nicht, neu geladen wird`, fakeAsync(() => {
        let loaded: Group[] | null | undefined;
        service.sideNavLoaded().then(groups => loaded = groups);
        service.getGroupsForSideNav({ silent });
        const olderLoad = http.expectOne(sideNavUrl);

        service.addGroup(aNewGroup({ name: 'Haushalt' }));
        http.expectOne(addUrl).flush(aGroup({ id: 4, name: 'Haushalt' }));
        flushMicrotasks();
        olderLoad.flush([]);
        flushMicrotasks();

        expect(service.groupsSideNav().map(g => g.id)).toEqual([4]);
        expect(service.activeGroupId()).toBe(4);
        expect(startNavigations()).toBe(0);
        expect(loaded).withContext('veraltete Antwort gilt nicht als geladen').toBeUndefined();

        http.expectOne(sideNavUrl).flush([aGroup({ id: 4, name: 'Haushalt' })]);
        flushMicrotasks();

        expect(loaded!.map(g => g.id)).withContext('erst der neue Abruf schließt sideNavLoaded ab').toEqual([4]);
        expect(service.groupsSideNav().map(g => g.id)).toEqual([4]);
        expect(service.activeGroupId()).toBe(4);
        expect(service.hasNoGroups()).toBeFalse();
        expect(startNavigations()).toBe(0);
      }));
    });

    it('regulär: veralteter Fehler leert die Liste nicht, neu geladen wird (Review 3, F-002)', fakeAsync(() => {
      spyOn(console, 'error');
      service.getGroupsForSideNav();
      const olderLoad = http.expectOne(sideNavUrl);

      service.addGroup(aNewGroup({ name: 'Haushalt' }));
      http.expectOne(addUrl).flush(aGroup({ id: 4, name: 'Haushalt' }));
      flushMicrotasks();
      olderLoad.flush('boom', { status: 500, statusText: 'Server Error' });
      flushMicrotasks();

      expect(service.groupsSideNav().map(g => g.id)).toEqual([4]);
      expect(service.groupOverviewList().map(g => g.id)).toEqual([4]);
      expect(service.activeGroupId()).toBe(4);
      expect(service.groupsLoaded()).toBeFalse();

      http.expectOne(sideNavUrl).flush([aGroup({ id: 4, name: 'Haushalt' })]);
      flushMicrotasks();
      expect(service.groupsLoaded()).toBeTrue();
      expect(startNavigations()).toBe(0);
    }));

    it('erster Abruf, dann Löschung per WebSocket: kein Onboarding aus der unvollständigen Liste, die verbleibende Gruppe zählt (Review 3, F-001)', fakeAsync(() => {
      let loaded: Group[] | null | undefined;
      service.sideNavLoaded().then(groups => loaded = groups);
      service.getGroupsForSideNav();
      const initialLoad = http.expectOne(sideNavUrl);

      // wie AppComponent beim Event delete-group vor dem ersten Laden: Liste noch leer, aber nicht geladen
      expect(service.groupsLoaded()).withContext('vor dem ersten Laden kein Schluss auf „keine Gruppe“').toBeFalse();
      service.markGroupsChanged();
      initialLoad.flush([aGroup({ id: 1 }), aGroup({ id: 2 })]);
      flushMicrotasks();

      expect(loaded).toBeUndefined();
      http.expectOne(sideNavUrl).flush([aGroup({ id: 2 })]);
      flushMicrotasks();

      expect(loaded!.map(g => g.id)).toEqual([2]);
      expect(service.groupsSideNav().map(g => g.id)).toEqual([2]);
      expect(service.hasNoGroups()).toBeFalse();
      expect(startNavigations()).toBe(0);
    }));

    it('regulär: übernommene Aufnahme (WebSocket) wird von einer älteren leeren Antwort nicht verdrängt', fakeAsync(() => {
      service.getGroupsForSideNav();
      const olderLoad = http.expectOne(sideNavUrl);

      // wie AppComponent beim Event add-group-member für den eigenen Nutzer
      service.groupsSideNav.update(groups => [...groups, aGroup({ id: 9, name: 'WG' })]);
      service.markGroupsChanged();
      olderLoad.flush([]);
      flushMicrotasks();

      expect(service.groupsSideNav().map(g => g.id)).toEqual([9]);
      http.expectOne(sideNavUrl).flush([aGroup({ id: 9, name: 'WG' })]);
      flushMicrotasks();
      expect(service.groupsSideNav().map(g => g.id)).toEqual([9]);
      expect(startNavigations()).toBe(0);
    }));

    it('regulär: Anlage während des Storage-Lesens – die neue aktive Gruppe bleibt, kein älteres ACTIVE_GROUP', fakeAsync(() => {
      const wg = aGroup({ id: 1, name: 'WG' });
      const haushalt = aGroup({ id: 4, name: 'Haushalt' });
      let releaseRead!: (group: Group | null) => void;
      const read = storage.getItem.bind(storage);
      spyOn(storage, 'getItem').and.callFake(<T>(key: string): Promise<T | null> => key === 'ACTIVE_GROUP'
        ? new Promise<T | null>(resolve => releaseRead = resolve as (group: Group | null) => void)
        : read<T>(key));
      service.getGroupsForSideNav();
      http.expectOne(sideNavUrl).flush([wg]);
      flushMicrotasks();

      service.addGroup(aNewGroup({ name: 'Haushalt' }));
      http.expectOne(addUrl).flush(haushalt);
      // das Lesen startete vor der Anlage und liefert die damals gespeicherte aktive Gruppe
      releaseRead(wg);
      flushMicrotasks();

      expect(service.activeGroupId()).toBe(4);
      // neuer Abruf; dessen Lesen liefert die inzwischen gespeicherte neue Gruppe
      http.expectOne(sideNavUrl).flush([wg, haushalt]);
      flushMicrotasks();
      releaseRead(haushalt);
      flushMicrotasks();

      expect(service.groupsSideNav().map(g => g.id)).toEqual([1, 4]);
      expect(service.activeGroupId()).toBe(4);
    }));

    // Codex-Implementierungsreview 4, F-001: der Neu-Abruf schlug fehl und leerte die schon geladene Liste
    it('regulär: Neu-Abruf schlägt fehl – die bestätigte Gruppe bleibt, kein falsches Onboarding', fakeAsync(() => {
      spyOn(console, 'error');
      sideNav([]);
      navigate.calls.reset();
      service.getGroupsForSideNav();
      const olderLoad = http.expectOne(sideNavUrl);

      service.addGroup(aNewGroup({ name: 'Haushalt' }));
      http.expectOne(addUrl).flush(aGroup({ id: 4, name: 'Haushalt' }));
      flushMicrotasks();
      olderLoad.flush([]);
      flushMicrotasks();
      http.expectOne(sideNavUrl).flush('boom', { status: 500, statusText: 'Server Error' });
      flushMicrotasks();

      expect(service.groupsSideNav().map(g => g.id)).toEqual([4]);
      expect(service.groupOverviewList().map(g => g.id)).toEqual([4]);
      expect(service.activeGroupId()).toBe(4);
      let loaded: Group[] | null | undefined;
      service.sideNavLoaded().then(groups => loaded = groups);
      flushMicrotasks();
      expect(loaded!.map(g => g.id)).withContext('Start-Guard sieht die Gruppe').toEqual([4]);
      expect(startNavigations()).toBe(0);
    }));

    it('regulär: Ladefehler nach dem ersten erfolgreichen Laden lässt die Liste stehen', fakeAsync(() => {
      spyOn(console, 'error');
      sideNav([aGroup({ id: 5 })]);

      service.getGroupsForSideNav();
      http.expectOne(sideNavUrl).flush('boom', { status: 500, statusText: 'Server Error' });
      flushMicrotasks();

      expect(service.groupsSideNav().map(g => g.id)).toEqual([5]);
    }));

    // Codex-Implementierungsreview 4, F-002: veralteter Fehler im stillen Pfad lud nicht neu
    it('still: veralteter Fehler lädt neu, erst die aktuelle Antwort gilt als geladen', fakeAsync(() => {
      spyOn(console, 'warn');
      let loaded: Group[] | null | undefined;
      service.sideNavLoaded().then(groups => loaded = groups);
      service.getGroupsForSideNav({ silent: true });
      const olderLoad = http.expectOne(sideNavUrl);

      service.markGroupsChanged();
      olderLoad.flush('boom', { status: 500, statusText: 'Server Error' });
      flushMicrotasks();
      expect(loaded).toBeUndefined();

      http.expectOne(sideNavUrl).flush([aGroup({ id: 7 })]);
      flushMicrotasks();

      expect(loaded!.map(g => g.id)).toEqual([7]);
      expect(service.groupsLoaded()).toBeTrue();
    }));

    it('ohne zwischenzeitliche Änderung übernimmt der Abruf seine Antwort wie bisher', fakeAsync(() => {
      service.groupsSideNav.set([aGroup({ id: 9 })]);

      sideNav([aGroup({ id: 5 }), aGroup({ id: 6 })]);

      expect(service.groupsSideNav().map(g => g.id)).toEqual([5, 6]);
      expect(service.groupsLoaded()).toBeTrue();
    }));

    it('groupsLoaded: erst nach dem ersten vollständigen Laden, nach einem Sitzungswechsel wieder nicht', fakeAsync(() => {
      expect(service.groupsLoaded()).toBeFalse();

      sideNav([]);
      expect(service.groupsLoaded()).toBeTrue();

      login(8);
      expect(service.groupsLoaded()).toBeFalse();
    }));
  });

  it('leaveNoGroupsState meldet, ob die Navigation gelang (false auch bei einem Fehler)', async () => {
    expect(await service.leaveNoGroupsState('/domains/tabs/cartlist')).toBeTrue();

    navigate.and.resolveTo(false);
    expect(await service.leaveNoGroupsState('/domains/tabs/cartlist')).toBeFalse();

    navigate.and.rejectWith(new Error('Navigation abgebrochen'));
    expect(await service.leaveNoGroupsState('/domains/tabs/cartlist')).toBeFalse();
  });

  it('leaveNoGroupsState navigiert auch, wenn das Löschen des Willkommensstatus hängt oder scheitert', fakeAsync(() => {
    spyOn(onboarding, 'clearWelcomePending').and.returnValue(new Promise<boolean>(() => undefined));
    service.hasNoGroups.set(true);

    service.leaveNoGroupsState('/domains/tabs/overview');

    expect(service.hasNoGroups()).toBeFalse();
    expect(navigate).toHaveBeenCalledOnceWith('/domains/tabs/overview', { replaceUrl: true });
    expect(onboarding.clearWelcomePending).toHaveBeenCalledOnceWith(userId);
  }));

  describe('Ziel ohne Gruppen: Willkommen oder Ersteinrichtung (DIV-113)', () => {
    const welcomeNavigations = () => navigate.calls.allArgs().filter(([url]) => url === '/onboarding/welcome').length;

    it('neu registrierter Nutzer (Willkommen offen) → Willkommen', fakeAsync(() => {
      onboarding.markWelcomePending(userId);
      flushMicrotasks();

      sideNav([]);

      expect(welcomeNavigations()).toBe(1);
      expect(startNavigations()).toBe(0);
    }));

    it('bestehender Nutzer ohne Gruppe (kein Status) → Ersteinrichtung, kein Willkommen', fakeAsync(() => {
      sideNav([]);

      expect(startNavigations()).toBe(1);
      expect(welcomeNavigations()).toBe(0);
    }));

    it('offenes Willkommen eines anderen Nutzers auf dem Gerät zählt nicht', fakeAsync(() => {
      onboarding.markWelcomePending(99);
      flushMicrotasks();

      sideNav([]);

      expect(startNavigations()).toBe(1);
      expect(welcomeNavigations()).toBe(0);
    }));

    it('Willkommen abgeschlossen → beim nächsten Start ohne Gruppen die Ersteinrichtung', fakeAsync(() => {
      onboarding.markWelcomePending(userId);
      onboarding.clearWelcomePending(userId);
      flushMicrotasks();

      sideNav([]);

      expect(startNavigations()).toBe(1);
      expect(welcomeNavigations()).toBe(0);
    }));

    it('Reihenfolge a: ein älterer false-Read überschreibt die Navigation der Registrierung zum Willkommen nicht', fakeAsync(() => {
      const release = holdWelcomeRead();
      sideNav([]);

      service.navigateInOnboarding('/onboarding/welcome');
      release(false);
      flushMicrotasks();

      expect(startNavigations()).toBe(0);
      expect(navigate.calls.mostRecent().args[0]).toBe('/onboarding/welcome');
    }));

    it('Reihenfolge b: ein älterer true-Read öffnet ein abgeschlossenes Willkommen nicht erneut', fakeAsync(() => {
      const release = holdWelcomeRead();
      sideNav([]);

      service.navigateInOnboarding('/onboarding/start');
      release(true);
      flushMicrotasks();

      expect(welcomeNavigations()).toBe(0);
      expect(navigate.calls.mostRecent().args[0]).toBe('/onboarding/start');
    }));
  });

  describe('registrationGuard', () => {
    it('welcome: dieselbe Sitzung, kein Austritt, keine Gruppen', () => {
      expect(service.registrationGuard()()).toBe('welcome');
    });

    it('app: der erste Gruppenabruf hat schon eine Mitgliedschaft geliefert', fakeAsync(() => {
      const target = service.registrationGuard();

      sideNav([aGroup({ id: 5 })]);

      expect(target()).toBe('app');
    }));

    it('none: Sitzung gewechselt', () => {
      const target = service.registrationGuard();
      login(8);

      expect(target()).toBe('none');
    });

    it('none: ein Austritt aus dem 0-Gruppen-Zustand hat schon navigiert', () => {
      const target = service.registrationGuard();
      service.leaveNoGroupsState('/domains/tabs/overview');

      expect(target()).toBe('none');
    });

    it('ein weiterer Eintritt (initUser) macht das Ziel nicht ungültig', fakeAsync(() => {
      const target = service.registrationGuard();

      sideNav([]);

      expect(target()).toBe('welcome');
    }));
  });

  describe('sideNavLoaded (Start-Guard)', () => {
    function loaded(): { value: () => Group[] | null | undefined } {
      let value: Group[] | null | undefined;
      service.sideNavLoaded().then(v => value = v);
      return { value: () => value };
    }

    it('wartet auf den Ladevorgang der Sitzung und liefert die Gruppen', fakeAsync(() => {
      const waiting = loaded();
      flushMicrotasks();
      expect(waiting.value()).toBeUndefined();

      sideNav([aGroup({ id: 5 })]);

      expect(waiting.value()!.map(g => g.id)).toEqual([5]);
    }));

    it('liefert sofort, wenn die Liste in dieser Sitzung schon geladen ist (auch leer)', fakeAsync(() => {
      sideNav([]);

      const now = loaded();
      flushMicrotasks();

      expect(now.value()).toEqual([]);
    }));

    it('liefert null, wenn das Laden fehlschlägt', fakeAsync(() => {
      spyOn(console, 'error');
      const waiting = loaded();
      service.getGroupsForSideNav();
      http.expectOne(sideNavUrl).flush('boom', { status: 500, statusText: 'Server Error' });
      flushMicrotasks();

      expect(waiting.value()).toBeNull();
    }));

    it('wartet nach einem Sitzungswechsel auf die Liste der neuen Sitzung', fakeAsync(() => {
      sideNav([aGroup({ id: 5 })]);
      login(8);

      const waiting = loaded();
      flushMicrotasks();
      expect(waiting.value()).toBeUndefined();

      sideNav([]);
      expect(waiting.value()).toEqual([]);
    }));

    it('zählt auch einen erfolgreichen stillen Abgleich', fakeAsync(() => {
      const waiting = loaded();

      sideNav([aGroup({ id: 6 })], true);

      expect(waiting.value()!.map(g => g.id)).toEqual([6]);
    }));
  });

  describe('addGroup – Antwort nach Sitzungswechsel (stale)', () => {
    [
      { fall: 'Erfolg', flush: (req: TestRequest) => req.flush(aGroup({ id: 4, name: 'Haushalt' })) },
      { fall: 'Fehler', flush: (req: TestRequest) => req.flush('Server error', { status: 500, statusText: 'Server Error' }) },
    ].forEach(({ fall, flush }) => {
      it(`${fall} nach Logout bzw. Nutzerwechsel: kein State, kein ACTIVE_GROUP, kein Hinweis, Ergebnis stale`, fakeAsync(() => {
        let result: string | undefined;
        service.addGroup(aNewGroup({ name: 'Haushalt' })).then(r => result = r);
        const req = http.expectOne(addUrl);

        login(8);
        flush(req);
        flushMicrotasks();

        expect(result).toBe('stale');
        expect(service.groupsSideNav()).toEqual([]);
        expect(service.groupOverviewList()).toEqual([]);
        expect(service.activeGroupId()).toBe(Init.DEFAULT_GROUP.id);
        let stored: Group | null = null;
        storage.getItem<Group>('ACTIVE_GROUP').then(g => stored = g);
        flushMicrotasks();
        expect(stored).toBeNull();
        expect(alerts.showToast).not.toHaveBeenCalled();
      }));
    });
  });

  describe('onboardingGuard', () => {
    it('gilt bei derselben Sitzung, ohne Austritt und ohne Gruppen', () => {
      expect(service.onboardingGuard()()).toBeTrue();
    });

    it('gilt nicht mehr nach einem Sitzungswechsel, einem Austritt oder sobald Gruppen bekannt sind', () => {
      const nachSitzungswechsel = service.onboardingGuard();
      login(8);
      const nachAustritt = service.onboardingGuard();
      service.leaveNoGroupsState('/domains/tabs/overview');
      const mitGruppen = service.onboardingGuard();
      service.groupsSideNav.set([aGroup()]);

      expect(nachSitzungswechsel()).toBeFalse();
      expect(nachAustritt()).toBeFalse();
      expect(mitGruppen()).toBeFalse();
    });

    it('bleibt gültig, wenn nur ein weiterer Eintritt stattfindet', fakeAsync(() => {
      const guard = service.onboardingGuard();

      sideNav([]);

      expect(guard()).toBeTrue();
    }));
  });
});

describe('GroupService – canInviteToActiveGroup (Empty-State „Personen einladen“)', () => {
  let service: GroupService;
  let session: BehaviorSubject<User | null>;
  const me = 7;
  const other = { id: 8, userName: 'Bea' };
  const wg = aGroup({ id: 1, name: 'WG' });
  const urlaub = aGroup({ id: 2, name: 'Urlaub' });
  /** Live-Event `add-group-member` bzw. `remove-group-member` für die Gruppe mit `me` als Owner. */
  const membersEvent = (members: { id: number; userName: string }[]): GroupMembersEvent => ({
    id: wg.id, name: wg.name, ownerName: 'Ich', ownerId: me, members, dateCreated: REFERENCE_DATE, currencyCode: 'EUR',
    updatedMember: other,
  });

  beforeEach(() => {
    session = new BehaviorSubject<User | null>(aLoggedInUser({ id: me }));
    const auth = authServiceStub(null);
    (Object.getOwnPropertyDescriptor(auth, 'user')!.get as jasmine.Spy).and.returnValue(session);
    TestBed.configureTestingModule({
      providers: [
        ...provideServiceTesting(),
        { provide: AlertService, useValue: alertServiceSpy() },
        { provide: StorageService, useValue: storageServiceFake() },
        { provide: AuthService, useValue: auth },
      ],
    });
    service = TestBed.inject(GroupService);
    service.setActiveGroup(wg);
  });

  it('ist nur für den Admin sichtbar, der allein in der aktiven Gruppe ist', () => {
    expect(service.canInviteToActiveGroup()).withContext('ohne Übersichtseintrag').toBeFalse();

    service.groupOverviewList.set([aGroupOverview({ id: wg.id, ownerId: me, memberCount: 0 })]);
    expect(service.canInviteToActiveGroup()).withContext('Admin allein').toBeTrue();

    service.groupOverviewList.set([aGroupOverview({ id: wg.id, ownerId: me, memberCount: 1 })]);
    expect(service.canInviteToActiveGroup()).withContext('Admin mit Mitglied').toBeFalse();

    service.groupOverviewList.set([aGroupOverview({ id: wg.id, ownerId: 99, memberCount: 0 })]);
    expect(service.canInviteToActiveGroup()).withContext('kein Admin (keine Einladungsberechtigung)').toBeFalse();
  });

  it('folgt dem Gruppenwechsel', () => {
    service.groupOverviewList.set([
      aGroupOverview({ id: wg.id, ownerId: me, memberCount: 0 }),
      aGroupOverview({ id: urlaub.id, ownerId: me, memberCount: 2 }),
    ]);
    expect(service.canInviteToActiveGroup()).toBeTrue();

    service.setActiveGroup(urlaub);
    expect(service.canInviteToActiveGroup()).withContext('Gruppe mit Mitgliedern').toBeFalse();

    service.setActiveGroup(wg);
    expect(service.canInviteToActiveGroup()).withContext('zurück zur Gruppe, in der ich allein bin').toBeTrue();
  });

  it('verschwindet, sobald ein Mitglied beitritt (Live-Event), und erscheint wieder, wenn es geht', () => {
    service.groupOverviewList.set([aGroupOverview({ id: wg.id, ownerId: me, memberCount: 0 })]);

    service.groupOverviewList.update(groups => applyMemberAddedToOverview(groups, membersEvent([other]), me));
    expect(service.canInviteToActiveGroup()).withContext('Mitglied beigetreten').toBeFalse();

    service.groupOverviewList.update(groups => applyMemberRemovedFromOverview(groups, membersEvent([]), me));
    expect(service.canInviteToActiveGroup()).withContext('Mitglied wieder ausgetreten').toBeTrue();
  });

  it('verschwindet nach einem Owner-Wechsel', () => {
    service.groupOverviewList.set([aGroupOverview({ id: wg.id, ownerId: me, memberCount: 0 })]);

    service.groupOverviewList.update(groups => applyOwnerChangeToOverview(groups, { groupId: wg.id, newOwner: other }));

    expect(service.canInviteToActiveGroup()).toBeFalse();
  });

  it('folgt der Anmeldung: nach Logout nie, nach Nutzerwechsel für den neuen Nutzer', () => {
    const overview = [aGroupOverview({ id: wg.id, ownerId: me, memberCount: 0 })];
    service.groupOverviewList.set(overview);
    expect(service.canInviteToActiveGroup()).toBeTrue();

    session.next(null);
    expect(service.canInviteToActiveGroup()).withContext('Logout').toBeFalse();

    session.next(aLoggedInUser({ id: 99 }));
    service.setActiveGroup(wg);
    service.groupOverviewList.set(overview);
    expect(service.canInviteToActiveGroup()).withContext('anderer Nutzer, nicht Admin').toBeFalse();
  });
});
