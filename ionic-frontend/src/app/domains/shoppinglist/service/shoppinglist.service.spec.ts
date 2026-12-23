import { HttpTestingController } from '@angular/common/http/testing';
import { WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TranslateService } from '@ngx-translate/core';
import { BehaviorSubject } from 'rxjs';
import { AuthService } from 'src/app/auth/auth.service';
import { User } from 'src/app/auth/user';
import { Init } from 'src/app/constants/default-values';
import { AlertService } from 'src/app/service/alert.service';
import { GroupService } from 'src/app/service/group.service';
import { StorageService } from 'src/app/service/storage.service';
import { environment } from 'src/environments/environment';
import { aGroup, aLoggedInUser, aShoppingItem, aShoppingList } from 'src/testing/test-data';
import { alertServiceSpy, authServiceStub, provideServiceTesting, storageServiceFake, appUpdateServiceFake, AppUpdateServiceFake } from 'src/testing/test-providers';
import { AppUpdateService } from 'src/app/service/app-update.service';
import { AddEditShoppingItemDto } from '../model/add-edit-shopping-item-dto';
import { AddEditShoppinglistDto } from '../model/add-edit-shoppinglist-dto';
import { ShoppinglistDto } from '../model/shoppinglist-dto';
import { ShoppingitemMovedDto } from '../model/shoppingitem-moved-dto';
import { deleteItem, updateItem } from '../shoppinglist-events';
import { findItem } from '../shoppinglist-completion';
import { ShoppinglistService } from './shoppinglist.service';

