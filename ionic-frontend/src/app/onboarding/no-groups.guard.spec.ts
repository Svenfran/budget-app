import { fakeAsync, flushMicrotasks, TestBed, tick } from '@angular/core/testing';
import { Router, UrlTree } from '@angular/router';
import { INIT_NUMBERS } from '../constants/default-values';
import { Group } from '../model/group';
import { GroupService } from '../service/group.service';
import { aGroup } from 'src/testing/test-data';
import { provideServiceTesting } from 'src/testing/test-providers';
import { NoGroupsGuard } from './no-groups.guard';

// DIV-112: Start-Guard – bei 0 Gruppen direkt in die Ersteinrichtung, sonst (auch bei Fehler/Zeitüberschreitung) durch
describe('NoGroupsGuard', () => {
  let guard: NoGroupsGuard;
  let release: (groups: Group[] | null) => void;
  let entryUrl: string;

  beforeEach(() => {
    entryUrl = '/onboarding/start';
    const groupService = {
      sideNavLoaded: () => new Promise<Group[] | null>(resolve => release = resolve),
      noGroupsEntryUrl: () => Promise.resolve(entryUrl),
    };
    TestBed.configureTestingModule({
      providers: [...provideServiceTesting(), { provide: GroupService, useValue: groupService }],
    });
    guard = TestBed.inject(NoGroupsGuard);
  });

  function activate(): { result: () => boolean | UrlTree | undefined } {
    let result: boolean | UrlTree | undefined;
    guard.canActivate().then(r => result = r);
    return { result: () => result };
  }

  it('wartet auf die Gruppenliste und leitet bei 0 Gruppen zur Ersteinrichtung', fakeAsync(() => {
    const { result } = activate();
    flushMicrotasks();
    expect(result()).withContext('vor dem Laden').toBeUndefined();

    release([]);
    flushMicrotasks();

    expect(TestBed.inject(Router).serializeUrl(result() as UrlTree)).toBe('/onboarding/start');
  }));

  it('leitet bei 0 Gruppen und offenem Willkommen zum Willkommen (DIV-113)', fakeAsync(() => {
    entryUrl = '/onboarding/welcome';
    const { result } = activate();
    release([]);
    flushMicrotasks();

    expect(TestBed.inject(Router).serializeUrl(result() as UrlTree)).toBe('/onboarding/welcome');
  }));

  it('lässt mit Gruppen durch', fakeAsync(() => {
    const { result } = activate();
    release([aGroup()]);
    flushMicrotasks();

    expect(result()).toBeTrue();
  }));

  it('lässt bei einem Ladefehler durch (bisheriges Verhalten)', fakeAsync(() => {
    const { result } = activate();
    release(null);
    flushMicrotasks();

    expect(result()).toBeTrue();
  }));

  it('lässt nach der Zeitgrenze durch, wenn die Gruppenliste nicht kommt', fakeAsync(() => {
    const { result } = activate();
    tick(INIT_NUMBERS.START_GROUPS_TIMEOUT_MS - 1);
    expect(result()).toBeUndefined();

    tick(1);
    flushMicrotasks();

    expect(result()).toBeTrue();
  }));
});
