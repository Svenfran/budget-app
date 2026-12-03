import { signal, WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { IonicModule, ModalController } from '@ionic/angular';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { GroupOverview } from 'src/app/groupoverview/model/group-overview';
import { Group } from 'src/app/model/group';
import { GroupService } from 'src/app/service/group.service';
import { ionicReady } from 'src/testing/ionic-ready';
import { removeOverlays } from 'src/testing/overlay-cleanup';
import { fakeModal } from 'src/testing/fake-modal';
import { aGroup, aGroupOverview } from 'src/testing/test-data';
import { provideServiceTesting } from 'src/testing/test-providers';
import { GroupSelectSheetComponent } from './group-select-sheet.component';
import { groupSelectGuard, openGroupSelectSheet } from './group-select-sheet-options';

/** GroupService-Ersatz: nur die Signals und Methoden, die das Sheet nutzt; sessionGuard wie im Original. */
function groupServiceFake(groups: Group[], activeId: number) {
  const session = signal(1);
  return {
    groupsSideNav: signal(groups) as WritableSignal<Group[]>,
    groupOverviewList: signal<GroupOverview[]>([]),
    activeGroupId: signal(activeId),
    session,
    hasNoGroups: signal(false),
    setActiveGroup: jasmine.createSpy('setActiveGroup'),
    sessionGuard: () => {
      const start = session();
      return () => session() === start;
    },
  };
}
type GroupServiceFake = ReturnType<typeof groupServiceFake>;

/** Promise, das der Test selbst auflöst. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(res => resolve = res);
  return { promise, resolve };
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe('GroupSelectSheetComponent (DIV-116)', () => {
  let fixture: ComponentFixture<GroupSelectSheetComponent>;
  let service: GroupServiceFake;
  let modalCtrl: jasmine.SpyObj<ModalController>;
  let navigate: jasmine.Spy;

  const MODAL_ID = 'group-select-sheet-42';
  const haushalt = aGroup({ name: 'Haushalt' });
  const eigene = aGroup({ name: 'Eigene Ausgaben' });
  const reise = aGroup({ name: 'Reisekasse' });

  const el = (): HTMLElement => fixture.nativeElement;
  const groupItems = () => Array.from(el().querySelectorAll('ion-item.group-item')) as HTMLElement[];
  const names = () => groupItems().map(item => item.querySelector('.group-name')!.textContent!.trim());
  const click = (selector: string) => (el().querySelector(selector) as HTMLElement).click();

  async function render(groups: Group[] = [haushalt, eigene, reise], activeId = haushalt.id) {
    // GroupService wird erst beim Erzeugen der Komponente aufgelöst (useFactory), daher hier noch austauschbar
    service = groupServiceFake(groups, activeId);
    fixture = TestBed.createComponent(GroupSelectSheetComponent);
    fixture.componentInstance.modalId = MODAL_ID;
    fixture.componentInstance.isCurrent = groupSelectGuard(service as unknown as GroupService);
    fixture.detectChanges();
    // ion-label/ion-icon hydratisieren verzögert; erst danach stehen Texte und Props verlässlich im DOM
    await ionicReady(el());
  }

  /** Nach einer State-Änderung neu rendern und neue ion-*-Elemente abwarten. */
  async function update() {
    fixture.detectChanges();
    await ionicReady(el());
  }

  beforeEach(() => {
    modalCtrl = jasmine.createSpyObj<ModalController>('ModalController', ['dismiss', 'create']);
    modalCtrl.dismiss.and.resolveTo(true);
    TestBed.configureTestingModule({
      imports: [IonicModule.forRoot(), TranslateModule, GroupSelectSheetComponent],
      providers: [
        ...provideServiceTesting(),
        { provide: ModalController, useValue: modalCtrl },
        { provide: GroupService, useFactory: () => service },
      ],
    });
    // Das standalone Sheet importiert IonicModule, das selbst einen ModalController bereitstellt; den Spy deshalb
    // direkt an der Komponente einsetzen.
    TestBed.overrideComponent(GroupSelectSheetComponent, {
      add: { providers: [{ provide: ModalController, useValue: modalCtrl }] },
    });
    navigate = spyOn(TestBed.inject(Router), 'navigateByUrl').and.resolveTo(true);
  });

  it('zeigt alle Gruppen, die aktive mit Häkchen und aria-current (AK2)', async () => {
    await render();

    expect(names()).toEqual(['Haushalt', 'Eigene Ausgaben', 'Reisekasse']);
    expect(groupItems().map(item => item.getAttribute('aria-current'))).toEqual(['true', null, null]);
    expect(groupItems().map(item => !!item.querySelector('.active-mark'))).toEqual([true, false, false]);
  });

  it('Tipp auf eine andere Gruppe setzt sie über den GroupService aktiv und schließt das Sheet (AK3)', async () => {
    await render();

    groupItems()[2].click();
    await flush();

    expect(service.setActiveGroup).toHaveBeenCalledOnceWith(reise);
    expect(modalCtrl.dismiss).toHaveBeenCalledOnceWith(undefined, 'select', MODAL_ID);
  });

  it('Tipp auf die aktive Gruppe schließt nur (kein erneutes Setzen)', async () => {
    await render();

    groupItems()[0].click();
    await flush();

    expect(service.setActiveGroup).not.toHaveBeenCalled();
    expect(modalCtrl.dismiss).toHaveBeenCalledOnceWith(undefined, 'select', MODAL_ID);
  });

  it('nur der erste Tipp zählt', async () => {
    await render();
    const dismissed = deferred<boolean>();
    modalCtrl.dismiss.and.returnValue(dismissed.promise);

    groupItems()[1].click();
    groupItems()[2].click();
    click('ion-item.action-manage');
    dismissed.resolve(true);
    await flush();

    expect(service.setActiveGroup).toHaveBeenCalledOnceWith(eigene);
    expect(modalCtrl.dismiss).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('auch mit nur einer Gruppe: Erstellen, Beitreten und Verwalten sichtbar (AK7)', async () => {
    await render([haushalt]);

    expect(names()).toEqual(['Haushalt']);
    expect(el().querySelector('ion-item.action-create')!.textContent).toContain('groups.select_sheet.create');
    expect(el().querySelector('ion-item.action-join')!.textContent).toContain('groups.select_sheet.join');
    expect(el().querySelector('ion-item.action-manage')!.textContent).toContain('groups.select_sheet.manage');
  });

  it('Änderungen der Gruppenliste bei offenem Sheet (Umbenennen, Entfernen, neue aktive Gruppe) erscheinen sofort', async () => {
    await render();

    service.groupsSideNav.set([{ ...haushalt, name: 'Haushalt neu' }, reise]);
    service.activeGroupId.set(reise.id);
    await update();

    expect(names()).toEqual(['Haushalt neu', 'Reisekasse']);
    expect(groupItems().map(item => item.getAttribute('aria-current'))).toEqual([null, 'true']);
  });

  it('Icon nach Mitgliederzahl wie im Seitenmenü (E1)', async () => {
    await render();

    service.groupOverviewList.set([aGroupOverview({ id: eigene.id, memberCount: 3 })]);
    await update();

    expect(groupItems().map(item => (item.querySelector('ion-icon[slot="start"]') as HTMLIonIconElement).name))
      .toEqual(['person-outline', 'people-outline', 'person-outline']);
  });

  describe('Aktionen (AK5)', () => {
    it('„Neue Gruppe erstellen“: erst schließen, danach das bestehende Formular im Modus create öffnen', async () => {
      await render();
      const dismissed = deferred<boolean>();
      modalCtrl.dismiss.and.returnValue(dismissed.promise);
      const formModal = { present: jasmine.createSpy('present').and.resolveTo(), querySelector: () => null };
      modalCtrl.create.and.resolveTo(formModal as unknown as HTMLIonModalElement);

      click('ion-item.action-create');
      await flush();
      expect(modalCtrl.dismiss).toHaveBeenCalledOnceWith(undefined, 'create', MODAL_ID);
      expect(modalCtrl.create).withContext('Formular erst nach dem Schließen').not.toHaveBeenCalled();

      dismissed.resolve(true);
      await flush();

      const options = modalCtrl.create.calls.mostRecent().args[0]!;
      expect(options.cssClass).toContain('group-form-sheet');
      expect(options.componentProps).toEqual(jasmine.objectContaining({ mode: 'create' }));
      expect(formModal.present).toHaveBeenCalledTimes(1);
    });

    it('Reihenfolge der Aktionen: Erstellen, Beitreten, Verwalten mit ihren Icons (DIV-127)', async () => {
      await render();

      const actions = Array.from(el().querySelectorAll('.group-select-actions ion-item')) as HTMLElement[];
      expect(actions.map(item => item.className.split(' ').find(cls => cls.startsWith('action-'))))
        .toEqual(['action-create', 'action-join', 'action-manage']);
      expect(actions.map(item => item.querySelector('ion-label')!.textContent!.trim()))
        .toEqual(['groups.select_sheet.create', 'groups.select_sheet.join', 'groups.select_sheet.manage']);
      expect(actions.map(item => (item.querySelector('ion-icon') as HTMLIonIconElement).name))
        .toEqual(['add', 'enter-outline', 'settings-outline']);
    });

    it('„Gruppe beitreten“: erst schließen, danach das Beitritts-Sheet mit demselben Kontext öffnen (DIV-127)', async () => {
      await render();
      const dismissed = deferred<boolean>();
      modalCtrl.dismiss.and.returnValue(dismissed.promise);
      const joinModal = fakeModal();
      modalCtrl.create.and.resolveTo(joinModal as unknown as HTMLIonModalElement);

      click('ion-item.action-join');
      await flush();
      expect(modalCtrl.dismiss).toHaveBeenCalledOnceWith(undefined, 'join', MODAL_ID);
      expect(modalCtrl.create).withContext('Beitritts-Sheet erst nach dem Schließen').not.toHaveBeenCalled();

      dismissed.resolve(true);
      await flush();

      const options = modalCtrl.create.calls.mostRecent().args[0]!;
      expect(options.cssClass).toContain('group-join-sheet');
      expect(options.componentProps!['isCurrent']).toBe(fixture.componentInstance.isCurrent);
      expect(joinModal.present).toHaveBeenCalledTimes(1);
      await joinModal.dismiss(); // Öffnungssperre des Beitritts-Sheets freigeben
      await flush();
    });

    it('„Gruppe beitreten“: Logout während des Schließens → kein Beitritts-Sheet (DIV-127)', async () => {
      await render();
      const dismissed = deferred<boolean>();
      modalCtrl.dismiss.and.returnValue(dismissed.promise);

      click('ion-item.action-join');
      await flush();
      service.session.update(v => v + 1);
      dismissed.resolve(true);
      await flush();

      expect(modalCtrl.create).not.toHaveBeenCalled();
    });

    it('„Gruppen verwalten“: erst schließen, danach zur Gruppenübersicht', async () => {
      await render();
      const dismissed = deferred<boolean>();
      modalCtrl.dismiss.and.returnValue(dismissed.promise);

      click('ion-item.action-manage');
      await flush();
      expect(navigate).not.toHaveBeenCalled();

      dismissed.resolve(true);
      await flush();

      expect(modalCtrl.dismiss).toHaveBeenCalledOnceWith(undefined, 'manage', MODAL_ID);
      expect(navigate).toHaveBeenCalledOnceWith('/groupoverview');
    });

    // Codex-Implementierungsreview F-001: Ionic liefert false, z. B. wenn das Sheet gerade per Wischen schließt
    for (const [label, selector] of [
      ['„Neue Gruppe erstellen“', 'ion-item.action-create'],
      ['„Gruppe beitreten“', 'ion-item.action-join'],
      ['„Gruppen verwalten“', 'ion-item.action-manage'],
    ] as const) {
      it(`${label}: schließt das Sheet nicht (dismiss() liefert false), startet keine Folgeaktion`, async () => {
        await render();
        modalCtrl.dismiss.and.resolveTo(false);

        click(selector);
        await flush();

        expect(modalCtrl.dismiss).toHaveBeenCalledTimes(1);
        expect(modalCtrl.create).withContext('kein Formular/Beitritts-Sheet').not.toHaveBeenCalled();
        expect(navigate).withContext('keine Navigation').not.toHaveBeenCalled();
      });
    }
  });

  // Codex-Review 1/2, F-001: Folgeaktionen nur im Kontext beim Öffnen
  describe('Sitzungsschutz der Folgeaktionen (AK4)', () => {
    for (const [label, change] of [
      ['Logout', (s: GroupServiceFake) => s.session.update(v => v + 1)],
      ['Logout und erneuter Login desselben Nutzers', (s: GroupServiceFake) => s.session.update(v => v + 2)],
    ] as const) {
      it(`${label} während des Schließens: kein Formular, keine Navigation`, async () => {
        await render();
        const dismissed = deferred<boolean>();
        modalCtrl.dismiss.and.returnValue(dismissed.promise);

        click('ion-item.action-create');
        await flush();
        change(service);
        dismissed.resolve(true);
        await flush();

        expect(modalCtrl.create).not.toHaveBeenCalled();
        expect(navigate).not.toHaveBeenCalled();
      });

      it(`${label} während des Schließens vor „Gruppen verwalten“: keine Navigation`, async () => {
        await render();
        const dismissed = deferred<boolean>();
        modalCtrl.dismiss.and.returnValue(dismissed.promise);

        click('ion-item.action-manage');
        await flush();
        change(service);
        dismissed.resolve(true);
        await flush();

        expect(navigate).not.toHaveBeenCalled();
      });
    }

    it('reicht den Kontext an das Formular weiter: Logout während dessen create() → Formular entfernt', async () => {
      await render();
      const created = deferred<HTMLIonModalElement>();
      modalCtrl.create.and.returnValue(created.promise);
      const formModal = {
        present: jasmine.createSpy('present').and.resolveTo(),
        remove: jasmine.createSpy('remove'),
        querySelector: () => null,
      };

      click('ion-item.action-create');
      await flush();
      expect(modalCtrl.create).toHaveBeenCalledTimes(1);
      service.session.update(v => v + 1);
      created.resolve(formModal as unknown as HTMLIonModalElement);
      await flush();

      expect(formModal.present).not.toHaveBeenCalled();
      expect(formModal.remove).toHaveBeenCalledTimes(1);
    });

    it('Sitzungswechsel bei offenem Sheet schließt es', async () => {
      await render();

      service.session.update(v => v + 1);
      fixture.detectChanges();

      expect(modalCtrl.dismiss).toHaveBeenCalledOnceWith(undefined, 'cancel', MODAL_ID);
    });

    it('keine Gruppen mehr (Onboarding) schließt es', async () => {
      await render();

      service.hasNoGroups.set(true);
      fixture.detectChanges();

      expect(modalCtrl.dismiss).toHaveBeenCalledOnceWith(undefined, 'cancel', MODAL_ID);
    });
  });

  describe('Layout (AK6)', () => {
    const root = () => el();

    async function renderSized(groups: Group[]) {
      await render(groups);
      Object.assign(root().style, { position: 'fixed', top: '0', left: '0', width: '320px' });
      fixture.detectChanges();
      await ionicReady(root());
      await new Promise(requestAnimationFrame);
    }

    it('sehr langer Name bricht um und läuft bei 320 px nicht über, voller Name im DOM', async () => {
      const longName = 'Gemeinsame Haushaltskasse der Wohngemeinschaft Hauptstraße 12, drittes Obergeschoss links';
      await renderSized([aGroup({ name: longName }), aGroup({ name: 'X'.repeat(120) })]);

      expect(names()[0]).toBe(longName);
      expect(root().scrollWidth).toBeLessThanOrEqual(320);
      for (const item of groupItems()) {
        expect(item.getBoundingClientRect().right).toBeLessThanOrEqual(320);
      }
    });

    it('30 Gruppen: nur die Liste scrollt (ion-content-scroll-host), Aktionen bleiben im Sheet', async () => {
      await renderSized(Array.from({ length: 30 }, (_, i) => aGroup({ name: `Gruppe ${i + 1}` })));
      const list = root().querySelector('.group-select-list') as HTMLElement;

      expect(list.classList).toContain('ion-content-scroll-host');
      expect(list.scrollHeight).toBeGreaterThan(list.clientHeight);
      expect(list.clientHeight).toBeLessThanOrEqual(window.innerHeight / 2 + 1);
      const manage = root().querySelector('ion-item.action-manage') as HTMLElement;
      expect(manage.getBoundingClientRect().bottom).toBeLessThanOrEqual(window.innerHeight);
    });
  });
});

// Codex-Review 1 (optional) und 2 (F-004): Geometrie und Dialog-Beschriftung am tatsächlich präsentierten Modal
describe('GroupSelectSheet als präsentiertes Modal (DIV-116)', () => {
  let service: GroupServiceFake;
  const SELECTOR = 'ion-modal.group-select-sheet';

  beforeEach(() => {
    service = groupServiceFake([aGroup({ name: 'Haushalt' }), aGroup({ name: 'Reisekasse' })], -1);
    TestBed.configureTestingModule({
      imports: [IonicModule.forRoot(), TranslateModule],
      providers: [...provideServiceTesting(), { provide: GroupService, useValue: service }],
    });
  });

  // Erst regulär schließen (gibt die modulweite Öffnungssperre über onDidDismiss frei), dann DOM-Reste entfernen – auch
  // wenn der Test vor seinem eigenen Schließen abbricht (Codex-Implementierungsreview F-003)
  afterEach(async () => {
    const leftovers = Array.from(document.querySelectorAll(SELECTOR)) as HTMLIonModalElement[];
    await Promise.all(leftovers.map(modal => modal.dismiss()));
    await flush();
    removeOverlays(SELECTOR);
  });

  it('unten angedockt mit Griff, innerhalb des Viewports, beschriftet; nach regulärem Schließen erneut öffenbar', async () => {
    const modalCtrl = TestBed.inject(ModalController);
    const translate = TestBed.inject(TranslateService);

    await openGroupSelectSheet(modalCtrl, service as unknown as GroupService, translate);
    const modal = document.querySelector(SELECTOR) as HTMLIonModalElement;
    expect(modal).withContext('Sheet präsentiert').not.toBeNull();
    await ionicReady(modal);
    await new Promise(requestAnimationFrame);

    const page = modal.querySelector('.ion-page') as HTMLElement;
    const rect = page.getBoundingClientRect();
    expect(rect.height).toBeGreaterThan(0);
    expect(rect.height).toBeLessThanOrEqual(window.innerHeight);
    expect(modal.shadowRoot!.querySelector('.modal-handle')).withContext('Griff').not.toBeNull();
    // Beschriftung am inneren Element mit role="dialog" (Shadow DOM), nicht nur am Host (Implementierungsreview F-002);
    // TranslateService ohne Loader liefert den Key
    const dialog = modal.shadowRoot!.querySelector('[role="dialog"]');
    expect(dialog?.getAttribute('aria-label')).toBe('groups.select_sheet.title');
    const manage = modal.querySelector('ion-item.action-manage') as HTMLElement;
    expect(manage.getBoundingClientRect().bottom).toBeLessThanOrEqual(window.innerHeight + 1);

    // regulär schließen (gibt die Öffnungssperre über onDidDismiss frei), erst danach DOM-Reste entfernen
    const didDismiss = modal.onDidDismiss();
    await modal.dismiss();
    await didDismiss;
    removeOverlays(SELECTOR);

    await openGroupSelectSheet(modalCtrl, service as unknown as GroupService, translate);
    const reopened = document.querySelector(SELECTOR) as HTMLIonModalElement;
    expect(reopened).withContext('nach dem Schließen wieder öffenbar').not.toBeNull();
    const reopenedDidDismiss = reopened.onDidDismiss();
    await reopened.dismiss();
    await reopenedDidDismiss;
  });

  // Codex-Implementierungsreview 2, F-002: geringe Höhe (z. B. Querformat) mit vielen Gruppen und langen Namen. Höhe
  // über das Karma-iframe wie in group-form-sheet.component.spec.ts.
  it('320 px hoher Viewport, 30 lange Gruppennamen: Titel und alle Aktionen vollständig sichtbar, Liste scrollt', async () => {
    const frame = window.frameElement as HTMLElement | null;
    const frameHeight = frame?.style.height ?? '';
    try {
      if (frame) frame.style.height = '320px';
      window.dispatchEvent(new Event('resize'));
      service.groupsSideNav.set(Array.from({ length: 30 }, (_, i) =>
        aGroup({ name: `Wohngemeinschaft Musterstraße ${i + 1} `.repeat(3).trim() })));

      await openGroupSelectSheet(TestBed.inject(ModalController), service as unknown as GroupService,
        TestBed.inject(TranslateService));
      const modal = document.querySelector(SELECTOR) as HTMLIonModalElement;
      await ionicReady(modal);
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);

      const viewport = window.innerHeight;
      if (frame) expect(viewport).withContext('iframe-Höhe greift').toBe(320);
      for (const selector of ['h2', 'ion-item.action-create', 'ion-item.action-join', 'ion-item.action-manage']) {
        const rect = (modal.querySelector(selector) as HTMLElement).getBoundingClientRect();
        expect(rect.height).withContext(selector).toBeGreaterThan(0);
        expect(rect.top).withContext(selector).toBeGreaterThanOrEqual(-0.5);
        expect(rect.bottom).withContext(selector).toBeLessThanOrEqual(viewport + 0.5);
      }
      const list = modal.querySelector('.group-select-list') as HTMLElement;
      expect(list.scrollHeight).withContext('Liste scrollt').toBeGreaterThan(list.clientHeight);
    } finally {
      if (frame) frame.style.height = frameHeight;
      window.dispatchEvent(new Event('resize'));
    }
  });
});
