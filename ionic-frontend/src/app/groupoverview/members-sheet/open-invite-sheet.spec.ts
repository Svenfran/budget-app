import { ModalController, ModalOptions } from '@ionic/angular';
import { MembersSheetComponent } from './members-sheet.component';
import { openInviteSheet } from './open-invite-sheet';

describe('openInviteSheet (Empty State „Personen einladen“)', () => {
  let modalCtrl: jasmine.SpyObj<ModalController>;
  let modal: jasmine.SpyObj<HTMLIonModalElement>;
  let dismissed: () => void;

  beforeEach(() => {
    modal = jasmine.createSpyObj<HTMLIonModalElement>('modal', ['present', 'remove', 'onDidDismiss']);
    modal.present.and.resolveTo();
    // je Öffnen ein eigenes Schließen-Ereignis; `dismissed()` schließt das zuletzt geöffnete Sheet
    modal.onDidDismiss.and.callFake(() => new Promise(resolve => dismissed = () => resolve({ data: undefined, role: 'close' })));
    modalCtrl = jasmine.createSpyObj<ModalController>('ModalController', ['create']);
    modalCtrl.create.and.resolveTo(modal);
  });

  afterEach(async () => {
    // Sperre für den nächsten Test freigeben
    dismissed?.();
    await Promise.resolve();
  });

  it('öffnet das Mitglieder-Sheet direkt in der Einladungsansicht der Gruppe (Einstieg invite)', async () => {
    await openInviteSheet(modalCtrl, { id: 7, name: 'WG' }, () => true);

    expect(modalCtrl.create).toHaveBeenCalledTimes(1);
    const options = modalCtrl.create.calls.mostRecent().args[0] as ModalOptions;
    expect(options.component).toBe(MembersSheetComponent);
    const props = options.componentProps!;
    expect(props['groupId']).toBe(7);
    expect(props['groupName']).toBe('WG');
    expect(props['entry']).toBe('invite');
    expect(props['view']()).toBe('invite');
    expect(modal.present).toHaveBeenCalled();
  });

  it('Doppeltipp: solange das Sheet offen ist, öffnet kein zweites; nach dem Schließen wieder möglich', async () => {
    await openInviteSheet(modalCtrl, { id: 7, name: 'WG' }, () => true);
    await openInviteSheet(modalCtrl, { id: 7, name: 'WG' }, () => true);
    expect(modalCtrl.create).toHaveBeenCalledTimes(1);

    dismissed();
    await Promise.resolve();
    await openInviteSheet(modalCtrl, { id: 7, name: 'WG' }, () => true);
    expect(modalCtrl.create).toHaveBeenCalledTimes(2);
  });

  it('Kontext vor dem Öffnen verloren (Gruppenwechsel, Logout): kein Sheet, Sperre frei', async () => {
    await openInviteSheet(modalCtrl, { id: 7, name: 'WG' }, () => false);
    expect(modalCtrl.create).not.toHaveBeenCalled();

    let current = true;
    modalCtrl.create.and.callFake(async () => { current = false; return modal; });
    await openInviteSheet(modalCtrl, { id: 7, name: 'WG' }, () => current);
    expect(modal.remove).toHaveBeenCalled();
    expect(modal.present).not.toHaveBeenCalled();

    modalCtrl.create.and.resolveTo(modal);
    await openInviteSheet(modalCtrl, { id: 7, name: 'WG' }, () => true);
    expect(modal.present).toHaveBeenCalledTimes(1);
  });
});
