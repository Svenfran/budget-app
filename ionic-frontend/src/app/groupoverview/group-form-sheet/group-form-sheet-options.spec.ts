import { signal } from '@angular/core';
import { ModalController } from '@ionic/angular';
import { aGroupOverview } from 'src/testing/test-data';
import { GROUP_GONE_ROLE, GROUP_SHEET_SAVED_ROLE } from '../group-sheet-roles';
import { GroupFormSheetComponent } from './group-form-sheet.component';
import { groupFormSheetModalOptions, GroupFormSheetState, openGroupFormSheet } from './group-form-sheet-options';

// canDismiss direkt geprüft (Codex-Plan-Review F-002), nicht über ein gemocktes dismiss()
describe('groupFormSheetModalOptions (DIV-80)', () => {
  const state = (overrides: Partial<GroupFormSheetState> = {}): GroupFormSheetState =>
    ({ mode: 'create', saving: signal(false), ...overrides });
  type CanDismiss = (data?: unknown, role?: string) => Promise<boolean>;
  const canDismissOf = (s: GroupFormSheetState) => groupFormSheetModalOptions(s).canDismiss as CanDismiss;

  it('öffnet das Sheet mit eigener Modal-ID, Modus, Gruppe und geteiltem saving-Signal', () => {
    const group = aGroupOverview();
    const shared = state({ mode: 'edit', group });

    const options = groupFormSheetModalOptions(shared);

    expect(options.component).toBe(GroupFormSheetComponent);
    expect(options.componentProps).toEqual({ modalId: options.id, mode: 'edit', group, saving: shared.saving });
    expect(options.componentProps?.['saving']).toBe(shared.saving);
  });

  it('inhaltshohes Bottom Sheet ohne Breakpoints im gemeinsamen Basis-Style; eigene ID je Sheet', () => {
    const erstes = groupFormSheetModalOptions(state());
    const zweites = groupFormSheetModalOptions(state());

    expect(erstes.cssClass).toEqual(['bottom-sheet', 'bottom-sheet-auto', 'group-form-sheet']);
    expect(erstes.breakpoints).toBeUndefined();
    expect(erstes.id).toMatch(/^group-form-sheet-\d+$/);
    expect(zweites.id).not.toBe(erstes.id);
  });

  // DIV-77: gemeinsamer Öffner für Gruppenübersicht, Seitenmenü und „Keine Gruppe“
  describe('openGroupFormSheet', () => {
    let setFocus: jasmine.Spy;
    let create: jasmine.Spy;
    let present: jasmine.Spy;

    beforeEach(() => {
      setFocus = jasmine.createSpy('setFocus').and.resolveTo();
      present = jasmine.createSpy('present').and.resolveTo();
      create = jasmine.createSpy('create').and.resolveTo({ present, querySelector: () => ({ setFocus }) });
    });
    const modalCtrl = () => ({ create } as unknown as ModalController);

    // DIV-133: kein Autofokus mehr – die Tastatur verdeckte sonst den Gruppenbeginn
    it('Anlegen: öffnet das Sheet ohne Fokus ins Namensfeld (Tastatur bleibt zu)', async () => {
      await openGroupFormSheet(modalCtrl(), state());

      expect(create.calls.mostRecent().args[0].componentProps).toEqual(jasmine.objectContaining({ mode: 'create' }));
      expect(present).toHaveBeenCalledTimes(1);
      expect(setFocus).not.toHaveBeenCalled();
    });

    it('Bearbeiten: kein Fokus (Tastatur bleibt zu)', async () => {
      await openGroupFormSheet(modalCtrl(), state({ mode: 'edit', group: aGroupOverview() }));

      expect(present).toHaveBeenCalledTimes(1);
      expect(setFocus).not.toHaveBeenCalled();
    });

    // DIV-116: Kontext des Aufrufers (Gruppen-Auswahl-Sheet) über create()/present() hinweg prüfen
    describe('mit Kontext-Guard', () => {
      let remove: jasmine.Spy;
      let dismiss: jasmine.Spy;
      let current: boolean;
      const guard = () => current;

      /** Promise, das der Test selbst auflöst (verzögertes create()/present()). */
      function deferred<T>() {
        let resolve!: (value: T) => void;
        const promise = new Promise<T>(r => resolve = r);
        return { promise, resolve };
      }

      beforeEach(() => {
        current = true;
        remove = jasmine.createSpy('remove');
        dismiss = jasmine.createSpy('dismiss').and.resolveTo(true);
      });
      const modal = () => ({ present, remove, dismiss, querySelector: () => ({ setFocus }) });

      it('Kontext bleibt gültig: präsentiert (ohne Fokus, DIV-133)', async () => {
        create.and.resolveTo(modal());

        await openGroupFormSheet(modalCtrl(), state(), guard);

        expect(present).toHaveBeenCalledTimes(1);
        expect(setFocus).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
        expect(dismiss).not.toHaveBeenCalled();
      });

      it('Logout während create(): nicht präsentiert, Modal entfernt, kein Fokus', async () => {
        const created = deferred<unknown>();
        create.and.returnValue(created.promise);

        const opening = openGroupFormSheet(modalCtrl(), state(), guard);
        current = false;
        created.resolve(modal());
        await opening;

        expect(present).not.toHaveBeenCalled();
        expect(remove).toHaveBeenCalledTimes(1);
        expect(setFocus).not.toHaveBeenCalled();
      });

      it('Logout während present(): wieder geschlossen, kein Fokus', async () => {
        const presented = deferred<void>();
        present.and.returnValue(presented.promise);
        create.and.resolveTo(modal());

        const opening = openGroupFormSheet(modalCtrl(), state(), guard);
        await Promise.resolve();
        await Promise.resolve();
        expect(present).toHaveBeenCalledTimes(1);
        current = false;
        presented.resolve();
        await opening;

        expect(dismiss).toHaveBeenCalledTimes(1);
        expect(setFocus).not.toHaveBeenCalled();
      });
    });
  });

  describe('canDismiss', () => {
    it('schließt ohne laufendes Speichern bei jeder Rolle (X, Abbrechen, Backdrop, Hardware-Back, gespeichert)', async () => {
      const canDismiss = canDismissOf(state());

      for (const role of ['cancel', 'backdrop', 'gesture', undefined, GROUP_SHEET_SAVED_ROLE]) {
        expect(await canDismiss(undefined, role)).toBeTrue();
      }
    });

    it('sperrt das Schließen, solange gespeichert wird', async () => {
      const canDismiss = canDismissOf(state({ saving: signal(true) }));

      for (const role of ['cancel', 'backdrop', 'gesture', undefined]) {
        expect(await canDismiss(undefined, role)).toBeFalse();
      }
    });

    it('Gruppe verschwunden: schließt auch während des Speicherns (Vorrang vor der Sperre)', async () => {
      expect(await canDismissOf(state({ saving: signal(true) }))(undefined, GROUP_GONE_ROLE)).toBeTrue();
    });
  });
});
