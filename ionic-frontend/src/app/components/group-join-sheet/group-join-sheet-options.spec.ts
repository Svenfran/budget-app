import { signal } from '@angular/core';
import { ModalController } from '@ionic/angular';
import { fakeModal, FakeModal } from 'src/testing/fake-modal';
import { JOIN_CONTEXT_LOST_ROLE, JOIN_SUCCESS_ROLE } from './group-join-sheet-roles';
import { GroupJoinSheetComponent } from './group-join-sheet.component';
import { groupJoinSheetModalOptions, openGroupJoinSheet } from './group-join-sheet-options';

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

describe('groupJoinSheetModalOptions (DIV-127)', () => {
  it('inhaltshohes Bottom Sheet, eigene ID, Dialog-Beschriftung, Kontext und saving an das Sheet', () => {
    const isCurrent = () => true;
    const saving = signal(false);
    const erstes = groupJoinSheetModalOptions(isCurrent, saving, 'Gruppe beitreten');
    const zweites = groupJoinSheetModalOptions(isCurrent, saving, 'Gruppe beitreten');

    expect(erstes.component).toBe(GroupJoinSheetComponent);
    expect(erstes.cssClass).toEqual(['bottom-sheet', 'bottom-sheet-auto', 'group-join-sheet']);
    expect(erstes.id).toMatch(/^group-join-sheet-\d+$/);
    expect(zweites.id).not.toBe(erstes.id);
    expect(erstes.componentProps).toEqual({ modalId: erstes.id, isCurrent, saving });
    expect(erstes.htmlAttributes).toEqual({ 'aria-label': 'Gruppe beitreten' });
  });

  // Codex-Plan-Review F-002: canDismiss direkt
  describe('canDismiss', () => {
    const saving = signal(false);
    const canDismiss = (role?: string) =>
      (groupJoinSheetModalOptions(() => true, saving, 'x').canDismiss as (data?: unknown, role?: string) => Promise<boolean>)(
        undefined, role);

    afterEach(() => saving.set(false));

    it('ohne laufenden Beitritt: jede Rolle schließt', async () => {
      for (const role of ['cancel', 'backdrop', 'gesture', undefined, JOIN_SUCCESS_ROLE, JOIN_CONTEXT_LOST_ROLE]) {
        expect(await canDismiss(role)).withContext(String(role)).toBeTrue();
      }
    });

    it('während des Beitritts: Abbrechen, Backdrop, Hardware-Back gesperrt', async () => {
      saving.set(true);
      for (const role of ['cancel', 'backdrop', 'gesture', undefined, JOIN_SUCCESS_ROLE]) {
        expect(await canDismiss(role)).withContext(String(role)).toBeFalse();
      }
    });

    it('Kontext verloren schließt auch während des Beitritts', async () => {
      saving.set(true);
      expect(await canDismiss(JOIN_CONTEXT_LOST_ROLE)).toBeTrue();
    });
  });
});

describe('openGroupJoinSheet (DIV-127)', () => {
  let create: jasmine.Spy;
  let modals: FakeModal[];
  let current: boolean;
  const isCurrent = () => current;
  const translate = { instant: (key: string) => `übersetzt:${key}` };
  const modalCtrl = () => ({ create } as unknown as ModalController);
  const open = () => openGroupJoinSheet(modalCtrl(), isCurrent, translate);

  beforeEach(() => {
    current = true;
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

  it('öffnet mit Kontext, eigenem saving (false) und übersetztem Titel; Fokus ins Codefeld', async () => {
    const input = { setFocus: jasmine.createSpy('setFocus').and.resolveTo() };
    create.and.callFake(async () => {
      const modal = { ...fakeModal(), querySelector: (selector: string) =>
        selector === 'ion-input.invitation-code-input' ? input : null };
      modals.push(modal as unknown as FakeModal);
      return modal;
    });

    await open();

    const options = create.calls.mostRecent().args[0];
    expect(options.htmlAttributes).toEqual({ 'aria-label': 'übersetzt:groups.join.title' });
    expect(options.componentProps.isCurrent).toBe(isCurrent);
    expect(options.componentProps.saving()).toBeFalse();
    expect(modals[0].present).toHaveBeenCalledTimes(1);
    expect(input.setFocus).toHaveBeenCalledTimes(1);
  });

  it('Doppeltipp: nur ein Sheet; nach dem Schließen wieder öffenbar', async () => {
    await Promise.all([open(), open()]);
    expect(create).toHaveBeenCalledTimes(1);

    await open();
    expect(create).withContext('noch offen').toHaveBeenCalledTimes(1);

    await modals[0].dismiss();
    await flush();
    await open();
    expect(create).withContext('nach dem Schließen').toHaveBeenCalledTimes(2);
  });

  it('Kontext schon beim Aufruf ungültig: kein Modal, Sperre frei', async () => {
    current = false;
    await open();
    expect(create).not.toHaveBeenCalled();

    current = true;
    await open();
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('Kontext nach create() ungültig: Modal entfernt statt präsentiert, Sperre frei', async () => {
    const created = deferred<FakeModal>();
    const modal = fakeModal();
    create.and.returnValue(created.promise);

    const opening = open();
    await flush();
    current = false;
    created.resolve(modal);
    await opening;

    expect(modal.present).not.toHaveBeenCalled();
    expect(modal.remove).toHaveBeenCalledTimes(1);

    current = true;
    create.and.callFake(async () => {
      const next = fakeModal();
      modals.push(next);
      return next;
    });
    await open();
    expect(modals[0].present).withContext('Sperre frei').toHaveBeenCalledTimes(1);
  });

  it('Kontext nach present() ungültig: wieder geschlossen mit JOIN_CONTEXT_LOST_ROLE, Sperre frei', async () => {
    const presented = deferred<void>();
    const modal = fakeModal();
    modal.present.and.returnValue(presented.promise);
    create.and.resolveTo(modal);

    const opening = open();
    await flush();
    current = false;
    presented.resolve();
    await opening;
    await flush();

    expect(modal.dismiss).toHaveBeenCalledOnceWith(undefined, JOIN_CONTEXT_LOST_ROLE);

    current = true;
    create.and.callFake(async () => {
      const next = fakeModal();
      modals.push(next);
      return next;
    });
    await open();
    expect(modals[0].present).withContext('Sperre frei').toHaveBeenCalledTimes(1);
  });

  it('create() scheitert: geloggt, weist nicht zurück, Sperre frei', async () => {
    create.and.rejectWith(new Error('kaputt'));
    await expectAsync(open()).toBeResolved();
    expect(console.error).toHaveBeenCalled();

    create.and.callFake(async () => {
      const next = fakeModal();
      modals.push(next);
      return next;
    });
    await open();
    expect(modals[0].present).toHaveBeenCalledTimes(1);
  });
});
