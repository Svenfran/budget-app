import { signal } from '@angular/core';
import { GROUP_GONE_ROLE } from '../group-sheet-roles';
import { MEMBERS_SHEET_INVITE_DONE_ROLE, MembersSheetComponent, MembersSheetView } from './members-sheet.component';
import { MEMBERS_SHEET_CLOSE_ROLE, membersSheetModalOptions, MembersSheetState } from './members-sheet-options';

// canDismiss direkt geprüft (Codex-Plan-Review F-002), nicht über ein gemocktes dismiss()
describe('membersSheetModalOptions (DIV-80)', () => {
  const state = (overrides: Partial<MembersSheetState> = {}): MembersSheetState => ({
    groupId: 7, groupName: 'WG', saving: signal(false), view: signal<MembersSheetView>('list'), ...overrides,
  });
  type CanDismiss = (data?: unknown, role?: string) => Promise<boolean>;
  const canDismissOf = (s: MembersSheetState) => membersSheetModalOptions(s).canDismiss as CanDismiss;

  it('öffnet das Sheet mit eigener Modal-ID, Gruppe und den geteilten Signalen', () => {
    const shared = state();

    const options = membersSheetModalOptions(shared);

    expect(options.component).toBe(MembersSheetComponent);
    expect(options.componentProps).toEqual({
      modalId: options.id, groupId: 7, groupName: 'WG', saving: shared.saving, view: shared.view, entry: 'manage',
    });
    expect(membersSheetModalOptions(state({ entry: 'invite' })).componentProps!['entry']).toBe('invite');
    expect(options.cssClass).toEqual(['bottom-sheet', 'bottom-sheet-auto', 'members-sheet']);
    expect(options.breakpoints).toBeUndefined();
    expect(membersSheetModalOptions(state()).id).not.toBe(options.id);
  });

  describe('canDismiss', () => {
    it('Liste ohne laufenden Request: schließt bei jeder Rolle', async () => {
      const canDismiss = canDismissOf(state());

      for (const role of [MEMBERS_SHEET_CLOSE_ROLE, 'backdrop', 'gesture', undefined]) {
        expect(await canDismiss(undefined, role)).toBeTrue();
      }
    });

    it('während eines Requests: kein Schließen, auch nicht über X', async () => {
      const canDismiss = canDismissOf(state({ saving: signal(true) }));

      for (const role of [MEMBERS_SHEET_CLOSE_ROLE, 'backdrop', 'gesture', undefined]) {
        expect(await canDismiss(undefined, role)).toBeFalse();
      }
    });

    it('Ansicht „Personen einladen“: Hardware-Back/Backdrop führen zurück zur Liste statt zu schließen', async () => {
      const view = signal<MembersSheetView>('invite');
      const canDismiss = canDismissOf(state({ view }));

      expect(await canDismiss(undefined, 'backdrop')).toBeFalse();
      expect(view()).toBe('list');
      // danach schließt ein weiterer Versuch normal
      expect(await canDismiss(undefined, 'backdrop')).toBeTrue();
    });

    it('Ansicht „Personen einladen“ (DIV-126): Back/Backdrop zurück zur Liste, X schließt, laufender Request sperrt', async () => {
      const view = signal<MembersSheetView>('invite');
      const canDismiss = canDismissOf(state({ view }));

      expect(await canDismiss(undefined, 'backdrop')).toBeFalse();
      expect(view()).toBe('list');

      view.set('invite');
      expect(await canDismiss(undefined, MEMBERS_SHEET_CLOSE_ROLE)).toBeTrue();
      expect(view()).toBe('invite');

      expect(await canDismissOf(state({ view, saving: signal(true) }))(undefined, MEMBERS_SHEET_CLOSE_ROLE)).toBeFalse();
      expect(view()).toBe('invite');
    });

    it('Gruppe verschwunden: schließt immer – Vorrang vor laufendem Request und Ansicht „Personen einladen“', async () => {
      const view = signal<MembersSheetView>('invite');

      expect(await canDismissOf(state({ saving: signal(true), view }))(undefined, GROUP_GONE_ROLE)).toBeTrue();
      expect(view()).toBe('invite');
    });

    it('Einstieg „invite“ (Empty State): Back/Backdrop schließen das Sheet, ohne zur Liste zu wechseln; Request sperrt', async () => {
      const view = signal<MembersSheetView>('invite');
      const canDismiss = canDismissOf(state({ view, entry: 'invite' }));

      for (const role of ['backdrop', 'gesture', MEMBERS_SHEET_CLOSE_ROLE, undefined]) {
        expect(await canDismiss(undefined, role)).toBeTrue();
        expect(view()).toBe('invite');
      }
      expect(await canDismissOf(state({ view, entry: 'invite', saving: signal(true) }))(undefined, 'backdrop')).toBeFalse();
    });

    it('Einladen beendet (MEMBERS_SHEET_INVITE_DONE_ROLE): schließt auch während eines Requests', async () => {
      const canDismiss = canDismissOf(state({ view: signal<MembersSheetView>('invite'), entry: 'invite', saving: signal(true) }));

      expect(await canDismiss(undefined, MEMBERS_SHEET_INVITE_DONE_ROLE)).toBeTrue();
    });
  });
});
