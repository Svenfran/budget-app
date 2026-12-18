import { HttpErrorResponse } from '@angular/common/http';
import { signal, WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { IonicModule, ModalController } from '@ionic/angular';
import { TranslateModule } from '@ngx-translate/core';
import { GroupInvitationPreviewDto } from 'src/app/groupoverview/model/group-invitation-preview-dto';
import { JoinedGroupDto } from 'src/app/groupoverview/model/joined-group-dto';
import { InvitationAcceptResult } from 'src/app/service/group-invitation.service';
import { ionicReady } from 'src/testing/ionic-ready';
import { provideServiceTesting } from 'src/testing/test-providers';
import { GroupJoinFlow } from './group-join-flow';
import {
  GroupJoinPreviewSheetComponent, groupJoinPreviewSheetModalOptions, PREVIEW_STEP_LEFT_ROLE,
} from './group-join-preview-sheet.component';
import { JOIN_CONTEXT_LOST_ROLE, JOIN_SUCCESS_ROLE } from './group-join-sheet-roles';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(res => resolve = res);
  return { promise, resolve };
}

const httpError = (status: number, code?: string) =>
  new HttpErrorResponse({ status, error: code ? { code, message: 'egal' } : null });

// DIV-128: Vorschau-Sheet über der Ersteinrichtung – zeigt den Flow der Seite, schließt bei verlassenem Schritt 2 selbst.
describe('GroupJoinPreviewSheetComponent (DIV-128)', () => {
  let fixture: ComponentFixture<GroupJoinPreviewSheetComponent>;
  let modalCtrl: jasmine.SpyObj<ModalController>;
  let previewInvitation: jasmine.Spy;
  let acceptInvitation: jasmine.Spy;
  let onJoined: jasmine.Spy;
  let saving: WritableSignal<boolean>;
  let flow: GroupJoinFlow;

  const MODAL_ID = 'group-join-preview-sheet-7';
  const preview = (overrides: Partial<GroupInvitationPreviewDto> = {}): GroupInvitationPreviewDto => ({
    groupName: 'Urlaub Norwegen', ownerName: 'Montse', currencyCode: 'NOK', memberCount: 3,
    expiresAt: '2025-06-22T10:00:00Z', alreadyMember: false, ...overrides,
  });
  const joined: JoinedGroupDto = {
    id: 77, name: 'Urlaub Norwegen', dateCreated: new Date('2025-06-01T00:00:00Z'), currencyCode: 'NOK',
    userDto: { id: 5, userName: 'Montse' },
  };
  const el = (): HTMLElement => fixture.nativeElement;
  const text = (selector: string) => el().querySelector(selector)?.textContent?.trim() ?? null;
  const exists = (selector: string) => el().querySelector(selector) !== null;
  const button = (selector: string) => el().querySelector(`ion-button.${selector}`) as HTMLIonButtonElement;

  async function update() {
    fixture.detectChanges();
    await ionicReady(el());
  }

  async function render(dto = preview()) {
    flow = new GroupJoinFlow({
      invitationService: { previewInvitation, acceptInvitation },
      groupService: { reloadAfterConfirmedJoin: jasmine.createSpy('reloadAfterConfirmedJoin') },
      isCurrent: () => true,
      saving,
      onJoined,
      onAlreadyMember: () => undefined,
      applyJoinAfterDetach: true,
    });
    flow.onCodeInput('K7MX-9P4R');
    previewInvitation.and.resolveTo({ status: 'ok', preview: dto });
    await flow.checkCode();
    fixture = TestBed.createComponent(GroupJoinPreviewSheetComponent);
    fixture.componentInstance.modalId = MODAL_ID;
    fixture.componentInstance.flow = flow;
    await update();
  }

  beforeEach(() => {
    modalCtrl = jasmine.createSpyObj<ModalController>('ModalController', ['dismiss']);
    modalCtrl.dismiss.and.resolveTo(true);
    previewInvitation = jasmine.createSpy('previewInvitation');
    acceptInvitation = jasmine.createSpy('acceptInvitation');
    onJoined = jasmine.createSpy('onJoined');
    saving = signal(false);
    TestBed.configureTestingModule({
      imports: [IonicModule.forRoot(), TranslateModule, GroupJoinPreviewSheetComponent],
      providers: [...provideServiceTesting()],
    });
    TestBed.overrideComponent(GroupJoinPreviewSheetComponent, {
      add: { providers: [{ provide: ModalController, useValue: modalCtrl }] },
    });
  });

  it('zeigt Titel, Name, Admin, Währung, Mitglieder, Frage sowie „Abbrechen“ und den Bestätigungsbutton', async () => {
    await render();

    expect(text('.sheet-title h2')).toBe('groups.join.title');
    expect(text('.preview-group-name')).toBe('Urlaub Norwegen');
    expect(exists('.detail-owner')).toBeTrue();
    expect(exists('.detail-currency')).toBeTrue();
    expect(exists('.detail-members')).toBeTrue();
    expect(text('.preview-question')).toBe('groups.join.question');
    expect(text('ion-button.btn-cancel')).toBe('groups.join.btn_cancel');
    expect(text('ion-button.btn-join')).toBe('groups.join.btn_join');
  });

  it('Bestätigen sendet den Beitritt; Erfolg geht an onJoined, das Sheet schließt nicht selbst', async () => {
    await render();
    acceptInvitation.and.resolveTo({ status: 'ok', group: joined });

    button('btn-join').click();
    await fixture.whenStable();

    expect(acceptInvitation).toHaveBeenCalledOnceWith('K7MX-9P4R', undefined, jasmine.anything());
    expect(onJoined).toHaveBeenCalledOnceWith(joined);
    expect(modalCtrl.dismiss).not.toHaveBeenCalled();
  });

  it('während des Beitritts: Buttons gesperrt, Spinner, Schließen wirkungslos', async () => {
    await render();
    const answer = deferred<InvitationAcceptResult>();
    acceptInvitation.and.returnValue(answer.promise);

    const joining = fixture.componentInstance.join();
    await update();
    expect(button('btn-join').disabled).toBeTrue();
    expect(button('btn-cancel').disabled).toBeTrue();
    expect(button('btn-close').disabled).toBeTrue();
    expect(exists('ion-button.btn-join ion-spinner')).toBeTrue();

    fixture.componentInstance.close();
    expect(modalCtrl.dismiss).not.toHaveBeenCalled();

    answer.resolve({ status: 'ok', group: joined });
    await joining;
  });

  it('Abbrechen und X schließen mit Rolle cancel', async () => {
    await render();

    button('btn-cancel').click();

    expect(modalCtrl.dismiss).toHaveBeenCalledOnceWith(undefined, 'cancel', MODAL_ID);
  });

  it('„bereits Mitglied“: Hinweis, nur „Schließen“', async () => {
    await render(preview({ alreadyMember: true }));

    expect(text('.preview-already-member')).toBe('groups.join.already_member');
    expect(exists('ion-button.btn-join')).toBeFalse();
    expect(text('ion-button.btn-close-preview')).toBe('groups.join.btn_close');
  });

  it('Fehler, der in Schritt 2 bleibt (offline): Meldung im Sheet, Sheet bleibt offen', async () => {
    await render();
    acceptInvitation.and.resolveTo({ status: 'error', error: httpError(0) });

    await fixture.componentInstance.join();
    await update();

    expect(text('.error-request')).toBe('groups.join.error.offline');
    expect(modalCtrl.dismiss).not.toHaveBeenCalled();
  });

  it('Code beim Beitritt ungültig: Flow verlässt Schritt 2, das Sheet schließt genau einmal selbst', async () => {
    await render();
    acceptInvitation.and.resolveTo({ status: 'error', error: httpError(404, 'INVITATION_INVALID') });

    await fixture.componentInstance.join();
    await update();
    await update();

    expect(flow.step()).toBe('code');
    expect(modalCtrl.dismiss).toHaveBeenCalledOnceWith(undefined, PREVIEW_STEP_LEFT_ROLE, MODAL_ID);
  });

  describe('Modal-Optionen', () => {
    it('inhaltshohes Bottom Sheet mit Flow, Dialog beschriftet', async () => {
      await render();
      const options = groupJoinPreviewSheetModalOptions(flow, 'Gruppe beitreten');

      expect(options.component).toBe(GroupJoinPreviewSheetComponent);
      expect(options.cssClass).toEqual(['bottom-sheet', 'bottom-sheet-auto', 'group-join-sheet']);
      expect(options.htmlAttributes).toEqual({ 'aria-label': 'Gruppe beitreten' });
      expect(options.componentProps).toEqual(jasmine.objectContaining({ flow }));
    });

    it('canDismiss: während des Beitritts nur Erfolg und Kontextverlust, sonst immer', async () => {
      await render();
      const canDismiss = groupJoinPreviewSheetModalOptions(flow, 'x').canDismiss as
        (data?: unknown, role?: string) => Promise<boolean>;

      expect(await canDismiss(undefined, 'cancel')).toBeTrue();
      saving.set(true);
      expect(await canDismiss(undefined, 'cancel')).toBeFalse();
      expect(await canDismiss(undefined, 'backdrop')).toBeFalse();
      expect(await canDismiss(undefined, JOIN_SUCCESS_ROLE)).toBeTrue();
      expect(await canDismiss(undefined, JOIN_CONTEXT_LOST_ROLE)).toBeTrue();
    });
  });

  // DIV-135 (T25): die Ersteinrichtung zeigt denselben Beginn und denselben Bestätigungsbutton wie das Join-Sheet
  describe('Beginn der Kostenbeteiligung (DIV-135)', () => {
    const retroactive = () =>
      preview({ costShareStart: '2020-10-01', confirmationRequired: true, startResult: 'FIXED_DATE' });

    it('rückwirkender Beginn mit Hinweis, Button bestätigt den Tag; Beitritt sendet ihn', async () => {
      await render(retroactive());

      expect(exists('.detail-start')).toBeTrue();
      expect(exists('.start-retroactive')).toBeTrue();
      expect(text('ion-button.btn-join')).toBe('groups.join.btn_join_from');
      expect(flow.joinLabel()).toEqual({ key: 'groups.join.btn_join_from', params: { date: '01.10.2020' } });

      acceptInvitation.and.resolveTo({ status: 'ok', group: joined });
      button('btn-join').click();
      await fixture.whenStable();
      expect(acceptInvitation).toHaveBeenCalledOnceWith('K7MX-9P4R', '2020-10-01', jasmine.anything());
    });

    it('bereits Mitglied (D5): kein Beginn, kein Beitreten', async () => {
      await render(preview({ alreadyMember: true, costShareStart: null, startResult: null }));

      expect(exists('.detail-start')).toBeFalse();
      expect(exists('.start-retroactive')).toBeFalse();
      expect(exists('ion-button.btn-join')).toBeFalse();
    });

    it('start_invalid beim Beitritt: kein Beitreten mehr', async () => {
      await render(retroactive());
      acceptInvitation.and.resolveTo({ status: 'error', error: httpError(409, 'INVITATION_START_INVALID') });

      await flow.join();
      await update();

      expect(exists('ion-button.btn-join')).toBeFalse();
      expect(text('.error-request')).toBe('groups.join.error.start_invalid');
    });

    it('409 start_changed, Neuladen scheitert: „Vorschau erneut laden“; erfolgreiches Neuladen gibt den Beitritt frei', async () => {
      await render(retroactive());
      acceptInvitation.and.resolveTo({ status: 'error', error: httpError(409, 'INVITATION_START_CONFIRMATION_REQUIRED') });
      previewInvitation.and.resolveTo({ status: 'error', error: httpError(503) });

      await flow.join();
      await update();
      expect(exists('ion-button.btn-join')).toBeFalse();
      expect(exists('ion-button.btn-reload-preview')).toBeTrue();

      previewInvitation.and.resolveTo({ status: 'ok', preview: retroactive() });
      button('btn-reload-preview').click();
      await fixture.whenStable();
      await update();
      expect(exists('ion-button.btn-reload-preview')).toBeFalse();
      expect(exists('ion-button.btn-join')).toBeTrue();
    });
  });
});