// Die Einkaufslisten-Specs prüfen nur Zustand und HTTP, keine Navigation (z. B. server-unavailable),
// damit sie gültig bleiben, wenn die Listen offline-fähig werden.
describe('ShoppinglistService', () => {
  let service: ShoppinglistService;
  let http: HttpTestingController;
  let existing: ShoppinglistDto[];
  let alerts: jasmine.SpyObj<AlertService>;
  let groupService: GroupService;
  /** steuerbarer Anmeldestatus (Logout/Login), den GroupService beobachtet */
  let user$: BehaviorSubject<User | null>;
  const api = `${environment.apiBaseUrl}/api/groups`;
  const forbidden = { status: 403, statusText: 'Forbidden' };
  const forbiddenBody = 'User with ID 5 is either a member nor the owner of the group';
  /** add-item legt an (201); 200 hieße „offener Eintrag gleichen Namens vorhanden“ (DIV-23) */
  const created = { status: 201, statusText: 'Created' };

  const listDto = (overrides: Partial<AddEditShoppinglistDto> = {}): AddEditShoppinglistDto =>
    ({ id: null, name: 'Baumarkt', groupId: 1, ...overrides });
  const itemDto = (overrides: Partial<AddEditShoppingItemDto> = {}): AddEditShoppingItemDto =>
    ({ id: null, name: 'Milch', completed: false, shoppingListId: 10, groupId: 1, ...overrides });

  beforeEach(() => {
    alerts = alertServiceSpy();
    user$ = new BehaviorSubject<User | null>(aLoggedInUser());
    const auth = authServiceStub(null);
    (Object.getOwnPropertyDescriptor(auth, 'user')!.get as jasmine.Spy).and.returnValue(user$);
    TestBed.configureTestingModule({
      providers: [
        ...provideServiceTesting(),
        { provide: AppUpdateService, useValue: appUpdateServiceFake() },
        { provide: AlertService, useValue: alerts },
        { provide: StorageService, useValue: storageServiceFake() },
        { provide: AuthService, useValue: auth },
      ],
    });
    groupService = TestBed.inject(GroupService);
    service = TestBed.inject(ShoppinglistService);
    http = TestBed.inject(HttpTestingController);

    // Zwei Listen, damit sich prüfen lässt, dass nur die betroffene Liste geändert wird.
    existing = [
      aShoppingList({
        id: 10, name: 'Supermarkt',
        shoppingItems: [aShoppingItem({ id: 11 }), aShoppingItem({ id: 12, completed: true }), aShoppingItem({ id: 13, completed: true })],
      }),
      aShoppingList({ id: 20, name: 'Drogerie', shoppingItems: [aShoppingItem({ id: 21, completed: true })] }),
    ];
    service.getShoppingLists().set(existing);
  });

  afterEach(() => http.verify());

  describe('Laden', () => {
    const url = `${api}/shopping-lists-with-items/7`;

    it('lädt die Listen der Gruppe mit allen Einträgen', () => {
      const loaded = [aShoppingList({ shoppingItems: [aShoppingItem()] })];
      const onComplete = jasmine.createSpy('onComplete');

      service.getShoppingListsWithItems(aGroup({ id: 7 }), onComplete);
      http.expectOne(url).flush(loaded);

      expect(service.getShoppingLists()()).toEqual(loaded);
      expect(onComplete).toHaveBeenCalledTimes(1);
    });

    // Regression DIV-84 (F-02): früher leerte ein Ladefehler die Listen (Pull-to-Refresh ohne Netz)
    it('behält die Listen bei einem Ladefehler', () => {
      spyOn(console, 'error');
      const onComplete = jasmine.createSpy('onComplete');

      service.getShoppingListsWithItems(aGroup({ id: 7 }), onComplete);
      http.expectOne(url).flush('Server error', { status: 500, statusText: 'Server Error' });

      expect(service.getShoppingLists()()).toBe(existing);
      expect(onComplete).toHaveBeenCalledTimes(1);
    });

    it('behält die Listen, wenn das Netz fehlt (Status 0)', () => {
      spyOn(console, 'error');

      service.getShoppingListsWithItems(aGroup({ id: 7 }));
      http.expectOne(url).error(new ProgressEvent('error'), { status: 0, statusText: 'Unknown Error' });

      expect(service.getShoppingLists()()).toBe(existing);
    });

    // DIV-115: onComplete meldet nur das HTTP-Ergebnis; listsConfirmed = Listen des aktuellen Kontexts mindestens einmal
    // erfolgreich geladen. Fehler, Mutationen und Events ändern es nicht, ein Kontextwechsel setzt es zurück.
    describe('Bestätigung und onComplete (DIV-115)', () => {
      const serverError = { status: 500, statusText: 'Server Error' };

      beforeEach(() => {
        groupService.setActiveGroup(aGroup({ id: 7 }));
        TestBed.flushEffects();
        spyOn(console, 'error');
        spyOn(console, 'warn');
      });

      it('Erfolg: onComplete(true), bestätigt', () => {
        const done = jasmine.createSpy('done');
        expect(service.listsConfirmed()).toBeFalse();

        service.getShoppingListsWithItems(aGroup({ id: 7 }), done);
        http.expectOne(url).flush([]);

        expect(done).toHaveBeenCalledOnceWith(true);
        expect(service.listsConfirmed()).toBeTrue();
      });

      it('Fehler (auch still): onComplete(false), Bestätigung unverändert', () => {
        const first = jasmine.createSpy('first');
        service.getShoppingListsWithItems(aGroup({ id: 7 }), first);
        http.expectOne(url).flush('Server error', serverError);
        expect(first).toHaveBeenCalledOnceWith(false);
        expect(service.listsConfirmed()).toBeFalse();

        service.getShoppingListsWithItems(aGroup({ id: 7 }));
        http.expectOne(url).flush(existing);
        const regular = jasmine.createSpy('regular');
        const silent = jasmine.createSpy('silent');
        service.getShoppingListsWithItems(aGroup({ id: 7 }), regular);
        http.expectOne(url).flush('Server error', serverError);
        service.getShoppingListsWithItems(aGroup({ id: 7 }), silent, { silent: true });
        http.expectOne(url).error(new ProgressEvent('error'));

        expect(regular).toHaveBeenCalledOnceWith(false);
        expect(silent).toHaveBeenCalledOnceWith(false);
        expect(service.listsConfirmed()).toBeTrue();
      });

      it('stiller Erfolg (Resync) bestätigt', () => {
        const done = jasmine.createSpy('done');
        service.getShoppingListsWithItems(aGroup({ id: 7 }), done, { silent: true });
        http.expectOne(url).flush([]);

        expect(done).toHaveBeenCalledOnceWith(true);
        expect(service.listsConfirmed()).toBeTrue();
      });

      it('verworfene Antwort (Gruppe inzwischen gewechselt): onComplete(true), neue Gruppe bleibt unbestätigt', () => {
        const done = jasmine.createSpy('done');
        service.getShoppingListsWithItems(aGroup({ id: 7 }), done);
        const old = http.expectOne(url);
        groupService.setActiveGroup(aGroup({ id: 8 }));
        TestBed.flushEffects();

        old.flush(existing);

        expect(done).toHaveBeenCalledOnceWith(true);
        expect(service.getShoppingLists()()).toEqual([]);
        expect(service.listsConfirmed()).toBeFalse();
      });

      it('Kontextwechsel (Gruppe, Sitzung) setzt die Bestätigung zurück', () => {
        service.getShoppingListsWithItems(aGroup({ id: 7 }));
        http.expectOne(url).flush([]);
        expect(service.listsConfirmed()).toBeTrue();

        groupService.setActiveGroup(aGroup({ id: 8 }));
        TestBed.flushEffects();
        expect(service.listsConfirmed()).toBeFalse();

        service.getShoppingListsWithItems(aGroup({ id: 8 }));
        http.expectOne(`${api}/shopping-lists-with-items/8`).flush([]);
        expect(service.listsConfirmed()).toBeTrue();

        user$.next(null);
        user$.next(aLoggedInUser());
        TestBed.flushEffects();
        expect(service.listsConfirmed()).toBeFalse();
      });

      it('während eines Drags zurückgestellte Ladeantwort bestätigt erst beim Anwenden', () => {
        service.holdUpdates();
        service.getShoppingListsWithItems(aGroup({ id: 7 }));
        http.expectOne(url).flush([]);
        expect(service.listsConfirmed()).toBeFalse();

        service.releaseUpdates();

        expect(service.listsConfirmed()).toBeTrue();
      });
    });

    // DIV-115, Codex-Implementierungsreview F-001: eine GET-Antwort mit älterem Stand darf eine inzwischen bestätigte
    // Listenanlage nicht wieder entfernen und eine bestätigte Löschung nicht rückgängig machen.
    describe('Listenanlage und -löschung während eines laufenden GETs (DIV-115, F-001)', () => {
      const listIds = () => service.getShoppingLists()().map(list => list.id);
      const addUrl = `${api}/shopping-list/add`;
      const deleteUrl = `${api}/shopping-list/delete`;

      beforeEach(() => {
        groupService.setActiveGroup(aGroup({ id: 7 }));
        TestBed.flushEffects();
      });

      it('WebSocket add-list während eines stillen Resyncs: die ältere leere Antwort entfernt die Liste nicht', () => {
        service.getShoppingListsWithItems(aGroup({ id: 7 }));
        http.expectOne(url).flush([]);

        service.getShoppingListsWithItems(aGroup({ id: 7 }), undefined, { silent: true });
        const resync = http.expectOne(url);
        service.onListAdded({ id: 30, name: 'Neu', groupId: 7 });
        resync.flush([]);

        expect(listIds()).toEqual([30]);
        expect(service.listsConfirmed()).toBeTrue();
      });

      it('eigene Anlage (REST) während eines GETs: die ältere Antwort entfernt die Liste nicht', () => {
        service.getShoppingListsWithItems(aGroup({ id: 7 }));
        const load = http.expectOne(url);
        service.addShoppingList(listDto({ name: 'Neu', groupId: 7 }));
        http.expectOne(addUrl).flush(listDto({ id: 30, name: 'Neu', groupId: 7 }));

        load.flush([aShoppingList({ id: 10 })]);

        expect(listIds()).toEqual([10, 30]);
      });

      it('eigene Löschung (REST) während eines GETs: die ältere Antwort bringt die Liste nicht zurück', () => {
        service.getShoppingListsWithItems(aGroup({ id: 7 }));
        http.expectOne(url).flush([aShoppingList({ id: 10 }), aShoppingList({ id: 20 })]);

        service.getShoppingListsWithItems(aGroup({ id: 7 }));
        const load = http.expectOne(url);
        service.deleteShoppingList(listDto({ id: 10, groupId: 7 }));
        http.expectOne(deleteUrl).flush(null);
        load.flush([aShoppingList({ id: 10 }), aShoppingList({ id: 20 })]);

        expect(listIds()).toEqual([20]);
      });

      it('WebSocket delete-list während eines GETs (wie der Seiten-Handler): die ältere Antwort bringt die Liste nicht zurück', () => {
        service.getShoppingListsWithItems(aGroup({ id: 7 }));
        http.expectOne(url).flush([aShoppingList({ id: 10 })]);

        service.getShoppingListsWithItems(aGroup({ id: 7 }), undefined, { silent: true });
        const load = http.expectOne(url);
        service.applyOrDefer(() => {
          service.getShoppingLists().update(lists => lists.filter(list => list.id !== 10));
          service.removeItemScope(10);
        });
        load.flush([aShoppingList({ id: 10 })]);

        expect(listIds()).toEqual([]);
        expect(service.listsConfirmed()).toBeTrue();
      });

      it('ein GET, der erst nach der Anlage startet, enthält sie schon: keine doppelte Liste', () => {
        service.getShoppingListsWithItems(aGroup({ id: 7 }));
        const older = http.expectOne(url);
        service.onListAdded({ id: 30, name: 'Neu', groupId: 7 });
        service.getShoppingListsWithItems(aGroup({ id: 7 }));
        const newer = http.expectOne(req => req.url === url && req !== older.request);

        newer.flush([aShoppingList({ id: 30, name: 'Neu' })]);
        older.flush([]);

        expect(listIds()).toEqual([30]);
      });

      it('die nachgespielte Liste behält ihren Platz am Ende der Reihenfolge', () => {
        service.getShoppingListsWithItems(aGroup({ id: 7 }));
        http.expectOne(url).flush([aShoppingList({ id: 10, listOrderRevision: 2 }), aShoppingList({ id: 20, listOrderRevision: 2 })]);

        service.getShoppingListsWithItems(aGroup({ id: 7 }));
        const load = http.expectOne(url);
        service.onListAdded({ id: 30, name: 'Neu', groupId: 7 });
        load.flush([aShoppingList({ id: 20, listOrderRevision: 2 }), aShoppingList({ id: 10, listOrderRevision: 2 })]);

        expect(listIds()).toEqual([20, 10, 30]);
      });

      it('ohne laufenden GET wird nichts gemerkt: eine spätere Antwort ohne die Liste gilt (Serverstand)', () => {
        service.getShoppingListsWithItems(aGroup({ id: 7 }));
        http.expectOne(url).flush([]);
        service.onListAdded({ id: 30, name: 'Neu', groupId: 7 });

        service.getShoppingListsWithItems(aGroup({ id: 7 }));
        http.expectOne(url).flush([]);

        expect(listIds()).toEqual([]);
      });

      it('Kontextwechsel verwirft gemerkte Anlagen: nach A→B→A taucht die alte Liste nicht wieder auf', () => {
        service.getShoppingListsWithItems(aGroup({ id: 7 }));
        const old = http.expectOne(url);
        service.onListAdded({ id: 30, name: 'Neu', groupId: 7 });
        groupService.setActiveGroup(aGroup({ id: 8 }));
        TestBed.flushEffects();
        groupService.setActiveGroup(aGroup({ id: 7 }));
        TestBed.flushEffects();

        service.getShoppingListsWithItems(aGroup({ id: 7 }));
        const current = http.expectOne(req => req.url === url && req !== old.request);
        old.flush([]);
        current.flush([]);

        expect(listIds()).toEqual([]);
      });
    });

    describe('Kontextwechsel (DIV-84)', () => {
      beforeEach(() => {
        groupService.setActiveGroup(aGroup({ id: 7 }));
        TestBed.flushEffects();
        service.getShoppingLists().set(existing);
      });

      it('Gruppenwechsel leert die Listen der alten Gruppe, auch wenn das Laden der neuen scheitert', () => {
        spyOn(console, 'error');

        groupService.setActiveGroup(aGroup({ id: 8 }));
        TestBed.flushEffects();
        expect(service.getShoppingLists()()).withContext('sofort nach dem Wechsel').toEqual([]);

        service.getShoppingListsWithItems(aGroup({ id: 8 }));
        http.expectOne(`${api}/shopping-lists-with-items/8`).flush('Server error', { status: 500, statusText: 'Server Error' });

        expect(service.getShoppingLists()()).toEqual([]);
      });

      it('Gruppenwechsel ohne durchgelaufenen Effect: der Ladestart leert trotzdem die alten Listen', () => {
        groupService.setActiveGroup(aGroup({ id: 8 }));

        service.getShoppingListsWithItems(aGroup({ id: 8 }));

        expect(service.getShoppingLists()()).toEqual([]);
        http.expectOne(`${api}/shopping-lists-with-items/8`).flush([]);
      });

      it('Logout leert die Listen', () => {
        user$.next(null);
        TestBed.flushEffects();

        expect(service.getShoppingLists()()).toEqual([]);
      });

      it('Umbenennung der aktiven Gruppe leert die Listen nicht', () => {
        groupService.setActiveGroup(aGroup({ id: 7, name: 'Neuer Name' }));
        TestBed.flushEffects();

        expect(service.getShoppingLists()()).toBe(existing);
      });
    });

    it('still: lässt die Listen bei einem Ladefehler unverändert', () => {
      spyOn(console, 'warn');
      const onComplete = jasmine.createSpy('onComplete');

      service.getShoppingListsWithItems(aGroup({ id: 7 }), onComplete, { silent: true });
      http.expectOne(url).flush('Server error', { status: 500, statusText: 'Server Error' });

      expect(service.getShoppingLists()()).toBe(existing);
      expect(onComplete).toHaveBeenCalledTimes(1);
    });

    it('still: ersetzt die Listen bei Erfolg, solange die Gruppe noch aktuell ist', () => {
      const loaded = [aShoppingList()];

      service.getShoppingListsWithItems(aGroup({ id: 7 }), undefined, { silent: true, isCurrent: () => true });
      http.expectOne(url).flush(loaded);

      expect(service.getShoppingLists()()).toEqual(loaded);
    });

    it('still: verwirft eine verspätete Antwort für Gruppe A, wenn inzwischen die Listen von Gruppe B geladen sind', () => {
      let activeGroupId = 7;
      const listenVonB = [aShoppingList({ name: 'Listen von B' })];

      service.getShoppingListsWithItems(aGroup({ id: 7 }), undefined, { silent: true, isCurrent: () => activeGroupId === 7 });
      activeGroupId = 8;
      service.getShoppingListsWithItems(aGroup({ id: 8 }));
      http.expectOne(`${api}/shopping-lists-with-items/8`).flush(listenVonB);
      http.expectOne(url).flush([aShoppingList({ name: 'Listen von A' })]);

      expect(service.getShoppingLists()()).toEqual(listenVonB);
    });

    it('leert die Listen für die Platzhalter-Gruppe ohne Request', () => {
      const onComplete = jasmine.createSpy('onComplete');

      service.getShoppingListsWithItems(Init.DEFAULT_GROUP, onComplete);

      http.expectNone(() => true);
      expect(service.getShoppingLists()()).toEqual([]);
      expect(onComplete).toHaveBeenCalledTimes(1);
    });
  });

  describe('Listen', () => {
    it('hängt eine neue Liste nach dem Speichern ohne Einträge an', () => {
      const dto = listDto();

      service.addShoppingList(dto);
      const req = http.expectOne(`${api}/shopping-list/add`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual(dto);
      req.flush({ ...dto, id: 30 });

      expect(service.getShoppingLists()()).toEqual([...existing, { id: 30, name: 'Baumarkt', shoppingItems: [] }]);
    });

    it('lässt die Listen unverändert und zeigt einen Toast, wenn das Anlegen fehlschlägt', () => {
      service.addShoppingList(listDto());
      http.expectOne(`${api}/shopping-list/add`).flush(forbiddenBody, forbidden);

      expect(service.getShoppingLists()()).toEqual(existing);
      expect(alerts.showToast).toHaveBeenCalledOnceWith('alerts.shoppinglist.save.error');
    });

    it('benennt die Liste nach dem Speichern um und behält ihre Einträge', () => {
      const dto = listDto({ id: 10, name: 'Wochenmarkt' });

      service.updateShoppingList(dto);
      const req = http.expectOne(`${api}/shopping-list/update`);
      expect(req.request.method).toBe('PUT');
      expect(req.request.body).toEqual(dto);
      req.flush(dto);

      expect(service.getShoppingLists()()).toEqual([{ ...existing[0], name: 'Wochenmarkt' }, existing[1]]);
    });

    it('lässt die Listen unverändert und zeigt einen Toast, wenn das Umbenennen fehlschlägt', () => {
      service.updateShoppingList(listDto({ id: 10, name: 'Wochenmarkt' }));
      http.expectOne(`${api}/shopping-list/update`).flush(forbiddenBody, forbidden);

      expect(service.getShoppingLists()()).toEqual(existing);
      expect(alerts.showToast).toHaveBeenCalledOnceWith('alerts.shoppinglist.save.error');
    });

    it('entfernt die Liste nach dem Löschen', () => {
      const dto = listDto({ id: 10, name: 'Supermarkt' });

      service.deleteShoppingList(dto);
      const req = http.expectOne(`${api}/shopping-list/delete`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual(dto);
      req.flush(null);

      expect(service.getShoppingLists()()).toEqual([existing[1]]);
    });

    it('lässt die Listen unverändert und zeigt einen Toast, wenn das Löschen fehlschlägt', () => {
      service.deleteShoppingList(listDto({ id: 10, name: 'Supermarkt' }));
      http.expectOne(`${api}/shopping-list/delete`).flush(forbiddenBody, forbidden);

      expect(service.getShoppingLists()()).toEqual(existing);
      expect(alerts.showToast).toHaveBeenCalledOnceWith('alerts.shoppinglist.save.error');
    });
  });

  // DIV-84 (F-03, E-15): optimistisch über den State, keine Mutation, bei dauerhaftem Fehler Rücksprung und Toast
  describe('Abhaken (setItemCompleted)', () => {
    const updateUrl = `${api}/shopping-list/update-item`;
    const serverError = { status: 500, statusText: 'Server Error' };
    /** dauerhafter Fehler: Eintrag passt nicht (mehr) zu Liste/Gruppe */
    const notFound = { status: 404, statusText: 'Not Found' };
    const itemOf = (itemId: number) => findItem(service.getShoppingLists()(), itemId)!;
    const antwort = (overrides: Partial<AddEditShoppingItemDto> = {}): AddEditShoppingItemDto =>
      ({ id: 11, name: itemOf(11).name, completed: true, shoppingListId: 10, groupId: 1, ...overrides });

    beforeEach(() => {
      spyOn(console, 'error');
      groupService.setActiveGroup(aGroup({ id: 1 }));
      TestBed.flushEffects();
      service.getShoppingLists().set(existing);
    });

    it('setzt den Status sofort als neues Objekt und sendet den Eintrag', () => {
      const original = existing[0].shoppingItems[0];

      service.setItemCompleted(10, 11, true);

      expect(itemOf(11).completed).toBeTrue();
      expect(itemOf(11)).not.toBe(original);
      expect(original.completed).withContext('Item-Objekt nicht mutiert').toBeFalse();
      expect(service.getShoppingLists()()[1]).withContext('andere Liste unverändert').toBe(existing[1]);
      const req = http.expectOne(updateUrl);
      expect(req.request.method).toBe('PUT');
      expect(req.request.body).toEqual({ id: 11, name: original.name, completed: true, shoppingListId: 10, groupId: 1 });
      req.flush(antwort());
    });

    it('Erfolg: Status und Name aus der Antwort, kein Toast', () => {
      service.setItemCompleted(10, 11, true);
      http.expectOne(updateUrl).flush(antwort({ name: 'Hafermilch' }));

      expect(itemOf(11)).toEqual({ id: 11, name: 'Hafermilch', completed: true });
      expect(alerts.showToast).not.toHaveBeenCalled();
    });

    it('dauerhafter Fehler: der Haken springt zurück, dezenter Toast', () => {
      service.setItemCompleted(10, 11, true);
      http.expectOne(updateUrl).flush('Not found', notFound);

      expect(itemOf(11).completed).toBeFalse();
      expect(alerts.showToast).toHaveBeenCalledOnceWith('alerts.shoppinglist.save.error');
    });

    it('Reaktivieren scheitert: der Eintrag ist wieder erledigt', () => {
      service.setItemCompleted(10, 12, false);
      http.expectOne(updateUrl).flush(forbiddenBody, forbidden);

      expect(itemOf(12).completed).toBeTrue();
    });

    it('zweiter Tap während des Requests: nur ein Request, danach der neue Wunsch, Ergebnis aus der letzten Antwort', () => {
      service.setItemCompleted(10, 11, true);
      const first = http.expectOne(updateUrl);
      service.setItemCompleted(10, 11, false);
      http.expectNone(updateUrl);
      expect(itemOf(11).completed).toBeFalse();

      first.flush(antwort({ completed: true }));
      expect(itemOf(11).completed).withContext('Wunsch bleibt sichtbar').toBeFalse();
      const second = http.expectOne(updateUrl);
      expect(second.request.body.completed).toBeFalse();
      second.flush(antwort({ completed: false }));

      expect(itemOf(11).completed).toBeFalse();
      http.expectNone(updateUrl);
    });

    it('zweimal schnell, der erste Request scheitert dauerhaft: Rücksprung auf den Stand vor dem ersten Tap, kein Nachsenden', () => {
      service.setItemCompleted(10, 11, true);
      const first = http.expectOne(updateUrl);
      service.setItemCompleted(10, 11, false);
      service.setItemCompleted(10, 11, true);

      first.flush('Not found', notFound);

      expect(itemOf(11).completed).toBeFalse();
      expect(alerts.showToast).toHaveBeenCalledTimes(1);
      http.expectNone(updateUrl);
    });

    it('zweimal schnell, der Folge-Request scheitert dauerhaft: Rücksprung auf den Stand aus der ersten Antwort', () => {
      service.setItemCompleted(10, 11, true);
      const first = http.expectOne(updateUrl);
      service.setItemCompleted(10, 11, false);
      first.flush(antwort({ completed: true }));

      http.expectOne(updateUrl).flush('Not found', notFound);

      expect(itemOf(11).completed).toBeTrue();
      expect(alerts.showToast).toHaveBeenCalledTimes(1);
    });

    it('Folge-Request sendet Name und Liste aus dem aktuellen State (inzwischen umbenannt und verschoben)', () => {
      service.setItemCompleted(10, 11, true);
      const first = http.expectOne(updateUrl);
      service.setItemCompleted(10, 11, false);
      // fremde Änderungen per WebSocket: Umbenennung, dann Verschieben in Liste 20
      service.getShoppingLists().update(lists => updateItem(lists, antwort({ name: 'Hafermilch', completed: false })));
      const moved = itemOf(11);
      service.getShoppingLists().update(lists => [
        { ...lists[0], shoppingItems: lists[0].shoppingItems.filter(item => item.id !== 11) },
        { ...lists[1], shoppingItems: [...lists[1].shoppingItems, moved] },
      ]);

      first.flush(antwort({ completed: true }));

      const second = http.expectOne(updateUrl);
      expect(second.request.body).toEqual({ id: 11, name: 'Hafermilch', completed: false, shoppingListId: 20, groupId: 1 });
      second.flush(antwort({ name: 'Hafermilch', completed: false, shoppingListId: 20 }));
    });

    it('unbekannter Eintrag: weder State-Änderung noch Request', () => {
      service.setItemCompleted(10, 99, true);

      expect(service.getShoppingLists()()).toBe(existing);
      http.expectNone(updateUrl);
    });

    it('Logout während des Requests: die Antwort ändert nichts, kein Toast, kein Nachsenden', () => {
      service.setItemCompleted(10, 11, true);
      const req = http.expectOne(updateUrl);
      service.setItemCompleted(10, 11, false);

      user$.next(null);
      req.flush(antwort({ completed: true }));

      expect(service.getShoppingLists()()).toEqual([]);
      expect(alerts.showToast).not.toHaveBeenCalled();
      http.expectNone(updateUrl);
    });

    it('Logout während des Requests: ein Fehler zeigt keinen Toast', () => {
      service.setItemCompleted(10, 11, true);
      const req = http.expectOne(updateUrl);

      user$.next(null);
      req.flush('Server error', serverError);

      expect(alerts.showToast).not.toHaveBeenCalled();
    });

    it('Gruppenwechsel während des Requests: dauerhafter Fehler für den nicht mehr angezeigten Eintrag still verworfen', () => {
      service.setItemCompleted(10, 11, true);
      const req = http.expectOne(updateUrl);

      groupService.setActiveGroup(aGroup({ id: 2 }));
      TestBed.flushEffects();
      req.flush(forbiddenBody, forbidden);

      expect(alerts.showToast).not.toHaveBeenCalled();
      expect(service.getShoppingLists()()).toEqual([]);
      expect(service.pendingCompletionIds().size).toBe(0);
    });

    it('Antwort während eines Drags wird erst nach dem Release übernommen, der Tap selbst wirkt sofort', () => {
      service.holdUpdates();
      service.setItemCompleted(10, 11, true);
      expect(itemOf(11).completed).toBeTrue();

      http.expectOne(updateUrl).flush(antwort({ name: 'Hafermilch' }));
      expect(itemOf(11).name).withContext('während des Drags zurückgestellt').not.toBe('Hafermilch');

      service.releaseUpdates();
      expect(itemOf(11)).toEqual({ id: 11, name: 'Hafermilch', completed: true });
    });

    // DIV-84 (ÜA-1, ÜA-2, F-001, F-002): ohne Netz bleibt der Haken stehen und wird nachgesendet
    describe('vorübergehende Fehler und Nachsenden', () => {
      const unavailable = { status: 503, statusText: 'Service Unavailable' };
      const loadUrl = `${api}/shopping-lists-with-items/1`;
      const retryMs = 30000;

      beforeEach(() => {
        spyOn(console, 'warn');
        jasmine.clock().install();
      });

      afterEach(() => {
        // laufenden Takt beenden, damit er nicht in andere Specs läuft
        user$.next(null);
        TestBed.flushEffects();
        jasmine.clock().uninstall();
      });

      const failTransient = (itemId = 11, completed = true, listId = 10) => {
        service.setItemCompleted(listId, itemId, completed);
        http.expectOne(updateUrl).flush('Service unavailable', unavailable);
      };

      it('503: der Haken bleibt, kein Toast, Eintrag ausstehend', () => {
        failTransient();

        expect(itemOf(11).completed).toBeTrue();
        expect(alerts.showToast).not.toHaveBeenCalled();
        expect([...service.pendingCompletionIds()]).toEqual([11]);
      });

      it('401 in derselben Sitzung gilt als vorübergehend (D-001)', () => {
        service.setItemCompleted(10, 11, true);
        http.expectOne(updateUrl).flush(null, { status: 401, statusText: 'Unauthorized' });

        expect(itemOf(11).completed).toBeTrue();
        expect(alerts.showToast).not.toHaveBeenCalled();
        expect(service.pendingCompletionIds().has(11)).toBeTrue();
      });

      it('Status 0 (kein Netz): der Haken bleibt', () => {
        service.setItemCompleted(10, 11, true);
        http.expectOne(updateUrl).error(new ProgressEvent('error'), { status: 0, statusText: 'Unknown Error' });

        expect(itemOf(11).completed).toBeTrue();
        expect(service.pendingCompletionIds().has(11)).toBeTrue();
      });

      it('erfolgreicher GET sendet ausstehende Haken einmal nach, Erfolg → nicht mehr ausstehend', () => {
        failTransient();

        service.getShoppingListsWithItems(aGroup({ id: 1 }));
        http.expectOne(loadUrl).flush(existing);

        const retry = http.expectOne(updateUrl);
        expect(retry.request.body).toEqual({ id: 11, name: existing[0].shoppingItems[0].name, completed: true, shoppingListId: 10, groupId: 1 });
        retry.flush(antwort({ completed: true }));

        expect(itemOf(11).completed).toBeTrue();
        expect(service.pendingCompletionIds().size).toBe(0);
        http.expectNone(updateUrl);
      });

      it('erfolgreiches Abhaken eines anderen Eintrags sendet ausstehende Haken nach', () => {
        failTransient();

        service.setItemCompleted(10, 12, false);
        http.expectOne(updateUrl).flush(antwort({ id: 12, name: itemOf(12).name, completed: false }));

        const retry = http.expectOne(updateUrl);
        expect(retry.request.body).toEqual(jasmine.objectContaining({ id: 11, completed: true }));
        retry.flush(antwort({ completed: true }));
        expect(service.pendingCompletionIds().size).toBe(0);
      });

      it('Nachsenden überspringt Einträge, für die schon ein Request läuft', () => {
        failTransient();
        jasmine.clock().tick(retryMs);
        const retry = http.expectOne(updateUrl);

        service.retryPendingCompletions();
        http.expectNone(updateUrl);

        retry.flush(antwort({ completed: true }));
        expect(service.pendingCompletionIds().size).toBe(0);
      });

      it('zweimal schnell mit vorübergehendem Fehler: der letzte Wunsch bleibt sichtbar und wird nachgesendet', () => {
        service.setItemCompleted(10, 11, true);
        const first = http.expectOne(updateUrl);
        service.setItemCompleted(10, 11, false);

        first.flush('Service unavailable', unavailable);
        expect(itemOf(11).completed).toBeFalse();
        expect(alerts.showToast).not.toHaveBeenCalled();

        jasmine.clock().tick(retryMs);
        const retry = http.expectOne(updateUrl);
        expect(retry.request.body.completed).toBeFalse();
        retry.flush(antwort({ completed: false }));

        expect(itemOf(11).completed).toBeFalse();
        expect(service.pendingCompletionIds().size).toBe(0);
      });

      it('erneuter Tap auf einen ausstehenden Eintrag sendet sofort', () => {
        failTransient();

        service.setItemCompleted(10, 11, false);

        const req = http.expectOne(updateUrl);
        expect(req.request.body.completed).toBeFalse();
        req.flush(antwort({ completed: false }));
        expect(itemOf(11).completed).toBeFalse();
        expect(service.pendingCompletionIds().size).toBe(0);
      });

      it('Takt: ohne weiteren Auslöser nach 30 s erneut gesendet, nach Erfolg kein weiterer Request', () => {
        failTransient();

        jasmine.clock().tick(retryMs - 1);
        http.expectNone(updateUrl);
        jasmine.clock().tick(1);
        http.expectOne(updateUrl).flush(antwort({ completed: true }));

        jasmine.clock().tick(retryMs);
        http.expectNone(updateUrl);
        expect(service.pendingCompletionIds().size).toBe(0);
      });

      it('Takt: scheitert der Retry erneut vorübergehend, folgt der nächste Versuch im nächsten Takt', () => {
        failTransient();

        jasmine.clock().tick(retryMs);
        http.expectOne(updateUrl).flush('Service unavailable', unavailable);
        expect(itemOf(11).completed).toBeTrue();

        jasmine.clock().tick(retryMs);
        http.expectOne(updateUrl).flush(antwort({ completed: true }));
        expect(service.pendingCompletionIds().size).toBe(0);
      });

      it('Timeout: Request ohne Antwort gilt nach 10 s als gescheitert, der Wunsch bleibt, der Takt sendet erneut', () => {
        service.setItemCompleted(10, 11, true);
        const hanging = http.expectOne(updateUrl);

        jasmine.clock().tick(10000);

        expect(hanging.cancelled).toBeTrue();
        expect(itemOf(11).completed).toBeTrue();
        expect(alerts.showToast).not.toHaveBeenCalled();
        expect(service.pendingCompletionIds().has(11)).toBeTrue();

        jasmine.clock().tick(retryMs);
        http.expectOne(updateUrl).flush(antwort({ completed: true }));
        expect(service.pendingCompletionIds().size).toBe(0);
      });

      it('Sitzungswechsel: Takt gestoppt, nichts mehr gesendet, eine verspätete Antwort ändert nichts', () => {
        failTransient();
        jasmine.clock().tick(retryMs);
        const late = http.expectOne(updateUrl);

        user$.next(null);
        TestBed.flushEffects();
        late.flush({ ...late.request.body, name: 'Hafermilch' });

        expect(service.getShoppingLists()()).toEqual([]);
        expect(service.pendingCompletionIds().size).toBe(0);
        jasmine.clock().tick(retryMs);
        http.expectNone(updateUrl);
      });

      it('Gruppenwechsel: der Haken bleibt ausstehend, der Retry sendet mit der gespeicherten Gruppe und Liste', () => {
        failTransient();

        groupService.setActiveGroup(aGroup({ id: 2 }));
        TestBed.flushEffects();
        expect(service.pendingCompletionIds().has(11)).toBeTrue();

        jasmine.clock().tick(retryMs);
        const retry = http.expectOne(updateUrl);
        expect(retry.request.body).toEqual({ id: 11, name: existing[0].shoppingItems[0].name, completed: true, shoppingListId: 10, groupId: 1 });
        retry.flush({ ...retry.request.body });

        expect(service.pendingCompletionIds().size).toBe(0);
        expect(service.getShoppingLists()()).withContext('Listen der neuen Gruppe unberührt').toEqual([]);
      });

      it('dauerhafter Fehler beim Retry: Rücksprung und Toast, nicht mehr ausstehend', () => {
        failTransient();

        jasmine.clock().tick(retryMs);
        http.expectOne(updateUrl).flush('Not found', notFound);

        expect(itemOf(11).completed).toBeFalse();
        expect(alerts.showToast).toHaveBeenCalledOnceWith('alerts.shoppinglist.save.error');
        expect(service.pendingCompletionIds().size).toBe(0);
        jasmine.clock().tick(retryMs);
        http.expectNone(updateUrl);
      });
    });

    // DIV-84 (F-004, Review 2 F-001): Serverstand und Wunsch getrennt; verspätete GETs setzen nichts zurück
    describe('Serverstand und Überlagerung', () => {
      const loadUrl = `${api}/shopping-lists-with-items/1`;
      const event = (itemId: number, completed: boolean, name = findItem(existing, itemId)!.name): AddEditShoppingItemDto =>
        ({ id: itemId, name, completed, shoppingListId: 10, groupId: 1 });
      /** GET starten, die Antwort flusht der Test. */
      const startLoad = () => {
        service.getShoppingListsWithItems(aGroup({ id: 1 }), undefined, { silent: true });
        return http.expectOne(loadUrl);
      };
      /** Serverstand: `existing` mit geändertem Status einzelner Einträge. */
      const serverLists = (changes: Record<number, boolean> = {}): ShoppinglistDto[] =>
        existing.map(list => ({
          ...list,
          shoppingItems: list.shoppingItems.map(item => item.id in changes ? { ...item, completed: changes[item.id] } : item),
        }));

      it('GET während eines ausstehenden Hakens: der Haken bleibt', () => {
        service.setItemCompleted(10, 11, true);
        const req = http.expectOne(updateUrl);

        startLoad().flush(serverLists());

        expect(itemOf(11).completed).toBeTrue();
        req.flush(antwort({ completed: true }));
        expect(itemOf(11).completed).toBeTrue();
      });

      it('GET vor dem eigenen PUT-Erfolg gestartet, Antwort danach: der Haken bleibt (Statuslog)', () => {
        service.setItemCompleted(10, 11, true);
        const req = http.expectOne(updateUrl);
        const load = startLoad();

        req.flush(antwort({ completed: true }));
        load.flush(serverLists());

        expect(itemOf(11).completed).toBeTrue();
      });

      it('fremdes update-item mit dem Wunsch, danach dauerhafter Fehler: kein Rücksprung auf den alten Stand', () => {
        service.setItemCompleted(10, 11, true);
        const req = http.expectOne(updateUrl);

        service.onItemUpdated(event(11, true));
        req.flush(forbiddenBody, forbidden);

        expect(itemOf(11).completed).toBeTrue();
      });

      it('GET mit geändertem Status, danach dauerhafter Fehler: Rücksprung auf den GET-Stand', () => {
        service.setItemCompleted(10, 12, false);
        const req = http.expectOne(updateUrl);
        service.setItemCompleted(10, 12, true);

        startLoad().flush(serverLists({ 12: false }));
        expect(itemOf(12).completed).withContext('Wunsch überlagert den Serverstand').toBeTrue();
        req.flush(forbiddenBody, forbidden);

        expect(itemOf(12).completed).withContext('zuletzt bekannter Serverstand, nicht der Stand beim ersten Tap').toBeFalse();
      });

      it('fremdes update-item mit anderem Status während des ausstehenden Hakens: Anzeige = Wunsch, Name übernommen', () => {
        service.setItemCompleted(10, 11, true);
        const req = http.expectOne(updateUrl);

        service.onItemUpdated(event(11, false, 'Hafermilch'));

        expect(itemOf(11)).toEqual({ id: 11, name: 'Hafermilch', completed: true });
        req.flush(antwort({ name: 'Hafermilch', completed: true }));
        expect(itemOf(11)).toEqual({ id: 11, name: 'Hafermilch', completed: true });
      });

      it('fremdes update-item ohne ausstehenden Haken: Status und Name aus dem Event', () => {
        service.onItemUpdated(event(12, false, 'Brot'));

        expect(itemOf(12)).toEqual({ id: 12, name: 'Brot', completed: false });
      });

      describe('verspäteter GET', () => {
        it('(a) ausstehend, GET startet, fremdes update-item mit dem Wunsch, alte GET-Antwort, dauerhafter Fehler: kein Rücksprung', () => {
          service.setItemCompleted(10, 11, true);
          const req = http.expectOne(updateUrl);
          const load = startLoad();

          service.onItemUpdated(event(11, true));
          load.flush(serverLists());
          req.flush(forbiddenBody, forbidden);

          expect(itemOf(11).completed).toBeTrue();
        });

        it('(b) wie (a), aber mit der Antwort des Umbenennens statt update-item', () => {
          service.setItemCompleted(10, 11, true);
          const load = startLoad();
          service.updateItemOfShoppingList(event(11, true, 'Hafermilch'));
          const [checkOff, rename] = http.match(updateUrl);

          rename.flush(event(11, true, 'Hafermilch'));
          load.flush(serverLists());
          checkOff.flush(forbiddenBody, forbidden);

          expect(itemOf(11).completed).toBeTrue();
        });

        it('(c) GET startet, eigener PUT-Erfolg, danach fremdes update-item, alte GET-Antwort: die spätere Meldung gewinnt', () => {
          const load = startLoad();
          service.setItemCompleted(10, 11, true);
          http.expectOne(updateUrl).flush(antwort({ completed: true }));
          service.onItemUpdated(event(11, false));

          load.flush(serverLists({ 11: true }));

          expect(itemOf(11).completed).toBeFalse();
        });

        it('(d) ohne ausstehenden Haken: GET startet, fremdes update-item, alte GET-Antwort → Anzeige = Meldung', () => {
          const load = startLoad();
          service.onItemUpdated(event(11, true));

          load.flush(serverLists());

          expect(itemOf(11).completed).toBeTrue();
        });

        it('(e) nach dem Ende aller GETs ist der Log leer: ein späterer GET übernimmt den Serverstand', () => {
          const load = startLoad();
          service.onItemUpdated(event(11, true));
          load.flush(serverLists());
          expect((service as unknown as { statusLog: unknown[] }).statusLog).toEqual([]);

          startLoad().flush(serverLists({ 11: false }));

          expect(itemOf(11).completed).toBeFalse();
        });

        it('ohne laufenden GET wird nichts protokolliert', () => {
          service.onItemUpdated(event(11, true));

          expect((service as unknown as { statusLog: unknown[] }).statusLog).toEqual([]);
        });

        it('zwei gleichzeitige GETs: der Abschluss des ersten entfernt keine Meldung, die der zweite braucht', () => {
          const first = startLoad();
          service.onItemUpdated(event(12, false));
          service.getShoppingListsWithItems(aGroup({ id: 1 }), undefined, { silent: true });
          const second = http.match(loadUrl).find(req => req !== first)!;
          service.onItemUpdated(event(11, true));

          first.flush(serverLists());
          expect(itemOf(11).completed).toBeTrue();
          expect(itemOf(12).completed).toBeFalse();

          // der zweite GET startete nach der Meldung zu 12, kennt sie also schon; die zu 11 fehlt ihm
          second.flush(serverLists({ 12: false }));
          expect(itemOf(11).completed).toBeTrue();
          expect(itemOf(12).completed).toBeFalse();
        });

        it('alter GET + bestätigter Listenwechsel + Statuswechsel: die GET-Antwort zeigt beides (gemeinsame Sequenz)', () => {
          const load = startLoad();
          const moved: ShoppingitemMovedDto = {
            groupId: 1, shoppingItemId: 11,
            source: { groupId: 1, shoppingListId: 10, revision: 1, shoppingItemIds: [12, 13] },
            target: { groupId: 1, shoppingListId: 20, revision: 1, shoppingItemIds: [21, 11] },
          };
          service.applyItemMove(moved);
          service.onItemUpdated({ ...event(11, true), shoppingListId: 20 });

          load.flush(serverLists());

          const lists = service.getShoppingLists()();
          expect(lists[1].shoppingItems.map(item => item.id)).toEqual([21, 11]);
          expect(itemOf(11).completed).toBeTrue();
        });
      });

      it('Drag: GET-Antwort mit Überlagerung erst nach dem Release, der eigene Tap wirkt sofort', () => {
        service.holdUpdates();
        const load = startLoad();
        service.setItemCompleted(10, 11, true);
        const req = http.expectOne(updateUrl);
        expect(itemOf(11).completed).toBeTrue();

        load.flush(serverLists({ 12: false }));
        expect(itemOf(12).completed).withContext('GET zurückgestellt').toBeTrue();

        service.releaseUpdates();
        expect(itemOf(12).completed).toBeFalse();
        expect(itemOf(11).completed).withContext('Wunsch überlagert').toBeTrue();
        req.flush(antwort({ completed: true }));
      });

      // Codex-Implementierungsreview F-001: der Rücksprung nutzt auch während eines Drags den zuletzt bekannten Serverstand
      describe('dauerhafter Fehler während eines Drags', () => {
        it('nach zurückgestelltem update-item mit dem Wunsch: kein Rücksprung auf den alten Stand', () => {
          service.setItemCompleted(10, 11, true);
          const req = http.expectOne(updateUrl);
          service.holdUpdates();
          service.onItemUpdated(event(11, true)); // puffert selbst

          req.flush(forbiddenBody, forbidden);
          expect(alerts.showToast).withContext('Toast erst mit dem Rücksprung').not.toHaveBeenCalled();
          service.releaseUpdates();

          expect(itemOf(11).completed).toBeTrue();
          expect(alerts.showToast).toHaveBeenCalledOnceWith('alerts.shoppinglist.save.error');
          expect(service.pendingCompletionIds().size).toBe(0);
          startLoad().flush(serverLists({ 11: false }));
          expect(itemOf(11).completed).withContext('Haken verworfen, kein Wunsch mehr überlagert').toBeFalse();
        });

        it('nach zurückgestelltem GET mit dem Wunsch: kein Rücksprung auf den alten Stand', () => {
          service.setItemCompleted(10, 11, true);
          const req = http.expectOne(updateUrl);
          service.holdUpdates();
          startLoad().flush(serverLists({ 11: true }));

          req.flush(forbiddenBody, forbidden);
          service.releaseUpdates();

          expect(itemOf(11).completed).toBeTrue();
          expect(alerts.showToast).toHaveBeenCalledOnceWith('alerts.shoppinglist.save.error');
        });

        it('ohne neue Serverinformation: Rücksprung auf den Stand vor dem Tap erst nach dem Release', () => {
          service.setItemCompleted(10, 11, true);
          const req = http.expectOne(updateUrl);
          service.holdUpdates();

          req.flush(forbiddenBody, forbidden);
          expect(itemOf(11).completed).withContext('während des Drags zurückgestellt').toBeTrue();
          service.releaseUpdates();

          expect(itemOf(11).completed).toBeFalse();
        });

        // Codex-Implementierungsreview 4, F-001: die Bestätigung erreicht auch einen inzwischen neu angelegten Haken
        it('Bestätigung zurückgestellt, neuer Haken vor dem Release scheitert dauerhaft: Rücksprung auf die Bestätigung', () => {
          service.setItemCompleted(10, 11, true);
          const first = http.expectOne(updateUrl);
          service.holdUpdates();
          service.onItemUpdated(event(11, false)); // ältere Meldung, puffert selbst
          first.flush(antwort({ completed: true }));

          service.setItemCompleted(10, 11, false);
          const second = http.expectOne(updateUrl);
          expect(second.request.body.completed).toBeFalse();
          second.flush(forbiddenBody, forbidden);
          service.releaseUpdates();

          expect(itemOf(11).completed).toBeTrue();
          expect(alerts.showToast).toHaveBeenCalledOnceWith('alerts.shoppinglist.save.error');
          expect(service.pendingCompletionIds().size).toBe(0);
        });

        it('erneuter Tap vor dem Release: neuer Versuch, der zurückgestellte Rücksprung entfällt', () => {
          service.setItemCompleted(10, 11, true);
          const req = http.expectOne(updateUrl);
          service.holdUpdates();
          req.flush(forbiddenBody, forbidden);

          service.setItemCompleted(10, 11, true);
          const retry = http.expectOne(updateUrl);
          service.releaseUpdates();

          expect(itemOf(11).completed).toBeTrue();
          expect(alerts.showToast).not.toHaveBeenCalled();
          retry.flush(antwort({ completed: true }));
          expect(itemOf(11).completed).toBeTrue();
        });

        // Codex-Implementierungsreview 2, F-001: die eigene Bestätigung reiht sich hinter zurückgestellte Meldungen ein
        it('(A) zurückgestellte ältere Meldung, dann eigene Bestätigung, dann alter GET: die Bestätigung gilt', () => {
          service.setItemCompleted(10, 11, true);
          const req = http.expectOne(updateUrl);
          service.holdUpdates();
          const load = startLoad();
          service.onItemUpdated(event(11, false)); // puffert selbst

          req.flush(antwort({ completed: true }));
          load.flush(serverLists());
          service.releaseUpdates();

          expect(itemOf(11).completed).toBeTrue();
          expect(service.pendingCompletionIds().size).toBe(0);
        });

        it('(B) zurückgestellte ältere Meldung, Bestätigung des ersten Requests, Folge-Request scheitert dauerhaft: Rücksprung auf die Bestätigung', () => {
          service.setItemCompleted(10, 11, true);
          const first = http.expectOne(updateUrl);
          service.setItemCompleted(10, 11, false);
          service.holdUpdates();
          service.onItemUpdated(event(11, false)); // puffert selbst

          first.flush(antwort({ completed: true }));
          const second = http.expectOne(updateUrl);
          expect(second.request.body.completed).toBeFalse();
          second.flush(forbiddenBody, forbidden);
          service.releaseUpdates();

          expect(itemOf(11).completed).toBeTrue();
          expect(alerts.showToast).toHaveBeenCalledOnceWith('alerts.shoppinglist.save.error');
        });

        // Codex-Implementierungsreview 3, F-001: Sequenz ab Eingang; ein später gestarteter GET ist neuer
        it('eigene Bestätigung zurückgestellt, danach gestarteter GET mit anderem Stand: der GET gilt', () => {
          service.setItemCompleted(10, 11, true);
          const req = http.expectOne(updateUrl);
          service.holdUpdates();
          req.flush(antwort({ completed: true }));

          // inzwischen z. B. auf einem Zweitgerät desselben Kontos zurückgenommen (kein Event für dieses Konto)
          startLoad().flush(serverLists({ 11: false }));
          service.releaseUpdates();

          expect(itemOf(11).completed).toBeFalse();
          expect(service.pendingCompletionIds().size).toBe(0);
        });

        it('update-item zurückgestellt, danach gestarteter GET mit anderem Stand: der GET gilt', () => {
          service.holdUpdates();
          service.onItemUpdated(event(12, false));
          expect(itemOf(12).completed).withContext('während des Drags zurückgestellt').toBeTrue();

          startLoad().flush(serverLists({ 12: true }));
          service.releaseUpdates();

          expect(itemOf(12).completed).toBeTrue();
        });

        it('Umbenennen-Antwort zurückgestellt, danach gestarteter GET mit anderem Stand: der GET gilt', () => {
          service.updateItemOfShoppingList(event(12, false, 'Brot'));
          const rename = http.expectOne(updateUrl);
          service.holdUpdates();
          rename.flush(event(12, false, 'Brot'));

          startLoad().flush(serverLists({ 12: true }));
          service.releaseUpdates();

          expect(itemOf(12).completed).toBeTrue();
        });

        it('update-item zurückgestellt, GET davor gestartet: die Meldung gilt (neuer als der GET-Start)', () => {
          service.holdUpdates();
          const load = startLoad();
          service.onItemUpdated(event(12, false));

          load.flush(serverLists());
          service.releaseUpdates();

          expect(itemOf(12).completed).toBeFalse();
        });

        it('Gruppenwechsel vor dem Release: der abgelehnte Haken wird verworfen, nicht später überlagert', () => {
          service.setItemCompleted(10, 11, true);
          const req = http.expectOne(updateUrl);
          service.holdUpdates();
          req.flush(forbiddenBody, forbidden);

          groupService.setActiveGroup(aGroup({ id: 2 }));
          TestBed.flushEffects();
          service.releaseUpdates();
          groupService.setActiveGroup(aGroup({ id: 1 }));
          TestBed.flushEffects();
          startLoad().flush(serverLists());

          expect(itemOf(11).completed).toBeFalse();
          expect(service.pendingCompletionIds().size).toBe(0);
          http.expectNone(updateUrl);
        });
      });
    });

    // DIV-84 (F-003, ÜA-4): Haken einer nicht aktiven Gruppe gehen bei 404 nicht verloren
    describe('inaktive Gruppe', () => {
      const notFoundBody = { code: 'NOT_FOUND', message: 'not found' };

      beforeEach(() => {
        spyOn(console, 'warn');
        jasmine.clock().install();
        service.setItemCompleted(10, 11, true);
        const req = http.expectOne(updateUrl);
        groupService.setActiveGroup(aGroup({ id: 2 }));
        TestBed.flushEffects();
        req.flush(notFoundBody, notFound);
      });

      afterEach(() => {
        user$.next(null);
        TestBed.flushEffects();
        jasmine.clock().uninstall();
      });

      const backToGroup1 = (lists: ShoppinglistDto[]) => {
        groupService.setActiveGroup(aGroup({ id: 1 }));
        TestBed.flushEffects();
        service.getShoppingListsWithItems(aGroup({ id: 1 }));
        http.expectOne(`${api}/shopping-lists-with-items/1`).flush(lists);
      };

      it('404 für den nicht angezeigten Eintrag: wartet, kein Toast, der Takt sendet ihn nicht', () => {
        expect(service.pendingCompletionIds().has(11)).toBeTrue();
        expect(alerts.showToast).not.toHaveBeenCalled();

        jasmine.clock().tick(30000);
        service.retryPendingCompletions();
        http.expectNone(updateUrl);
      });

      it('GET einer anderen Gruppe: bleibt wartend', () => {
        service.getShoppingListsWithItems(aGroup({ id: 2 }));
        http.expectOne(`${api}/shopping-lists-with-items/2`).flush([aShoppingList({ id: 30, shoppingItems: [] })]);

        expect(service.pendingCompletionIds().has(11)).toBeTrue();
        http.expectNone(updateUrl);
      });

      it('GET seiner Gruppe mit dem Eintrag (verschoben, umbenannt): sendet mit neuer Liste und neuem Namen', () => {
        backToGroup1([
          aShoppingList({ id: 10, shoppingItems: [aShoppingItem({ id: 12 })] }),
          aShoppingList({ id: 20, shoppingItems: [aShoppingItem({ id: 11, name: 'Hafermilch', completed: false })] }),
        ]);

        expect(itemOf(11).completed).withContext('Wunsch überlagert').toBeTrue();
        const retry = http.expectOne(updateUrl);
        expect(retry.request.body).toEqual({ id: 11, name: 'Hafermilch', completed: true, shoppingListId: 20, groupId: 1 });
        retry.flush({ ...retry.request.body });

        expect(itemOf(11)).toEqual({ id: 11, name: 'Hafermilch', completed: true });
        expect(service.pendingCompletionIds().size).toBe(0);
      });

      it('GET seiner Gruppe ohne den Eintrag (inzwischen gelöscht): still verworfen', () => {
        backToGroup1([aShoppingList({ id: 10, shoppingItems: [aShoppingItem({ id: 12 })] })]);

        expect(service.pendingCompletionIds().size).toBe(0);
        expect(alerts.showToast).not.toHaveBeenCalled();
        http.expectNone(updateUrl);
      });
    });

    // DIV-153 (Codex-Review 1 F-001, Review 2 F-003): bei bekannter Inkompatibilität keine Haken senden, nichts verwerfen
    describe('Update-Sperre (DIV-153)', () => {
      const unavailable = { status: 503, statusText: 'Service Unavailable' };
      const loadUrl = `${api}/shopping-lists-with-items/1`;
      const retryMs = 30000;
      let syncBlocked: WritableSignal<boolean>;

      beforeEach(() => {
        spyOn(console, 'warn');
        jasmine.clock().install();
        syncBlocked = (TestBed.inject(AppUpdateService) as unknown as AppUpdateServiceFake).syncBlocked;
      });

      afterEach(() => {
        syncBlocked.set(false);
        user$.next(null);
        TestBed.flushEffects();
        jasmine.clock().uninstall();
      });

      const block = () => {
        syncBlocked.set(true);
        TestBed.flushEffects();
      };

      const failTransient = (itemId = 11) => {
        service.setItemCompleted(10, itemId, true);
        http.expectOne(updateUrl).flush('Service unavailable', unavailable);
      };

      it('Abhaken während der Sperre: kein Request, Haken sichtbar und ausstehend', () => {
        block();

        service.setItemCompleted(10, 11, true);

        http.expectNone(updateUrl);
        expect(itemOf(11).completed).toBeTrue();
        expect([...service.pendingCompletionIds()]).toEqual([11]);
        expect(alerts.showToast).not.toHaveBeenCalled();
      });

      it('retryPendingCompletions und erfolgreicher GET senden während der Sperre nichts', () => {
        failTransient();
        block();

        service.retryPendingCompletions();
        service.getShoppingListsWithItems(aGroup({ id: 1 }));
        http.expectOne(loadUrl).flush(existing);

        http.expectNone(updateUrl);
        expect(service.pendingCompletionIds().has(11)).toBeTrue();
        expect(itemOf(11).completed).toBeTrue();
      });

      it('laufender Takt endet sofort beim Eintritt der Sperre', () => {
        failTransient();
        spyOn(service, 'retryPendingCompletions').and.callThrough();
        block();

        jasmine.clock().tick(retryMs * 3);

        expect(service.retryPendingCompletions).not.toHaveBeenCalled();
        http.expectNone(updateUrl);
      });

      it('ein bei Sperrbeginn laufender Request wird normal verarbeitet, sein Folge-Request bleibt aus', () => {
        service.setItemCompleted(10, 11, true);
        const running = http.expectOne(updateUrl);
        service.setItemCompleted(10, 11, false); // zweiter Tap: Folge-Request nach der Antwort
        block();

        running.flush(antwort({ completed: true }));

        http.expectNone(updateUrl);
        expect(itemOf(11).completed).toBeFalse();
        expect(service.pendingCompletionIds().has(11)).toBeTrue();
      });

      it('nach der Aufhebung sendet retryPendingCompletions genau einmal den aktuellen Wunsch', () => {
        failTransient();
        block();
        service.setItemCompleted(10, 11, false);
        http.expectNone(updateUrl);

        syncBlocked.set(false);
        TestBed.flushEffects();
        service.retryPendingCompletions();

        const resend = http.expectOne(updateUrl);
        expect(resend.request.body).toEqual(jasmine.objectContaining({ id: 11, completed: false }));
        resend.flush(antwort({ completed: false }));
        expect(service.pendingCompletionIds().size).toBe(0);
        http.expectNone(updateUrl);
      });

      it('nach der Aufhebung läuft der Takt bei erneutem Fehler wieder', () => {
        failTransient();
        block();
        syncBlocked.set(false);
        TestBed.flushEffects();

        service.retryPendingCompletions();
        http.expectOne(updateUrl).flush('Service unavailable', unavailable);

        jasmine.clock().tick(retryMs);
        http.expectOne(updateUrl).flush(antwort({ completed: true }));
        expect(service.pendingCompletionIds().size).toBe(0);
      });
    });
  });

  describe('Einträge', () => {
    it('hängt einen neuen Eintrag nach dem Speichern nur an die Zielliste an, Ergebnis true', async () => {
      const dto = itemDto({ shoppingListId: 20 });

      const ergebnis = service.addItemToShoppingList(dto);
      const req = http.expectOne(`${api}/shopping-list/add-item`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual(dto);
      req.flush({ ...dto, id: 22 }, created);

      expect(await ergebnis).toBeTrue();
      expect(service.getShoppingLists()()).toEqual([
        existing[0],
        { ...existing[1], shoppingItems: [...existing[1].shoppingItems, { id: 22, name: 'Milch', completed: false }] },
      ]);
    });

    it('lässt die Listen unverändert und zeigt einen Toast, wenn das Anlegen eines Eintrags fehlschlägt, Ergebnis false', async () => {
      spyOn(console, 'error');
      const ergebnis = service.addItemToShoppingList(itemDto({ shoppingListId: 20 }));
      http.expectOne(`${api}/shopping-list/add-item`).flush(forbiddenBody, forbidden);

      expect(await ergebnis).toBeFalse();
      expect(service.getShoppingLists()()).toEqual(existing);
      expect(alerts.showToast).toHaveBeenCalledOnceWith('alerts.shoppinglist.save.error');
    });

    it('ersetzt den Eintrag nach dem Speichern in der Liste, die ihn enthält', () => {
      const dto = itemDto({ id: 11, name: 'Hafermilch', completed: true, shoppingListId: 10 });

      service.updateItemOfShoppingList(dto);
      const req = http.expectOne(`${api}/shopping-list/update-item`);
      expect(req.request.method).toBe('PUT');
      expect(req.request.body).toEqual(dto);
      req.flush(dto);

      const [item11, ...otherItems] = existing[0].shoppingItems;
      expect(item11.id).toBe(11);
      expect(service.getShoppingLists()()).toEqual([
        { ...existing[0], shoppingItems: [{ id: 11, name: 'Hafermilch', completed: true }, ...otherItems] },
        existing[1],
      ]);
    });

    it('lässt die Listen unverändert und zeigt einen Toast, wenn das Ändern eines Eintrags fehlschlägt', () => {
      service.updateItemOfShoppingList(itemDto({ id: 11, name: 'Hafermilch', shoppingListId: 10 }));
      http.expectOne(`${api}/shopping-list/update-item`).flush(forbiddenBody, forbidden);

      expect(service.getShoppingLists()()).toEqual(existing);
      expect(alerts.showToast).toHaveBeenCalledOnceWith('alerts.shoppinglist.save.error');
    });

    it('entfernt den Eintrag nach dem Löschen aus seiner Liste', () => {
      const dto = itemDto({ id: 11, shoppingListId: 10 });

      service.deleteItemFromShoppingList(dto);
      const req = http.expectOne(`${api}/shopping-list/delete-item`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual(dto);
      req.flush(null);

      expect(service.getShoppingLists()()).toEqual([
        { ...existing[0], shoppingItems: existing[0].shoppingItems.filter(i => i.id !== 11) },
        existing[1],
      ]);
    });

    it('lässt die Listen unverändert und zeigt einen Toast, wenn das Löschen eines Eintrags fehlschlägt', () => {
      service.deleteItemFromShoppingList(itemDto({ id: 11, shoppingListId: 10 }));
      http.expectOne(`${api}/shopping-list/delete-item`).flush(forbiddenBody, forbidden);

      expect(service.getShoppingLists()()).toEqual(existing);
      expect(alerts.showToast).toHaveBeenCalledOnceWith('alerts.shoppinglist.save.error');
    });

    it('entfernt nach dem Löschen der erledigten Einträge nur die gesendeten Einträge der Liste', () => {
      const dtos = [
        itemDto({ id: 12, completed: true, shoppingListId: 10 }),
        itemDto({ id: 13, completed: true, shoppingListId: 10 }),
      ];

      service.deleteAllCompletedShoppingItems(dtos);
      const req = http.expectOne(`${api}/shopping-list/delete-all-items`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual(dtos);
      req.flush(null);

      // Eintrag 21 ist ebenfalls erledigt, gehört aber zu einer anderen Liste und bleibt.
      expect(service.getShoppingLists()()).toEqual([
        { ...existing[0], shoppingItems: [existing[0].shoppingItems[0]] },
        existing[1],
      ]);
    });

    it('lässt die Listen unverändert und zeigt einen Toast, wenn das Löschen der erledigten Einträge fehlschlägt', () => {
      service.deleteAllCompletedShoppingItems([itemDto({ id: 12, completed: true, shoppingListId: 10 })]);
      http.expectOne(`${api}/shopping-list/delete-all-items`).flush(forbiddenBody, forbidden);

      expect(service.getShoppingLists()()).toEqual(existing);
      expect(alerts.showToast).toHaveBeenCalledOnceWith('alerts.shoppinglist.save.error');
    });

    describe('Alle Einträge löschen (clear-items)', () => {
      const clearUrl = `${api}/shopping-list/clear-items`;
      const alleVonSupermarkt = () => [
        itemDto({ id: 11, completed: false, shoppingListId: 10 }),
        itemDto({ id: 12, completed: true, shoppingListId: 10 }),
        itemDto({ id: 13, completed: true, shoppingListId: 10 }),
      ];

      it('POST mit allen gesendeten Einträgen; danach ist die Liste leer, die andere Liste bleibt', () => {
        const dtos = alleVonSupermarkt();

        service.deleteAllShoppingItems(dtos);
        const req = http.expectOne(clearUrl);
        expect(req.request.method).toBe('POST');
        expect(req.request.body).toEqual(dtos);
        req.flush(null);

        expect(service.getShoppingLists()()).toEqual([{ ...existing[0], shoppingItems: [] }, existing[1]]);
      });

      it('ein während des Requests hinzugekommener Eintrag derselben Liste bleibt nach der Antwort erhalten', () => {
        service.deleteAllShoppingItems(alleVonSupermarkt());
        const req = http.expectOne(clearUrl);
        const neu = aShoppingItem({ id: 14, name: 'Kaffee' });
        service.getShoppingLists().update(lists =>
          lists.map(list => list.id === 10 ? { ...list, shoppingItems: [...list.shoppingItems, neu] } : list));

        req.flush(null);

        expect(service.getShoppingLists()()).toEqual([{ ...existing[0], shoppingItems: [neu] }, existing[1]]);
      });

      it('Fehler: Listen unverändert (auch eine zwischenzeitliche Änderung bleibt), Toast', () => {
        service.deleteAllShoppingItems(alleVonSupermarkt());
        const req = http.expectOne(clearUrl);
        const neu = aShoppingItem({ id: 14 });
        service.getShoppingLists().update(lists =>
          lists.map(list => list.id === 10 ? { ...list, shoppingItems: [...list.shoppingItems, neu] } : list));
        const vorDerAntwort = service.getShoppingLists()();

        req.flush(forbiddenBody, forbidden);

        expect(service.getShoppingLists()()).toEqual(vorDerAntwort);
        expect(alerts.showToast).toHaveBeenCalledOnceWith('alerts.shoppinglist.save.error');
      });

      it('Antwort während eines Drags wird zurückgestellt und erst beim Release angewandt', () => {
        service.deleteAllShoppingItems(alleVonSupermarkt());
        const req = http.expectOne(clearUrl);

        service.holdUpdates();
        req.flush(null);
        expect(service.getShoppingLists()()).toEqual(existing);

        service.releaseUpdates();

        expect(service.getShoppingLists()()).toEqual([{ ...existing[0], shoppingItems: [] }, existing[1]]);
      });
    });

    // Einträge können die Liste wechseln (DIV-2): Antworten und Events mit veralteter shoppingListId
    describe('nach einem Listenwechsel', () => {
      it('Anlegen: steht der Eintrag bei der POST-Antwort schon in einer anderen Liste, entsteht kein Duplikat', () => {
        const verschoben = aShoppingItem({ id: 22, name: 'Milch' });
        const lists = [{ ...existing[0], shoppingItems: [...existing[0].shoppingItems, verschoben] }, existing[1]];
        service.getShoppingLists().set(lists);

        service.addItemToShoppingList(itemDto({ shoppingListId: 20 }));
        http.expectOne(`${api}/shopping-list/add-item`).flush(itemDto({ id: 22, shoppingListId: 20 }), created);

        expect(service.getShoppingLists()()).toBe(lists);
      });

      it('add-item-Event für einen Eintrag, der schon in einer anderen Liste steht: keine Änderung', () => {
        const lists = service.getShoppingLists()();

        service.onItemAdded(itemDto({ id: 11, shoppingListId: 20 }));

        expect(service.getShoppingLists()()).toBe(lists);
      });

      it('Löschen mit veralteter shoppingListId entfernt den Eintrag aus der Liste, in der er steht', () => {
        service.deleteItemFromShoppingList(itemDto({ id: 21, shoppingListId: 10 }));
        http.expectOne(`${api}/shopping-list/delete-item`).flush(null);

        expect(service.getShoppingLists()()).toEqual([existing[0], { ...existing[1], shoppingItems: [] }]);
      });

      it('Erledigte löschen mit veralteter shoppingListId entfernt auch den Eintrag in der anderen Liste', () => {
        service.deleteAllCompletedShoppingItems([
          itemDto({ id: 12, completed: true, shoppingListId: 10 }),
          itemDto({ id: 21, completed: true, shoppingListId: 10 }),
        ]);
        http.expectOne(`${api}/shopping-list/delete-all-items`).flush(null);

        expect(service.getShoppingLists()()).toEqual([
          { ...existing[0], shoppingItems: [existing[0].shoppingItems[0], existing[0].shoppingItems[2]] },
          { ...existing[1], shoppingItems: [] },
        ]);
      });
    });
  });

  // Reihenfolge (DIV-1): Fälle entlang der Übergangstabelle im Plan (Abschnitt 7). Die reinen Übergänge prüft
  // shoppinglist-order.spec.ts, hier geht es um Service-Zustand, Requests und Kontextwechsel.
  describe('Reihenfolge', () => {
    const group = aGroup({ id: 7, name: 'WG' });
    const andereGruppe = aGroup({ id: 8, name: 'Urlaub' });
    const loadUrl = `${api}/shopping-lists-with-items/7`;
    const listReorderUrl = `${api}/shopping-list/reorder`;
    const itemReorderUrl = `${api}/shopping-list/reorder-items`;
    const serverError = { status: 500, statusText: 'Server Error' };
    const toastKey = 'alerts.shoppinglist.reorder.error';

    const listIds = () => service.getShoppingLists()().map(list => list.id);
    const itemIdsOf = (listId: number) =>
      service.getShoppingLists()().find(list => list.id === listId)?.shoppingItems.map(item => item.id);

    /** GET-Antwort: Listen in der angegebenen Reihenfolge, Liste 1 mit den Einträgen `items`. */
    const response = (ids: number[], listRevision: number, items: number[] = [], itemRevision = 0): ShoppinglistDto[] =>
      ids.map(id => ({
        id, name: `Liste ${id}`, listOrderRevision: listRevision,
        itemOrderRevision: id === 1 ? itemRevision : 0,
        shoppingItems: id === 1 ? items.map(itemId => aShoppingItem({ id: itemId })) : [],
      }));

    function load(lists: ShoppinglistDto[]) {
      service.getShoppingListsWithItems(group);
      http.expectOne(loadUrl).flush(lists);
    }

    const addList = (id: number) => {
      service.addShoppingList(listDto({ groupId: 7 }));
      http.expectOne(`${api}/shopping-list/add`).flush(listDto({ id, groupId: 7 }));
    };
    const addItem = (listId: number, id: number) => {
      service.addItemToShoppingList(itemDto({ shoppingListId: listId, groupId: 7 }));
      http.expectOne(`${api}/shopping-list/add-item`).flush(itemDto({ id, shoppingListId: listId, groupId: 7 }), created);
    };
    const listOrder = (revision: number, shoppingListIds: number[]) => ({ groupId: 7, revision, shoppingListIds });
    const itemOrder = (listId: number, revision: number, shoppingItemIds: number[]) =>
      ({ groupId: 7, shoppingListId: listId, revision, shoppingItemIds });

    beforeEach(() => {
      spyOn(console, 'error');
      spyOn(console, 'warn');
      groupService.setActiveGroup(group);
      TestBed.flushEffects();
      // die Ausgangslisten gehören zur aktiven Gruppe (der Wechsel oben leert die Listen, DIV-84)
      service.getShoppingLists().set(existing);
    });

    describe('Grundfälle', () => {
      it('Liste verschieben: sofort sichtbar, PUT mit der neuen Reihenfolge, Erfolg übernimmt die Antwort', () => {
        load(response([1, 2, 3], 5));

        service.moveShoppingList(group, 3, 0);

        expect(listIds()).toEqual([3, 1, 2]);
        const req = http.expectOne(listReorderUrl);
        expect(req.request.method).toBe('PUT');
        expect(req.request.body).toEqual({ groupId: 7, revision: 5, shoppingListIds: [3, 1, 2] });
        req.flush(listOrder(6, [3, 1, 2]));

        expect(listIds()).toEqual([3, 1, 2]);
        expect(alerts.showToast).not.toHaveBeenCalled();
      });

      it('Fehler beim Speichern: Rücksprung auf die bestätigte Reihenfolge, Toast, stiller Refetch; dessen Fehler lässt den Stand', () => {
        load(response([1, 2, 3], 5));

        service.moveShoppingList(group, 3, 0);
        http.expectOne(listReorderUrl).flush('Server error', serverError);

        expect(listIds()).toEqual([1, 2, 3]);
        expect(alerts.showToast).toHaveBeenCalledOnceWith(toastKey);
        http.expectOne(loadUrl).flush('Server error', serverError);
        expect(listIds()).toEqual([1, 2, 3]);
      });

      it('unbekannte ID oder gleicher Index: kein Request, keine Änderung', () => {
        load(response([1, 2, 3], 5));

        service.moveShoppingList(group, 99, 0);
        service.moveShoppingList(group, 2, 1);
        service.moveShoppingItem(group, 1, 99, 0);

        http.expectNone(listReorderUrl);
        http.expectNone(itemReorderUrl);
        expect(listIds()).toEqual([1, 2, 3]);
      });

      it('Eintrag verschieben: sofort sichtbar, PUT nur für seine Liste, Erfolg übernimmt die Antwort', () => {
        load(response([1, 2], 5, [11, 12, 13], 2));

        service.moveShoppingItem(group, 1, 13, 0);

        expect(itemIdsOf(1)).toEqual([13, 11, 12]);
        const req = http.expectOne(itemReorderUrl);
        expect(req.request.method).toBe('PUT');
        expect(req.request.body).toEqual({ groupId: 7, shoppingListId: 1, revision: 2, shoppingItemIds: [13, 11, 12] });
        req.flush(itemOrder(1, 3, [13, 11, 12]));

        expect(itemIdsOf(1)).toEqual([13, 11, 12]);
      });

      it('Eintrag verschieben scheitert: Rücksprung, Toast, stiller Refetch', () => {
        load(response([1, 2], 5, [11, 12, 13], 2));

        service.moveShoppingItem(group, 1, 13, 0);
        http.expectOne(itemReorderUrl).flush('Server error', serverError);

        expect(itemIdsOf(1)).toEqual([11, 12, 13]);
        expect(alerts.showToast).toHaveBeenCalledOnceWith(toastKey);
        http.expectOne(loadUrl).flush(response([1, 2], 5, [11, 12, 13], 2));
        expect(itemIdsOf(1)).toEqual([11, 12, 13]);
      });
    });

    describe('Revisionen', () => {
      it('ein neueres Event vor der alten PUT-Antwort gewinnt', () => {
        load(response([1, 2, 3], 5));

        service.moveShoppingList(group, 3, 0);
        const req = http.expectOne(listReorderUrl);
        service.applyListOrder(listOrder(8, [2, 3, 1]));
        expect(listIds()).toEqual([3, 1, 2]); // eigener Request offen: noch optimistisch
        req.flush(listOrder(6, [3, 1, 2]));

        expect(listIds()).toEqual([2, 3, 1]);
      });

      it('zwei überlappende eigene Moves: Antwort 2 (Revision 7) vor Antwort 1 (Revision 6) ergibt Revision 7', () => {
        load(response([1, 2, 3], 5));

        service.moveShoppingList(group, 3, 0);
        const erste = http.expectOne(listReorderUrl);
        service.moveShoppingList(group, 1, 2);
        const zweite = http.expectOne(listReorderUrl);
        expect(listIds()).toEqual([3, 2, 1]);
        zweite.flush(listOrder(7, [3, 2, 1]));
        erste.flush(listOrder(6, [3, 1, 2]));

        expect(listIds()).toEqual([3, 2, 1]);
      });

      it('Review 2 F-002 (Listen): A offen, Event bestätigt, B scheitert, A-Antwort veraltet: Event-Reihenfolge, Toast, Refetch', () => {
        load(response([1, 2, 3], 5));

        service.moveShoppingList(group, 3, 0);
        const a = http.expectOne(listReorderUrl);
        service.applyListOrder(listOrder(7, [2, 1, 3]));
        service.moveShoppingList(group, 1, 2);
        http.expectOne(listReorderUrl).flush('Server error', serverError);
        a.flush(listOrder(6, [3, 1, 2]));

        expect(listIds()).toEqual([2, 1, 3]);
        expect(alerts.showToast).toHaveBeenCalledOnceWith(toastKey);
        http.expectOne(loadUrl).flush(response([2, 1, 3], 7));
        expect(listIds()).toEqual([2, 1, 3]);
      });

      it('Review 2 F-002 (Einträge): dieselbe Folge für die Einträge einer Liste', () => {
        load(response([1], 5, [11, 12, 13], 2));

        service.moveShoppingItem(group, 1, 13, 0);
        const a = http.expectOne(itemReorderUrl);
        service.applyItemOrder(itemOrder(1, 4, [12, 11, 13]));
        service.moveShoppingItem(group, 1, 11, 2);
        http.expectOne(itemReorderUrl).flush('Server error', serverError);
        a.flush(itemOrder(1, 3, [13, 11, 12]));

        expect(itemIdsOf(1)).toEqual([12, 11, 13]);
        expect(alerts.showToast).toHaveBeenCalledOnceWith(toastKey);
        http.expectOne(loadUrl).flush(response([1], 5, [12, 11, 13], 4));
        expect(itemIdsOf(1)).toEqual([12, 11, 13]);
      });
    });

    describe('Reorder-Event vor Add-Event (Review 2 F-004)', () => {
      it('reorder-lists [2,1,3] vor add-list 2 bei lokal [1,3]: nach dem Add [2,1,3]', () => {
        load(response([1, 3], 5));

        service.applyListOrder(listOrder(6, [2, 1, 3]));
        expect(listIds()).toEqual([1, 3]);
        service.onListAdded(listDto({ id: 2, groupId: 7 }));

        expect(listIds()).toEqual([2, 1, 3]);
      });

      it('reorder-items [12,11,13] vor add-item 12 bei lokal [11,13]: nach dem Add [12,11,13]', () => {
        load(response([1], 5, [11, 13], 2));

        service.applyItemOrder(itemOrder(1, 3, [12, 11, 13]));
        service.onItemAdded(itemDto({ id: 12, shoppingListId: 1, groupId: 7 }));

        expect(itemIdsOf(1)).toEqual([12, 11, 13]);
      });

      it('reorder-items für eine noch unbekannte Liste: nach add-list und add-items gilt die bestätigte Reihenfolge', () => {
        load(response([1], 5));

        service.applyItemOrder(itemOrder(40, 1, [42, 41]));
        service.onListAdded(listDto({ id: 40, groupId: 7 }));
        service.onItemAdded(itemDto({ id: 41, shoppingListId: 40, groupId: 7 }));
        service.onItemAdded(itemDto({ id: 42, shoppingListId: 40, groupId: 7 }));

        expect(listIds()).toEqual([1, 40]);
        expect(itemIdsOf(40)).toEqual([42, 41]);
      });
    });

    describe('Fehlgeschlagene CRUD-Requests verwerfen nichts (E7, Review 2 F-003)', () => {
      it('Umbenennen scheitert nach einem bestätigten Reorder-Event: Event-Reihenfolge bleibt', () => {
        load(response([1, 2, 3], 5));

        service.updateShoppingList(listDto({ id: 1, name: 'Neu', groupId: 7 }));
        service.applyListOrder(listOrder(6, [3, 2, 1]));
        http.expectOne(`${api}/shopping-list/update`).flush(forbiddenBody, forbidden);

        expect(listIds()).toEqual([3, 2, 1]);
      });

      it('Eintrag ändern und Eintrag löschen scheitern nach einem Reorder-Event: Event-Reihenfolge bleibt', () => {
        load(response([1], 5, [11, 12, 13], 2));

        service.updateItemOfShoppingList(itemDto({ id: 11, name: 'Neu', shoppingListId: 1, groupId: 7 }));
        service.deleteItemFromShoppingList(itemDto({ id: 12, shoppingListId: 1, groupId: 7 }));
        service.applyItemOrder(itemOrder(1, 3, [13, 12, 11]));
        http.expectOne(`${api}/shopping-list/update-item`).flush(forbiddenBody, forbidden);
        http.expectOne(`${api}/shopping-list/delete-item`).flush(forbiddenBody, forbidden);

        expect(itemIdsOf(1)).toEqual([13, 12, 11]);
      });
    });

    describe('Rücksprung nach Neuanlagen (Review 3 F-001)', () => {
      it('Listen B und C per REST angelegt, Move scheitert: [A,B,C], auch wenn der Refetch scheitert', () => {
        load(response([1], 5));
        addList(2);
        addList(3);

        service.moveShoppingList(group, 3, 1);
        expect(listIds()).toEqual([1, 3, 2]);
        http.expectOne(listReorderUrl).flush('Server error', serverError);
        http.expectOne(loadUrl).flush('Server error', serverError);

        expect(listIds()).toEqual([1, 2, 3]);
      });

      it('Listen B und C per add-list-Event, Move scheitert: [A,B,C]', () => {
        load(response([1], 5));
        service.onListAdded(listDto({ id: 2, groupId: 7 }));
        service.onListAdded(listDto({ id: 3, groupId: 7 }));

        service.moveShoppingList(group, 3, 1);
        http.expectOne(listReorderUrl).flush('Server error', serverError);
        http.expectOne(loadUrl).flush('Server error', serverError);

        expect(listIds()).toEqual([1, 2, 3]);
      });

      it('Einträge per REST und Event angelegt, Move scheitert: Anlagereihenfolge', () => {
        load(response([1], 5, [11], 2));
        addItem(1, 12);
        service.onItemAdded(itemDto({ id: 13, shoppingListId: 1, groupId: 7 }));

        service.moveShoppingItem(group, 1, 13, 0);
        http.expectOne(itemReorderUrl).flush('Server error', serverError);
        http.expectOne(loadUrl).flush('Server error', serverError);

        expect(itemIdsOf(1)).toEqual([11, 12, 13]);
      });

      it('neu angelegte Liste: Einträge anlegen, Move scheitert, Rücksprung auf die Anlagereihenfolge', () => {
        load(response([1], 5));
        addList(2);
        addItem(2, 21);
        addItem(2, 22);

        service.moveShoppingItem(group, 2, 22, 0);
        expect(itemIdsOf(2)).toEqual([22, 21]);
        http.expectOne(itemReorderUrl).flush('Server error', serverError);
        http.expectOne(loadUrl).flush('Server error', serverError);

        expect(itemIdsOf(2)).toEqual([21, 22]);
      });

      it('Gruppe ohne Listen: das erste echte reorder-lists-Event (Revision 1) wird übernommen', () => {
        load([]);
        addList(1);
        addList(2);

        service.applyListOrder(listOrder(1, [2, 1]));

        expect(listIds()).toEqual([2, 1]);
      });
    });

    describe('Kontext-Generation (Review 3 F-002, Review 4 F-001)', () => {
      const switchTo = (target: typeof group) => {
        groupService.setActiveGroup(target);
        TestBed.flushEffects();
      };

      it('Gruppenwechsel während des PUT: Erfolg ändert die Listen der neuen Gruppe nicht', () => {
        load(response([1, 2, 3], 5));
        service.moveShoppingList(group, 3, 0);
        const req = http.expectOne(listReorderUrl);

        switchTo(andereGruppe);
        const listenDerNeuenGruppe = [aShoppingList({ id: 50 }), aShoppingList({ id: 51 })];
        service.getShoppingLists().set(listenDerNeuenGruppe);
        req.flush(listOrder(6, [3, 1, 2]));

        expect(service.getShoppingLists()()).toBe(listenDerNeuenGruppe);
      });

      it('Gruppenwechsel während des PUT: Fehler ohne Toast und ohne Refetch', () => {
        load(response([1, 2, 3], 5));
        service.moveShoppingList(group, 3, 0);
        const req = http.expectOne(listReorderUrl);

        switchTo(andereGruppe);
        req.flush('Server error', serverError);

        expect(alerts.showToast).not.toHaveBeenCalled();
        http.expectNone(() => true);
      });

      it('Logout und Login mit derselben Gruppe während des PUT: Fehler ohne Toast und ohne Refetch', () => {
        load(response([1, 2, 3], 5));
        service.moveShoppingList(group, 3, 0);
        const req = http.expectOne(listReorderUrl);

        user$.next(null);
        user$.next(aLoggedInUser());
        switchTo(group);
        req.flush('Server error', serverError);

        expect(alerts.showToast).not.toHaveBeenCalled();
        http.expectNone(() => true);
      });

      it('A → B → A während des PUT, ohne Laden dazwischen: die Antwort wird verworfen', () => {
        load(response([1, 2, 3], 5));
        service.moveShoppingList(group, 3, 0);
        const req = http.expectOne(listReorderUrl);

        switchTo(andereGruppe);
        switchTo(group);
        req.flush('Server error', serverError);

        expect(alerts.showToast).not.toHaveBeenCalled();
        http.expectNone(() => true);
      });

      it('Logout ohne anschließendes Laden während des PUT: weder Toast noch Refetch', () => {
        load(response([1, 2, 3], 5));
        service.moveShoppingList(group, 3, 0);
        const req = http.expectOne(listReorderUrl);

        user$.next(null);
        req.flush('Server error', serverError);

        expect(alerts.showToast).not.toHaveBeenCalled();
        http.expectNone(() => true);
      });

      it('Logout ohne anschließendes Laden während des GET: weder Inhalte noch Reihenfolge übernommen', () => {
        service.getShoppingListsWithItems(group);
        const req = http.expectOne(loadUrl);

        user$.next(null);
        req.flush(response([1, 2, 3], 5));

        expect(service.getShoppingLists()()).toBe(existing);
      });

      it('Pull-to-refresh derselben Gruppe während des PUT: offene Requests bleiben, die spätere Antwort greift', () => {
        load(response([1, 2, 3], 5));
        service.moveShoppingList(group, 3, 0);
        const req = http.expectOne(listReorderUrl);

        load(response([1, 2, 3], 5));
        req.flush('Server error', serverError);

        expect(alerts.showToast).toHaveBeenCalledOnceWith(toastKey);
        expect(listIds()).toEqual([1, 2, 3]);
        http.expectOne(loadUrl).flush(response([1, 2, 3], 5));
      });

      it('Pull-to-refresh während des PUT, danach Erfolg: die gespeicherte Reihenfolge wird angezeigt', () => {
        load(response([1, 2, 3], 5));
        service.moveShoppingList(group, 3, 0);
        const req = http.expectOne(listReorderUrl);

        load(response([1, 2, 3], 5));
        req.flush(listOrder(6, [3, 1, 2]));

        expect(listIds()).toEqual([3, 1, 2]);
      });

      it('verspäteter GET-Erfolg nach Gruppenwechsel: weder Inhalte noch Revisionen übernommen', () => {
        service.getShoppingListsWithItems(group);
        const req = http.expectOne(loadUrl);

        groupService.setActiveGroup(andereGruppe);
        req.flush(response([1, 2, 3], 9));

        expect(service.getShoppingLists()()).toBe(existing);
      });

      it('verspäteter GET-Fehler (nicht still) nach Gruppenwechsel: die Listen der neuen Gruppe bleiben', () => {
        service.getShoppingListsWithItems(group);
        const req = http.expectOne(loadUrl);

        groupService.setActiveGroup(andereGruppe);
        req.flush('Server error', serverError);

        expect(service.getShoppingLists()()).toBe(existing);
      });

      it('Kontextwechsel setzt den Order-Zustand zurück (danach greift auch eine niedrige Revision)', () => {
        load(response([1, 2, 3], 5));

        switchTo(andereGruppe);
        switchTo(group);
        // der Wechsel leert die Listen (DIV-84); dieselben Listen wieder anzeigen, ohne Revision zu übernehmen
        service.getShoppingLists().set(response([1, 2, 3], 5));
        service.applyListOrder(listOrder(1, [3, 2, 1]));

        expect(listIds()).toEqual([3, 2, 1]);
      });

      it('Umbenennung der aktiven Gruppe setzt den Order-Zustand nicht zurück', () => {
        load(response([1, 2, 3], 5));

        switchTo(aGroup({ id: 7, name: 'Neue WG' }));
        service.applyListOrder(listOrder(1, [3, 2, 1]));

        expect(listIds()).toEqual([1, 2, 3]);
      });
    });

    describe('Zurückstellen während eines Drags (holdUpdates/releaseUpdates, Codex-Review F-002)', () => {
      it('GET- und REST-Antworten werden während des Holds zurückgestellt und beim Release in Eingangsreihenfolge angewandt', () => {
        load(response([1, 2, 3], 5));
        service.getShoppingListsWithItems(group, undefined, { silent: true });
        const get = http.expectOne(loadUrl);
        service.updateShoppingList(listDto({ id: 2, name: 'Umbenannt', groupId: 7 }));
        const update = http.expectOne(`${api}/shopping-list/update`);

        service.holdUpdates();
        get.flush(response([3, 2], 5));
        update.flush(listDto({ id: 2, name: 'Umbenannt', groupId: 7 }));
        expect(listIds()).toEqual([1, 2, 3]);

        service.releaseUpdates();

        expect(listIds()).toEqual([3, 2]);
        expect(service.getShoppingLists()()[1].name).toBe('Umbenannt');
      });

      it('ohne Hold wirken Änderungen sofort; ein Kontextwechsel während des Holds verwirft die zurückgestellten', () => {
        const applied: string[] = [];
        service.applyOrDefer(() => applied.push('sofort'));

        service.holdUpdates();
        service.applyOrDefer(() => applied.push('alte Gruppe'));
        groupService.setActiveGroup(andereGruppe);
        service.releaseUpdates();
        service.applyOrDefer(() => applied.push('danach'));

        expect(applied).toEqual(['sofort', 'danach']);
      });
    });

    describe('GET während eines offenen eigenen Reorders (Codex-Review F-001)', () => {
      const withItems = (lists: ShoppinglistDto[], listId: number, itemIds: number[]) =>
        lists.map(list => list.id === listId ? { ...list, shoppingItems: itemIds.map(id => aShoppingItem({ id })) } : list);

      it('Listen: die optimistische Reihenfolge bleibt vor Abschluss des PUT, eine neue Liste aus dem GET kommt ans Ende', () => {
        load(response([1, 2, 3], 5));
        service.moveShoppingList(group, 3, 0);
        const req = http.expectOne(listReorderUrl);

        load(response([1, 2, 3, 4], 5));

        expect(listIds()).toEqual([3, 1, 2, 4]);
        req.flush(listOrder(6, [3, 1, 2]));
        expect(listIds()).toEqual([3, 1, 2, 4]);
      });

      it('Listen: eine im GET gelöschte Liste verschwindet; scheitert danach der PUT, gilt der bestätigte Stand', () => {
        load(response([1, 2, 3], 5));
        service.moveShoppingList(group, 3, 0);
        const req = http.expectOne(listReorderUrl);

        load(response([1, 3], 5));
        expect(listIds()).toEqual([3, 1]);

        req.flush('Server error', serverError);
        expect(listIds()).toEqual([1, 3]);
        expect(alerts.showToast).toHaveBeenCalledOnceWith(toastKey);
        http.expectOne(loadUrl).flush(response([1, 3], 5));
      });

      it('Einträge: die optimistische Reihenfolge bleibt vor Abschluss des PUT, ein neuer Eintrag kommt ans Ende', () => {
        load(response([1, 2], 5, [11, 12, 13], 2));
        service.moveShoppingItem(group, 1, 13, 0);
        const req = http.expectOne(itemReorderUrl);

        load(withItems(response([1, 2], 5, [], 2), 1, [11, 12, 13, 14]));

        expect(itemIdsOf(1)).toEqual([13, 11, 12, 14]);
        req.flush(itemOrder(1, 3, [13, 11, 12]));
        expect(itemIdsOf(1)).toEqual([13, 11, 12, 14]);
      });

      it('nur der Bereich mit offenem Request bleibt optimistisch: die Listenreihenfolge folgt dem GET', () => {
        load(response([1, 2, 3], 5, [11, 12, 13], 2));
        service.moveShoppingItem(group, 1, 13, 0);
        const req = http.expectOne(itemReorderUrl);

        load(withItems(response([2, 1, 3], 6, [], 2), 1, [11, 12, 13]));

        expect(listIds()).toEqual([2, 1, 3]);
        expect(itemIdsOf(1)).toEqual([13, 11, 12]);
        req.flush(itemOrder(1, 3, [13, 11, 12]));
      });
    });

    describe('Laden', () => {
      it('GET mit älterer Revision als ein bestätigtes Event: Reihenfolge des Events bleibt, Inhalte werden übernommen', () => {
        load(response([1, 2, 3], 5));
        service.applyListOrder(listOrder(7, [3, 1, 2]));

        const neu = response([1, 2, 3], 6);
        neu[0].name = 'Umbenannt';
        load(neu);

        expect(listIds()).toEqual([3, 1, 2]);
        expect(service.getShoppingLists()()[1].name).toBe('Umbenannt');
      });

      it('GET übernimmt die gespeicherte Reihenfolge samt Revision (gleiche Revision gilt)', () => {
        load(response([1, 2, 3], 5));
        load(response([2, 3, 1], 5));

        service.applyListOrder(listOrder(5, [1, 2, 3]));

        expect(listIds()).toEqual([2, 3, 1]);
      });
    });

    // Verschieben zwischen Listen (DIV-2): Fälle entlang der Übergangstabelle M1–M11 im Plan (Abschnitt 7).
    // Zustand jeweils vor und nach dem flush.
    describe('Eintrag zwischen Listen verschieben (DIV-2)', () => {
      const moveUrl = `${api}/shopping-list/move-item`;
      const moveToast = 'alerts.shoppinglist.move.error';

      /** Listen in Reihenfolge der Schlüssel (IDs aufsteigend) mit Einträgen und optionalen Item-Revisionen. */
      const lists = (items: Record<number, number[]>, revisions: Record<number, number> = {}): ShoppinglistDto[] =>
        Object.entries(items).map(([id, itemIds]) => ({
          id: +id, name: `Liste ${id}`, listOrderRevision: 5, itemOrderRevision: revisions[+id] ?? 0,
          shoppingItems: itemIds.map(itemId => aShoppingItem({ id: itemId, name: `Artikel ${itemId}` })),
        }));
      /** Sichtbarer Zustand: Liste → IDs ihrer Einträge. */
      const state = () => service.getShoppingLists()().reduce<Record<number, number[]>>((result, list) =>
        ({ ...result, [list.id]: list.shoppingItems.map(item => item.id) }), {});
      const moved = (itemId: number, source: [number, number, number[]], target: [number, number, number[]]): ShoppingitemMovedDto => ({
        groupId: 7, shoppingItemId: itemId,
        source: itemOrder(source[0], source[1], source[2]), target: itemOrder(target[0], target[1], target[2]),
      });
      /** Stilles GET starten (Resync), die Antwort flusht der Test. */
      const startLoad = () => {
        service.getShoppingListsWithItems(group, undefined, { silent: true });
        return http.expectOne(loadUrl);
      };
      const switchTo = (target: typeof group) => {
        groupService.setActiveGroup(target);
        TestBed.flushEffects();
      };

      describe('eigener Move', () => {
        it('PUT mit Quelle, Ziel und Zielreihenfolge; sofort sichtbar; Erfolg übernimmt beide Revisionen', () => {
          load(lists({ 1: [11, 12], 2: [21, 22] }));
          const milch = service.getShoppingLists()()[0].shoppingItems[0];

          service.moveShoppingItemToList(group, 11, 1, 2, 1);
          const req = http.expectOne(moveUrl);

          expect(req.request.method).toBe('PUT');
          expect(req.request.body).toEqual({
            groupId: 7, shoppingItemId: 11, sourceShoppingListId: 1, targetShoppingListId: 2, targetShoppingItemIds: [21, 11, 22]
          });
          expect(state()).toEqual({ 1: [12], 2: [21, 11, 22] });
          expect(service.getShoppingLists()()[1].shoppingItems[1]).toBe(milch);
          expect(service.isMovePending(11)).toBeTrue();

          req.flush(moved(11, [1, 1, [12]], [2, 1, [21, 11, 22]]));
          expect(state()).toEqual({ 1: [12], 2: [21, 11, 22] });
          expect(service.isMovePending(11)).toBeFalse();

          // ein älteres reorder-items (Revision 0) ändert nichts mehr
          service.applyItemOrder(itemOrder(2, 0, [22, 21]));
          expect(state()).toEqual({ 1: [12], 2: [21, 11, 22] });
        });

        it('zweiter Move desselben Eintrags während des ersten und ungültige Moves: kein Request, keine Änderung', () => {
          load(lists({ 1: [11, 12], 2: [21], 3: [] }));
          service.moveShoppingItemToList(group, 11, 1, 2, 0);
          const req = http.expectOne(moveUrl);
          const vorher = state();

          service.moveShoppingItemToList(group, 11, 2, 3, 0);
          service.moveShoppingItemToList(group, 12, 1, 1, 0);
          service.moveShoppingItemToList(group, 21, 1, 3, 0);
          service.moveShoppingItemToList(group, 12, 1, 9, 0);

          http.expectNone(moveUrl);
          expect(state()).toEqual(vorher);
          req.flush(moved(11, [1, 1, [12]], [2, 1, [11, 21]]));
        });
      });

      describe('Fehler', () => {
        it('Toast, der Eintrag steht vor dem Refetch wieder an seinem Platz in der Quelle', () => {
          load(lists({ 1: [11, 12, 13], 2: [21] }));
          service.moveShoppingItemToList(group, 12, 1, 2, 0);
          expect(state()).toEqual({ 1: [11, 13], 2: [12, 21] });

          http.expectOne(moveUrl).flush('Server error', serverError);

          expect(state()).toEqual({ 1: [11, 12, 13], 2: [21] });
          expect(alerts.showToast).toHaveBeenCalledOnceWith(moveToast);
          expect(service.isMovePending(12)).toBeFalse();
          http.expectOne(loadUrl).flush(lists({ 1: [11, 12, 13], 2: [21] }));
          expect(state()).toEqual({ 1: [11, 12, 13], 2: [21] });
        });

        it('scheitert auch der Refetch, bleibt der Eintrag in der Quelle', () => {
          load(lists({ 1: [11, 12, 13], 2: [21] }));
          service.moveShoppingItemToList(group, 12, 1, 2, 1);

          http.expectOne(moveUrl).flush('Server error', serverError);
          http.expectOne(loadUrl).flush('Server error', serverError);

          expect(state()).toEqual({ 1: [11, 12, 13], 2: [21] });
        });

        it('fremdes move-item während des Requests (conflict), danach eigener Fehler: kein Rücksprung, Refetch klärt', () => {
          load(lists({ 1: [11, 12], 2: [21], 3: [] }));
          service.moveShoppingItemToList(group, 12, 1, 2, 1);
          const req = http.expectOne(moveUrl);

          service.applyItemMove(moved(12, [1, 1, [11]], [3, 1, [12]]));
          expect(state()).toEqual({ 1: [11], 2: [21, 12], 3: [] });

          req.flush('Not found', { status: 404, statusText: 'Not Found' });
          expect(itemIdsOf(1)).toEqual([11]);
          expect(alerts.showToast).toHaveBeenCalledOnceWith(moveToast);
          http.expectOne(loadUrl).flush(lists({ 1: [11], 2: [21], 3: [12] }, { 1: 1, 3: 1 }));

          expect(state()).toEqual({ 1: [11], 2: [21], 3: [12] });
        });

        it('fremdes move-item während des Requests (conflict), danach eigener Erfolg: stiller Refetch', () => {
          load(lists({ 1: [11, 12], 2: [21], 3: [] }));
          service.moveShoppingItemToList(group, 12, 1, 2, 1);
          const req = http.expectOne(moveUrl);
          service.applyItemMove(moved(12, [2, 2, [21]], [3, 1, [12]]));

          req.flush(moved(12, [1, 1, [11]], [2, 1, [21, 12]]));

          expect(alerts.showToast).not.toHaveBeenCalled();
          http.expectOne(loadUrl).flush(lists({ 1: [11], 2: [21], 3: [12] }, { 1: 1, 2: 2, 3: 1 }));
          expect(state()).toEqual({ 1: [11], 2: [21], 3: [12] });
        });

        it('Kontextwechsel während des Moves: Antwort verworfen, kein Toast, kein Refetch', () => {
          load(lists({ 1: [11], 2: [] }));
          service.moveShoppingItemToList(group, 11, 1, 2, 0);
          const req = http.expectOne(moveUrl);

          switchTo(andereGruppe);
          req.flush('Server error', serverError);

          expect(alerts.showToast).not.toHaveBeenCalled();
          expect(service.isMovePending(11)).toBeFalse();
        });
      });

      describe('Events', () => {
        it('reorder-items des Ziels (Revision 2, enthält X) vor move-item (Revision 1): X steht laut Revision 2 im Ziel', () => {
          load(lists({ 1: [11, 12], 2: [21, 22] }));

          service.applyItemOrder(itemOrder(2, 2, [21, 11, 22]));
          service.applyItemMove(moved(11, [1, 1, [12]], [2, 1, [11, 21, 22]]));

          expect(state()).toEqual({ 1: [12], 2: [21, 11, 22] });
        });

        it('vertauschte Events B→C vor A→B: Refetch, das ältere Event ist überholt, danach steht X in C', () => {
          load(lists({ 1: [11], 2: [], 3: [] }));

          service.applyItemMove(moved(11, [2, 2, []], [3, 1, [11]]));
          const refetch = http.expectOne(loadUrl);
          service.applyItemMove(moved(11, [1, 1, []], [2, 1, [11]]));
          expect(state()).toEqual({ 1: [11], 2: [], 3: [] });

          refetch.flush(lists({ 1: [], 2: [], 3: [11] }, { 1: 1, 2: 2, 3: 1 }));
          expect(state()).toEqual({ 1: [], 2: [], 3: [11] });
        });

        it('überholtes Event nach einem GET mit späterem Rück-Move (M5b): kein Move', () => {
          load(lists({ 1: [11], 2: [] }, { 1: 2, 2: 2 }));

          service.applyItemMove(moved(11, [1, 1, []], [2, 1, [11]]));

          expect(state()).toEqual({ 1: [11], 2: [] });
        });

        it('delete-item vor einem verspäteten move-item: X erscheint nicht wieder, Refetch', () => {
          load(lists({ 1: [11, 12], 2: [] }));
          service.getShoppingLists().update(current => deleteItem(current, itemDto({ id: 11, shoppingListId: 1, groupId: 7 })));

          service.applyItemMove(moved(11, [1, 1, [12]], [2, 1, [11]]));

          expect(state()).toEqual({ 1: [12], 2: [] });
          http.expectOne(loadUrl).flush(lists({ 1: [12], 2: [] }, { 1: 1, 2: 1 }));
          expect(state()).toEqual({ 1: [12], 2: [] });
        });

        it('update-item vor move-item: Name und Erledigt-Status bleiben erhalten', () => {
          load(lists({ 1: [11], 2: [] }));
          service.getShoppingLists().update(current =>
            updateItem(current, itemDto({ id: 11, name: 'Hafermilch', completed: true, shoppingListId: 1, groupId: 7 })));

          service.applyItemMove(moved(11, [1, 1, []], [2, 1, [11]]));

          expect(service.getShoppingLists()()[1].shoppingItems).toEqual([{ id: 11, name: 'Hafermilch', completed: true }]);
        });

        it('move-item vor add-list: Refetch; nach dessen Antwort steht X in der neuen Liste', () => {
          load(lists({ 1: [11] }));

          service.applyItemMove(moved(11, [1, 1, []], [5, 1, [11]]));
          expect(state()).toEqual({ 1: [11] });

          http.expectOne(loadUrl).flush(lists({ 1: [], 5: [11] }, { 1: 1, 5: 1 }));
          expect(state()).toEqual({ 1: [], 5: [11] });
        });

        it('move-item vor add-list und add-item (Eintrag lokal unbekannt): Refetch, X wird nicht aus dem Event erzeugt', () => {
          load(lists({ 1: [] }));

          service.applyItemMove(moved(11, [1, 1, []], [5, 1, [11]]));
          expect(state()).toEqual({ 1: [] });

          http.expectOne(loadUrl).flush(lists({ 1: [], 5: [11] }, { 1: 1, 5: 1 }));
          expect(state()).toEqual({ 1: [], 5: [11] });
        });

        it('move-item während holdUpdates wirkt erst nach releaseUpdates', () => {
          load(lists({ 1: [11], 2: [] }));

          service.holdUpdates();
          service.applyOrDefer(() => service.applyItemMove(moved(11, [1, 1, []], [2, 1, [11]])));
          expect(state()).toEqual({ 1: [11], 2: [] });

          service.releaseUpdates();
          expect(state()).toEqual({ 1: [], 2: [11] });
        });
      });

      describe('GET (F-002)', () => {
        it('GET gestartet, eigener Move bestätigt, alte GET-Antwort: X bleibt im Ziel', () => {
          load(lists({ 1: [11, 12], 2: [21] }));
          const get = startLoad();
          service.moveShoppingItemToList(group, 11, 1, 2, 0);
          http.expectOne(moveUrl).flush(moved(11, [1, 1, [12]], [2, 1, [11, 21]]));

          get.flush(lists({ 1: [11, 12], 2: [21] }));

          expect(state()).toEqual({ 1: [12], 2: [11, 21] });
          // die bestätigten Reihenfolgen stammen aus der neueren Revision: Revision 0 aus dem GET ändert nichts
          service.applyItemOrder(itemOrder(2, 1, [21, 11]));
          expect(state()).toEqual({ 1: [12], 2: [11, 21] });
        });

        it('GET gestartet, move-item-Event, alte GET-Antwort: X bleibt im Ziel', () => {
          load(lists({ 1: [11, 12], 2: [21] }));
          const get = startLoad();
          service.applyItemMove(moved(11, [1, 1, [12]], [2, 1, [21, 11]]));

          get.flush(lists({ 1: [11, 12], 2: [21] }));

          expect(state()).toEqual({ 1: [12], 2: [21, 11] });
        });

        it('GET während eines offenen eigenen Moves: X bleibt an der gewählten Position; scheitert der PUT, springt er zurück', () => {
          load(lists({ 1: [11, 12], 2: [21, 22] }));
          service.moveShoppingItemToList(group, 11, 1, 2, 1);
          const req = http.expectOne(moveUrl);

          load(lists({ 1: [11, 12], 2: [21, 22] }));
          expect(state()).toEqual({ 1: [12], 2: [21, 11, 22] });

          req.flush('Server error', serverError);
          expect(state()).toEqual({ 1: [11, 12], 2: [21, 22] });
          http.expectOne(loadUrl).flush(lists({ 1: [11, 12], 2: [21, 22] }));
        });

        it('nach Ende aller GETs wirkt ein bestätigter Move nicht mehr auf spätere Ladeantworten', () => {
          load(lists({ 1: [11], 2: [] }));
          const get = startLoad();
          service.applyItemMove(moved(11, [1, 1, []], [2, 1, [11]]));
          get.flush(lists({ 1: [], 2: [11] }, { 1: 1, 2: 1 }));

          // später zurückverschoben (z. B. vom eigenen Zweitgerät, ohne Event)
          load(lists({ 1: [11], 2: [] }, { 1: 2, 2: 2 }));

          expect(state()).toEqual({ 1: [11], 2: [] });
        });

        for (const ende of ['Erfolg', 'Fehler']) {
          it(`zwei parallele GETs mit gleichem Start, GET 1 endet mit ${ende}, dann die alte Antwort von GET 2: X bleibt im Ziel`, () => {
            load(lists({ 1: [11], 2: [] }));
            const get1 = startLoad();
            const get2 = startLoad();
            service.applyItemMove(moved(11, [1, 1, []], [2, 1, [11]]));

            if (ende === 'Erfolg') get1.flush(lists({ 1: [], 2: [11] }, { 1: 1, 2: 1 }));
            else get1.flush('Server error', serverError);
            get2.flush(lists({ 1: [11], 2: [] }));
            expect(state()).toEqual({ 1: [], 2: [11] });

            // danach ist der Log leer: ein späteres GET mit X in A wird übernommen
            load(lists({ 1: [11], 2: [] }, { 1: 2, 2: 2 }));
            expect(state()).toEqual({ 1: [11], 2: [] });
          });
        }

        it('M6 mit laufendem GET: A→B (neuer) vor B→A (älter), dann GET mit Zwischenstand X in A: X steht in B', () => {
          load(lists({ 1: [], 2: [11] }, { 1: 1, 2: 1 }));
          const get = startLoad();

          service.applyItemMove(moved(11, [1, 3, []], [2, 3, [11]]));
          service.applyItemMove(moved(11, [2, 2, []], [1, 2, [11]]));
          get.flush(lists({ 1: [11], 2: [] }, { 1: 2, 2: 2 }));

          expect(state()).toEqual({ 1: [], 2: [11] });
        });

        it('Grenze der Nachspielung: GET mit späterem Rück-Move verschiebt vorübergehend falsch, dessen Event korrigiert', () => {
          load(lists({ 1: [11], 2: [] }));
          const get = startLoad();
          service.applyItemMove(moved(11, [1, 1, []], [2, 1, [11]]));

          get.flush(lists({ 1: [11], 2: [] }, { 1: 2, 2: 2 }));
          expect(state()).toEqual({ 1: [], 2: [11] });

          service.applyItemMove(moved(11, [2, 2, []], [1, 2, [11]]));
          expect(state()).toEqual({ 1: [11], 2: [] });
        });

        it('Kontextwechsel leert offene Moves und Log: nach Rückkehr wird eine Ladeantwort unverändert übernommen', () => {
          load(lists({ 1: [11], 2: [] }));
          const get = startLoad();
          service.applyItemMove(moved(11, [1, 1, []], [2, 1, [11]]));
          service.moveShoppingItemToList(group, 11, 2, 1, 0);
          const req = http.expectOne(moveUrl);

          switchTo(andereGruppe);
          switchTo(group);
          expect(service.isMovePending(11)).toBeFalse();
          get.flush(lists({ 1: [11], 2: [] }));
          req.flush(moved(11, [2, 2, []], [1, 2, [11]]));
          load(lists({ 1: [11], 2: [] }));

          expect(state()).toEqual({ 1: [11], 2: [] });
        });
      });
    });
  });

  describe('Vorschläge und mehrere Einträge (DIV-23)', () => {
    const wg = aGroup({ id: 1, name: 'WG' });
    const andereGruppe = aGroup({ id: 2, name: 'Urlaub' });
    const switchTo = (target: typeof wg) => {
      groupService.setActiveGroup(target);
      TestBed.flushEffects();
    };
    const itemsOf = (listId: number) =>
      service.getShoppingLists()().find(list => list.id === listId)!.shoppingItems.map(item => item.id);
    const addItemsUrl = `${api}/shopping-list/add-items`;

    beforeEach(() => {
      switchTo(wg);
      // die Ausgangslisten gehören zur aktiven Gruppe (der Wechsel oben leert die Listen, DIV-84)
      service.getShoppingLists().set(existing);
    });

    describe('Eintrag anlegen: Duplikat (200)', () => {
      it('200 mit dem vorhandenen Eintrag: Hinweis-Toast mit dem Namen, kein zweiter Eintrag', () => {
        const instant = spyOn(TestBed.inject(TranslateService), 'instant').and.callThrough();

        service.addItemToShoppingList(itemDto({ name: 'milch', shoppingListId: 10, groupId: 1 }));
        http.expectOne(`${api}/shopping-list/add-item`)
          .flush(itemDto({ id: 11, name: 'Milch', shoppingListId: 10, groupId: 1 }), { status: 200, statusText: 'OK' });

        expect(itemsOf(10)).toEqual([11, 12, 13]);
        expect(alerts.showToast).toHaveBeenCalledOnceWith('alerts.shoppinglist.item.duplicate');
        expect(instant).toHaveBeenCalledWith('alerts.shoppinglist.item.duplicate', { itemName: 'Milch' });
      });

      it('201: Eintrag angehängt, kein Toast', () => {
        service.addItemToShoppingList(itemDto({ shoppingListId: 10, groupId: 1 }));
        http.expectOne(`${api}/shopping-list/add-item`).flush(itemDto({ id: 14, shoppingListId: 10, groupId: 1 }), created);

        expect(itemsOf(10)).toEqual([11, 12, 13, 14]);
        expect(alerts.showToast).not.toHaveBeenCalled();
      });

      it('200 nach einem Gruppenwechsel: kein Toast, keine Änderung', async () => {
        const ergebnis = service.addItemToShoppingList(itemDto({ shoppingListId: 10, groupId: 1 }));
        const req = http.expectOne(`${api}/shopping-list/add-item`);

        switchTo(andereGruppe);
        // der Wechsel leert die Listen (DIV-84); die Listen der neuen Gruppe dürfen sich nicht ändern
        const listenDerNeuenGruppe = [aShoppingList({ id: 50 })];
        service.getShoppingLists().set(listenDerNeuenGruppe);
        req.flush(itemDto({ id: 11, shoppingListId: 10, groupId: 1 }), { status: 200, statusText: 'OK' });

        expect(alerts.showToast).not.toHaveBeenCalled();
        expect(service.getShoppingLists()()).toBe(listenDerNeuenGruppe);
        expect(await ergebnis).withContext('Antwort kam an, Ergebnis trotzdem true (DIV-84)').toBeTrue();
      });
    });

    it('lädt die Vorschläge einer Liste per GET', () => {
      const vorschlaege = { groupId: 1, shoppingListId: 10, defaultSuggestions: false, names: ['Brot', 'Kaffee'] };
      let geliefert: unknown;

      service.getSuggestions(1, 10).subscribe(result => geliefert = result);
      const req = http.expectOne(`${api}/shopping-list/suggestions/1/10`);
      expect(req.request.method).toBe('GET');
      req.flush(vorschlaege);

      expect(geliefert).toEqual(vorschlaege);
    });

    describe('mehrere Einträge anlegen', () => {
      const dto = { groupId: 1, shoppingListId: 20, names: ['Milch', 'Brot', 'Eier'] };
      const angelegt = (id: number, name: string) => itemDto({ id, name, shoppingListId: 20, groupId: 1 });

      it('POST mit den ausgewählten Namen; nur die gelieferten Einträge werden in Antwortreihenfolge angehängt', async () => {
        const ergebnis = service.addItemsToShoppingList(dto);
        const req = http.expectOne(addItemsUrl);
        expect(req.request.method).toBe('POST');
        expect(req.request.body).toEqual(dto);
        req.flush([angelegt(23, 'Brot'), angelegt(22, 'Eier')], created);

        expect(await ergebnis).toBeTrue();
        expect(itemsOf(20)).toEqual([21, 23, 22]);
        expect(service.getShoppingLists()()[1].shoppingItems.slice(1)).toEqual([
          { id: 23, name: 'Brot', completed: false }, { id: 22, name: 'Eier', completed: false },
        ]);
        expect(service.getShoppingLists()()[0]).toBe(existing[0]);
        expect(alerts.showToast).not.toHaveBeenCalled();
      });

      // DIV-69: alle ausgewählten Namen stehen inzwischen als offene Einträge auf der Liste – das Backend überspringt
      // sie und liefert eine leere Liste; das ist ein Erfolg, das Sheet darf schließen
      it('leere Antwort: Ergebnis true, Listen unverändert, kein Toast', async () => {
        const vorher = service.getShoppingLists()();
        const ergebnis = service.addItemsToShoppingList(dto);

        http.expectOne(addItemsUrl).flush([], created);

        expect(await ergebnis).toBeTrue();
        expect(service.getShoppingLists()()).toBe(vorher);
        expect(alerts.showToast).not.toHaveBeenCalled();
      });

      it('Fehler: Ergebnis false, Listen unverändert, auch mit inzwischen eingetroffenen Änderungen, und Toast', async () => {
        const ergebnis = service.addItemsToShoppingList(dto);
        const req = http.expectOne(addItemsUrl);
        service.onItemAdded(itemDto({ id: 30, name: 'Kaffee', shoppingListId: 20, groupId: 1 }));
        const zwischenstand = service.getShoppingLists()();

        req.flush(forbiddenBody, forbidden);

        expect(await ergebnis).toBeFalse();
        expect(service.getShoppingLists()()).toBe(zwischenstand);
        expect(itemsOf(20)).toEqual([21, 30]);
        expect(alerts.showToast).toHaveBeenCalledOnceWith('alerts.shoppinglist.save.error');
      });

      it('Antwort nach einem Gruppenwechsel wird verworfen, Ergebnis trotzdem true', async () => {
        const ergebnis = service.addItemsToShoppingList(dto);
        const req = http.expectOne(addItemsUrl);

        switchTo(andereGruppe);
        const listenDerNeuenGruppe = [aShoppingList({ id: 50 })];
        service.getShoppingLists().set(listenDerNeuenGruppe);
        req.flush([angelegt(23, 'Brot')], created);

        expect(await ergebnis).toBeTrue();
        expect(service.getShoppingLists()()).toBe(listenDerNeuenGruppe);
      });

      it('Antwort während eines Drags wird zurückgestellt und beim Release angewandt, Ergebnis sofort true', async () => {
        const ergebnis = service.addItemsToShoppingList(dto);
        const req = http.expectOne(addItemsUrl);

        service.holdUpdates();
        req.flush([angelegt(23, 'Brot')], created);
        expect(await ergebnis).toBeTrue();
        expect(itemsOf(20)).toEqual([21]);

        service.releaseUpdates();
        expect(itemsOf(20)).toEqual([21, 23]);
      });
    });

    describe('Kontext des Vorschlagsdialogs', () => {
      it('gilt, solange Gruppe, Sitzung und Liste unverändert sind', () => {
        const inContext = service.captureSuggestionContext(10);

        expect(inContext()).toBeTrue();
      });

      it('ungültig nach einem Gruppenwechsel, auch zurück zur ersten Gruppe', () => {
        const inContext = service.captureSuggestionContext(10);

        switchTo(andereGruppe);
        expect(inContext()).toBeFalse();
        switchTo(wg);
        expect(inContext()).toBeFalse();
      });

      it('ungültig nach Logout und Login mit derselben Gruppe', () => {
        const inContext = service.captureSuggestionContext(10);

        user$.next(null);
        user$.next(aLoggedInUser());
        switchTo(wg);

        expect(inContext()).toBeFalse();
      });

      it('ungültig, wenn die Liste inzwischen gelöscht wurde', () => {
        const inContext = service.captureSuggestionContext(10);

        service.getShoppingLists().set([existing[1]]);

        expect(inContext()).toBeFalse();
      });
    });
  });
});
