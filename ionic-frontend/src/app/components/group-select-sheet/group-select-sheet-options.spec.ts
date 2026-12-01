import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ModalController } from '@ionic/angular';
import { TranslateLoader, TranslateModule, TranslateService } from '@ngx-translate/core';
import { of, Subject } from 'rxjs';
import { GroupService } from 'src/app/service/group.service';
import { fakeModal } from 'src/testing/fake-modal';
import { GroupSelectSheetComponent } from './group-select-sheet.component';
import {
  groupSelectGuard, groupSelectSheetModalOptions, openGroupSelectSheet, TITLE_WAIT_MS,
} from './group-select-sheet-options';

/** GroupService-Ersatz mit echter sessionGuard-Semantik (Sitzungszähler) und 0-Gruppen-Zustand. */
function groupServiceFake() {
  const session = signal(1);
  const hasNoGroups = signal(false);
  const fake = {
    session,
    hasNoGroups,
    sessionGuard: () => {
      const start = session();
      return () => session() === start;
    },
  };
  return fake;
}

/** Promise, das der Test selbst auflöst. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe('groupSelectSheetModalOptions (DIV-116)', () => {
  it('inhaltshohes Bottom Sheet mit Griff und Breakpoints [0, 1] (E2), eigene ID und Dialog-Beschriftung', () => {
    const isCurrent = () => true;
    const erstes = groupSelectSheetModalOptions(isCurrent, 'Gruppe auswählen');
    const zweites = groupSelectSheetModalOptions(isCurrent, 'Gruppe auswählen');

    expect(erstes.component).toBe(GroupSelectSheetComponent);
    expect(erstes.cssClass).toEqual(['bottom-sheet', 'bottom-sheet-auto', 'group-select-sheet']);
    expect(erstes.breakpoints).toEqual([0, 1]);
    expect(erstes.initialBreakpoint).toBe(1);
    expect(erstes.handle).toBeTrue();
    expect(erstes.canDismiss).toBeUndefined();
    expect(erstes.id).toMatch(/^group-select-sheet-\d+$/);
    expect(zweites.id).not.toBe(erstes.id);
    expect(erstes.componentProps).toEqual({ modalId: erstes.id, isCurrent });
    // aria-label, weil Ionic nur aria-label/role auf das innere Dialog-Element überträgt (Implementierungsreview F-002)
    expect(erstes.htmlAttributes).toEqual({ 'aria-label': 'Gruppe auswählen' });
  });
});

describe('groupSelectGuard (DIV-116)', () => {
  it('gültig bis zum Sitzungswechsel – auch Logout und erneuter Login desselben Nutzers', () => {
    const service = groupServiceFake();
    const guard = groupSelectGuard(service as unknown as GroupService);

    expect(guard()).toBeTrue();
    service.session.update(s => s + 1); // Logout
    service.session.update(s => s + 1); // Login desselben Nutzers
    expect(guard()).toBeFalse();
  });

  it('ungültig im 0-Gruppen-Zustand', () => {
    const service = groupServiceFake();
    const guard = groupSelectGuard(service as unknown as GroupService);

    service.hasNoGroups.set(true);
    expect(guard()).toBeFalse();
  });
});

describe('openGroupSelectSheet (DIV-116)', () => {
  let service: ReturnType<typeof groupServiceFake>;
  let create: jasmine.Spy;
  let modals: ReturnType<typeof fakeModal>[];
  const modalCtrl = () => ({ create } as unknown as ModalController);
  const translate = { get: (key: string) => of(`übersetzt:${key}`), instant: (key: string) => `instant:${key}` };
  const open = () => openGroupSelectSheet(modalCtrl(), service as unknown as GroupService, translate);

  beforeEach(() => {
    service = groupServiceFake();
    modals = [];
    create = jasmine.createSpy('create').and.callFake(async () => {
      const modal = fakeModal();
      modals.push(modal);
      return modal;
    });
    spyOn(console, 'error');
  });

  // Sperre ist modulweit: jedes in einem Test geöffnete Sheet wieder schließen, damit der nächste Test frei ist
  afterEach(async () => {
    for (const modal of modals) await modal.dismiss();
    await flush();
  });

  it('öffnet das Sheet mit dem Kontext-Guard und übersetztem Titel als Dialog-Beschriftung', async () => {
    await open();

    expect(create).toHaveBeenCalledTimes(1);
    expect(modals[0].present).toHaveBeenCalledTimes(1);
    expect(create.calls.mostRecent().args[0].htmlAttributes)
      .toEqual({ 'aria-label': 'übersetzt:groups.select_sheet.title' });
    const isCurrent = create.calls.mostRecent().args[0].componentProps.isCurrent as () => boolean;
    expect(isCurrent()).toBeTrue();
    service.session.update(s => s + 1);
    expect(isCurrent()).toBeFalse();
  });

  // Codex-Implementierungsreview 2, F-001: aria-label ist statisch, daher die Übersetzung vor dem Öffnen abwarten
  describe('Sprache lädt noch beim Öffnen', () => {
    let load: Subject<Record<string, unknown>>;
    let realTranslate: TranslateService;
    const openWithRealTranslate = () =>
      openGroupSelectSheet(modalCtrl(), service as unknown as GroupService, realTranslate);

    beforeEach(() => {
      load = new Subject();
      TestBed.configureTestingModule({
        imports: [TranslateModule.forRoot({ loader: { provide: TranslateLoader, useValue: { getTranslation: () => load } } })],
      });
      realTranslate = TestBed.inject(TranslateService);
      realTranslate.use('de'); // wie LanguageService: Laden startet, wird nicht abgewartet
    });

    it('wartet die Übersetzung ab: Dialog-Beschriftung ist der Titel, nicht der Schlüssel', async () => {
      const opening = openWithRealTranslate();
      await flush();
      expect(create).withContext('erst nach dem Laden').not.toHaveBeenCalled();

      load.next({ groups: { select_sheet: { title: 'Gruppe auswählen' } } });
      await opening;

      expect(create.calls.mostRecent().args[0].htmlAttributes).toEqual({ 'aria-label': 'Gruppe auswählen' });
      expect(modals[0].present).toHaveBeenCalledTimes(1);
    });

    it('Logout während des Wartens: kein Modal, Sperre danach frei', async () => {
      const opening = openWithRealTranslate();
      await flush();
      service.session.update(s => s + 1);
      load.next({ groups: { select_sheet: { title: 'Gruppe auswählen' } } });
      await opening;
      expect(create).not.toHaveBeenCalled();

      await open();
      expect(modals[0].present).withContext('Sperre frei').toHaveBeenCalledTimes(1);
    });

    it('Laden scheitert: öffnet trotzdem, Beschriftung wie instant()', async () => {
      const opening = openWithRealTranslate();
      await flush();
      load.error(new Error('i18n nicht ladbar'));
      await opening;

      expect(create.calls.mostRecent().args[0].htmlAttributes).toEqual({ 'aria-label': 'groups.select_sheet.title' });
      expect(modals[0].present).toHaveBeenCalledTimes(1);
    });

    // Codex-Implementierungsreview 3, F-001: ohne Zeitgrenze bliebe die Öffnungssperre bei ausbleibender Übersetzung
    // dauerhaft gesetzt – auch über Logout/Login hinweg
    describe('Übersetzung bleibt aus', () => {
      beforeEach(() => jasmine.clock().install());
      afterEach(() => jasmine.clock().uninstall());

      it('öffnet nach der Wartezeit trotzdem, Beschriftung wie instant()', async () => {
        const opening = openWithRealTranslate();
        await flush();
        jasmine.clock().tick(TITLE_WAIT_MS - 1);
        await flush();
        expect(create).withContext('vor Ablauf der Wartezeit').not.toHaveBeenCalled();

        jasmine.clock().tick(1);
        await opening;

        expect(create.calls.mostRecent().args[0].htmlAttributes).toEqual({ 'aria-label': 'groups.select_sheet.title' });
        expect(modals[0].present).toHaveBeenCalledTimes(1);
      });

      it('Logout während des Wartens: kein Modal, danach öffnet es wieder; späte Übersetzung ohne Wirkung', async () => {
        const opening = openWithRealTranslate();
        await flush();
        service.session.update(s => s + 1);
        jasmine.clock().tick(TITLE_WAIT_MS);
        await opening;
        expect(create).not.toHaveBeenCalled();

        await open();
        expect(create).withContext('Sperre frei').toHaveBeenCalledTimes(1);

        load.next({ groups: { select_sheet: { title: 'Gruppe auswählen' } } });
        await flush();
        expect(create).withContext('alter Versuch erzeugt kein Modal').toHaveBeenCalledTimes(1);
      });
    });
  });

  describe('Doppel-Öffnen', () => {
    it('zweiter Aufruf bei offenem Sheet erzeugt kein zweites Modal; nach dem Schließen wieder möglich', async () => {
      await open();
      await open();
      expect(create).toHaveBeenCalledTimes(1);

      await modals[0].dismiss();
      await flush();
      await open();
      expect(create).toHaveBeenCalledTimes(2);
    });

    it('zweiter Aufruf, während create() noch läuft, erzeugt kein zweites Modal', async () => {
      const created = deferred<unknown>();
      create.and.returnValue(created.promise);

      const first = open();
      await open();
      const modal = fakeModal();
      modals.push(modal);
      created.resolve(modal);
      await first;

      expect(create).toHaveBeenCalledTimes(1);
      expect(modal.present).toHaveBeenCalledTimes(1);
    });
  });

  describe('Fehler (Codex-Review 1, F-003)', () => {
    it('abgelehntes create(): kein Reject nach außen, nächster Aufruf öffnet', async () => {
      create.and.rejectWith(new Error('create kaputt'));

      await expectAsync(open()).toBeResolved();
      expect(console.error).toHaveBeenCalled();

      create.and.callFake(async () => {
        const modal = fakeModal();
        modals.push(modal);
        return modal;
      });
      await open();
      expect(modals.length).toBe(1);
      expect(modals[0].present).toHaveBeenCalledTimes(1);
    });

    it('abgelehntes present(): Modal entfernt, kein Reject, nächster Aufruf öffnet', async () => {
      const broken = fakeModal();
      broken.present.and.rejectWith(new Error('present kaputt'));
      create.and.resolveTo(broken);

      await expectAsync(open()).toBeResolved();
      expect(broken.remove).toHaveBeenCalledTimes(1);

      create.and.callFake(async () => {
        const modal = fakeModal();
        modals.push(modal);
        return modal;
      });
      await open();
      expect(modals[0].present).toHaveBeenCalledTimes(1);
    });
  });

  describe('Sitzungsschutz (Codex-Review 1, F-001)', () => {
    async function openWithDelayedCreate(change: () => void) {
      const created = deferred<unknown>();
      create.and.returnValue(created.promise);
      const opening = open();
      await flush(); // Übersetzung abgewartet, create() läuft
      expect(create).toHaveBeenCalledTimes(1);
      change();
      const modal = fakeModal();
      created.resolve(modal);
      await opening;
      return modal;
    }

    const nextAttemptOpens = async () => {
      service.hasNoGroups.set(false);
      create.and.callFake(async () => {
        const modal = fakeModal();
        modals.push(modal);
        return modal;
      });
      await open();
      expect(modals[0].present).withContext('Sperre nach Abbruch frei').toHaveBeenCalledTimes(1);
    };

    it('Logout während create(): nicht präsentiert, entfernt, Sperre frei', async () => {
      const modal = await openWithDelayedCreate(() => service.session.update(s => s + 1));

      expect(modal.present).not.toHaveBeenCalled();
      expect(modal.remove).toHaveBeenCalledTimes(1);
      await nextAttemptOpens();
    });

    it('Logout und erneuter Login desselben Nutzers während create(): ebenso abgebrochen', async () => {
      const modal = await openWithDelayedCreate(() => service.session.update(s => s + 2));

      expect(modal.present).not.toHaveBeenCalled();
      expect(modal.remove).toHaveBeenCalledTimes(1);
    });

    it('keine Gruppen mehr während create(): abgebrochen', async () => {
      const modal = await openWithDelayedCreate(() => service.hasNoGroups.set(true));

      expect(modal.present).not.toHaveBeenCalled();
      expect(modal.remove).toHaveBeenCalledTimes(1);
      await nextAttemptOpens();
    });

    it('Logout während present(): wieder geschlossen, Sperre danach frei', async () => {
      const presented = deferred<void>();
      const modal = fakeModal();
      modal.present.and.returnValue(presented.promise);
      create.and.resolveTo(modal);

      const opening = open();
      await flush();
      expect(modal.present).toHaveBeenCalledTimes(1);
      service.session.update(s => s + 1);
      presented.resolve();
      await opening;
      await flush();

      expect(modal.dismiss).toHaveBeenCalledTimes(1);
      await nextAttemptOpens();
    });

    it('bereits im 0-Gruppen-Zustand: öffnet gar nicht', async () => {
      service.hasNoGroups.set(true);

      await open();

      expect(create).not.toHaveBeenCalled();
      await nextAttemptOpens();
    });
  });
});
