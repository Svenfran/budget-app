import { HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { signal, WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { IonicModule, ModalController } from '@ionic/angular';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { GroupInvitationPreviewDto } from 'src/app/groupoverview/model/group-invitation-preview-dto';
import { JoinedGroupDto } from 'src/app/groupoverview/model/joined-group-dto';
import { AlertService } from 'src/app/service/alert.service';
import {
  GroupInvitationService, InvitationAcceptResult, InvitationPreviewResult,
} from 'src/app/service/group-invitation.service';
import { GroupService } from 'src/app/service/group.service';
import { ionicReady } from 'src/testing/ionic-ready';
import { alertServiceSpy, provideServiceTesting } from 'src/testing/test-providers';
import { formatDisplayDate, utcToday } from 'src/app/domains/cartlist/iso-day';
import de from 'src/assets/i18n/de.json';
import { groupSelectGuard } from '../group-select-sheet/group-select-sheet-options';
import { JOIN_CONTEXT_LOST_ROLE, JOIN_SUCCESS_ROLE } from './group-join-sheet-roles';
import { GroupJoinSheetComponent } from './group-join-sheet.component';

/** GroupService-Ersatz: Kontext-Signals mit echter sessionGuard-Semantik und die Methoden, die das Sheet aufruft. */
function groupServiceFake() {
  const session = signal(1);
  return {
    session,
    hasNoGroups: signal(false),
    sessionGuard: () => {
      const start = session();
      return () => session() === start;
    },
    addJoinedGroup: jasmine.createSpy('addJoinedGroup'),
    reloadAfterConfirmedJoin: jasmine.createSpy('reloadAfterConfirmedJoin'),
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

const httpError = (status: number, code?: string, headers?: Record<string, string>) => new HttpErrorResponse({
  status,
  error: code ? { code, message: 'egal' } : status === 0 ? new ProgressEvent('error') : null,
  headers: headers ? new HttpHeaders(headers) : undefined,
});

describe('GroupJoinSheetComponent (DIV-127)', () => {
  let fixture: ComponentFixture<GroupJoinSheetComponent>;
  let component: GroupJoinSheetComponent;
  let service: GroupServiceFake;
  let modalCtrl: jasmine.SpyObj<ModalController>;
  let alerts: jasmine.SpyObj<AlertService>;
  let previewInvitation: jasmine.Spy;
  let acceptInvitation: jasmine.Spy;
  let saving: WritableSignal<boolean>;
  let instant: jasmine.Spy;

  const MODAL_ID = 'group-join-sheet-42';
  const preview = (overrides: Partial<GroupInvitationPreviewDto> = {}): GroupInvitationPreviewDto => ({
    groupName: 'Urlaub Norwegen', ownerName: 'Montse', currencyCode: 'NOK', memberCount: 1,
    expiresAt: '2025-06-22T10:00:00Z', alreadyMember: false, ...overrides,
  });
  const joined: JoinedGroupDto = {
    id: 77, name: 'Urlaub Norwegen', dateCreated: new Date('2025-06-01T00:00:00Z'), currencyCode: 'NOK',
    userDto: { id: 5, userName: 'Montse' },
  };

  const el = (): HTMLElement => fixture.nativeElement;
  const text = (selector: string) => el().querySelector(selector)?.textContent?.trim() ?? null;
  const exists = (selector: string) => el().querySelector(selector) !== null;

  /** Ergebnis eines Service-Aufrufs, das der Test selbst liefert. */
  function pending<T>(spy: jasmine.Spy) {
    const d = deferred<T>();
    spy.and.returnValue(d.promise);
    return d.resolve;
  }

  async function render() {
    service = groupServiceFake();
    fixture = TestBed.createComponent(GroupJoinSheetComponent);
    component = fixture.componentInstance;
    component.modalId = MODAL_ID;
    component.isCurrent = groupSelectGuard(service as unknown as GroupService);
    component.saving = saving;
    fixture.detectChanges();
    await ionicReady(el());
  }

  async function update() {
    fixture.detectChanges();
    await ionicReady(el());
  }

  function type(value: string) {
    component.onCodeInput(new CustomEvent('ionInput', { detail: { value } }));
  }

  /** Code eingeben und die Vorschau mit `result` beantworten. */
  async function check(value: string, result: InvitationPreviewResult) {
    type(value);
    previewInvitation.and.resolveTo(result);
    await component.checkCode();
    await update();
  }

  async function toPreview(dto = preview()) {
    await check('K7MX-9P4R', { status: 'ok', preview: dto });
  }

  async function join(result: InvitationAcceptResult) {
    acceptInvitation.and.resolveTo(result);
    await component.join();
    await update();
  }

  beforeEach(() => {
    modalCtrl = jasmine.createSpyObj<ModalController>('ModalController', ['dismiss']);
    modalCtrl.dismiss.and.resolveTo(true);
    alerts = alertServiceSpy();
    previewInvitation = jasmine.createSpy('previewInvitation');
    acceptInvitation = jasmine.createSpy('acceptInvitation');
    saving = signal(false);
    TestBed.configureTestingModule({
      imports: [IonicModule.forRoot(), TranslateModule, GroupJoinSheetComponent],
      providers: [
        ...provideServiceTesting(),
        { provide: GroupService, useFactory: () => service },
        { provide: GroupInvitationService, useValue: { previewInvitation, acceptInvitation } },
        { provide: AlertService, useValue: alerts },
      ],
    });
    // Das standalone Sheet importiert IonicModule (eigener ModalController); Spy direkt an der Komponente einsetzen
    TestBed.overrideComponent(GroupJoinSheetComponent, {
      add: { providers: [{ provide: ModalController, useValue: modalCtrl }] },
    });
    instant = spyOn(TestBed.inject(TranslateService), 'instant').and.callThrough();
    spyOn(console, 'error');
  });

  describe('Schritt 1 – Codeeingabe (AK1)', () => {
    beforeEach(() => render());

    it('zeigt Titel, Hinweis, Feld mit Label/Platzhalter und „Einladung prüfen“', () => {
      expect(text('h2')).toBe('groups.join.title');
      expect(text('.join-intro')).toBe('groups.join.intro');
      const input = el().querySelector('ion-input.invitation-code-input') as HTMLIonInputElement;
      expect(input.label).toBe('groups.join.code_label');
      expect(input.placeholder).toBe('groups.join.code_placeholder');
      expect(input.autocapitalize).toBe('characters');
      expect(input.autocomplete).toBe('off');
      expect(text('ion-button.btn-check')).toBe('groups.join.btn_check');
      expect(exists('.btn-back')).toBeFalse();
    });

    for (const invalid of ['', '   ', 'K7MX-9P4', 'K7MX-9P4R1', 'K7MX-9P4O', 'K7MX-9PIR', 'K7MX_9P4R']) {
      it(`formal ungültig (${JSON.stringify(invalid)}): Feldfehler, kein Request`, async () => {
        type(invalid);
        await component.checkCode();
        await update();

        expect(previewInvitation).not.toHaveBeenCalled();
        expect(text('.error-format')).toBe('groups.join.error.format');
        expect(el().querySelector('.error-format')!.getAttribute('role')).toBe('alert');
      });
    }

    it('gültige Eingabe wird normalisiert und formatiert gesendet, mit dem Kontext des Sheets', async () => {
      await check(' k7mx 9p4r ', { status: 'ok', preview: preview() });

      expect(previewInvitation).toHaveBeenCalledOnceWith('K7MX-9P4R', { isCurrent: component.isCurrent });
    });

    it('neue Eingabe nach einem Feldfehler blendet ihn aus', async () => {
      type('ABC');
      await component.checkCode();
      type('ABCD');
      await update();

      expect(exists('.error-format')).toBeFalse();
    });

    it('Enter im Feld prüft wie der Button', async () => {
      type('K7MX9P4R');
      previewInvitation.and.resolveTo({ status: 'ok', preview: preview() });
      el().querySelector('ion-input.invitation-code-input')!.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter' }));
      await flush();

      expect(previewInvitation).toHaveBeenCalledTimes(1);
    });

    it('während der Prüfung: Spinner, Feld gesperrt, zweiter Tipp ohne Request', async () => {
      type('K7MX9P4R');
      const respond = pending<InvitationPreviewResult>(previewInvitation);

      const first = component.checkCode();
      await component.checkCode();
      await update();

      expect(previewInvitation).toHaveBeenCalledTimes(1);
      expect(exists('ion-button.btn-check ion-spinner')).toBeTrue();
      expect((el().querySelector('ion-input.invitation-code-input') as HTMLIonInputElement).disabled).toBeTrue();
      respond({ status: 'ok', preview: preview() });
      await first;
    });

    // Fehlertabelle Plan 3.4, Spalte Vorschau
    for (const [label, error, key] of [
      ['404 INVITATION_INVALID', httpError(404, 'INVITATION_INVALID'), 'groups.join.error.invalid'],
      ['410 INVITATION_EXPIRED', httpError(410, 'INVITATION_EXPIRED'), 'groups.join.error.expired'],
      ['429 ohne Retry-After', httpError(429, 'TOO_MANY_INVITATION_ATTEMPTS'), 'groups.join.error.too_many'],
      ['offline (Status 0)', httpError(0), 'groups.join.error.offline'],
      ['500', httpError(500), 'groups.join.error.preview_failed'],
      ['403 ohne Code', httpError(403), 'groups.join.error.preview_failed'],
    ] as const) {
      it(`Vorschau-Fehler ${label}: Meldung im Sheet, Schritt 1 bleibt, kein State`, async () => {
        await check('K7MX-9P4R', { status: 'error', error });

        expect(text('.error-request')).toBe(key);
        expect(el().querySelector('.error-request')!.getAttribute('role')).toBe('alert');
        expect(component.step()).toBe('code');
        expect(service.addJoinedGroup).not.toHaveBeenCalled();
        expect(modalCtrl.dismiss).not.toHaveBeenCalled();
      });
    }

    it('429 mit Retry-After: Restzeit in Minuten als Parameter', async () => {
      await check('K7MX-9P4R', {
        status: 'error', error: httpError(429, 'TOO_MANY_INVITATION_ATTEMPTS', { 'Retry-After': '600' }),
      });

      expect(component.error()).toEqual({ kind: 'too_many', key: 'groups.join.error.too_many_wait', params: { minutes: 10 } });
      expect(text('.error-request')).toBe('groups.join.error.too_many_wait');
    });

    it('Antwort stale (Sitzung gewechselt): kein Schritt 2, keine Meldung', async () => {
      await check('K7MX-9P4R', { status: 'stale' });

      expect(component.step()).toBe('code');
      expect(exists('.error-request')).toBeFalse();
    });
  });

  describe('Schritt 2 – Vorschau (AK2, AK3)', () => {
    beforeEach(() => render());

    it('zeigt genau Name, Admin, Währung mit Symbol und Mitglieder', async () => {
      // Interpolation prüfen: dafür die drei Zeilen übersetzen (TranslateService ohne Loader liefert sonst den Key)
      const translate = TestBed.inject(TranslateService);
      translate.setTranslation('de', { groups: { join: {
        owner: 'Admin: {{name}}', currency: 'Währung: {{currency}}', members: 'Mitglieder: {{count}}',
      } } }, true);
      translate.use('de');
      await toPreview(preview({ currencyCode: 'USD' }));

      expect(component.step()).toBe('preview');
      expect(text('.preview-invited')).toBe('groups.join.invited');
      expect(text('.preview-group-name')).toBe('Urlaub Norwegen');
      expect(el().querySelectorAll('.preview-details li').length).toBe(3);
      // Symbol wie in der Betragsanzeige (currencySymbol, Zahlenformat de)
      expect(Array.from(el().querySelectorAll('.preview-details li')).map(li => li.textContent!.trim()))
        .toEqual(['Admin: Montse', 'Währung: USD ($)', 'Mitglieder: 1']);
      expect(text('.preview-question')).toBe('groups.join.question');
      expect(text('ion-button.btn-cancel')).toBe('groups.join.btn_cancel');
      expect(text('ion-button.btn-join')).toBe('groups.join.btn_join');
      expect(exists('.btn-back')).toBeTrue();
    });

    it('unbekannte Währung: nur der Code', async () => {
      await toPreview(preview({ currencyCode: 'JPY' }));

      expect(component.currencyLabel()).toBe('JPY');
    });

    it('langer Gruppenname mit Emojis bleibt vollständig im DOM', async () => {
      const name = '🏔️ Urlaub Norwegen 2025 – Hütte am Fjord mit allen Freunden und Familien 🎉'.repeat(2);
      await toPreview(preview({ groupName: name }));

      expect(text('.preview-group-name')).toBe(name);
    });

    it('Zurück: Schritt 1 mit unveränderter Eingabe, ohne Request', async () => {
      await check('k7mx-9p4r', { status: 'ok', preview: preview() });

      component.back();
      await update();

      expect(component.step()).toBe('code');
      expect(component.code()).toBe('k7mx-9p4r');
      expect((el().querySelector('ion-input.invitation-code-input') as HTMLIonInputElement).value).toBe('k7mx-9p4r');
      expect(acceptInvitation).not.toHaveBeenCalled();
    });

    it('Abbrechen schließt das Sheet und sendet nichts', async () => {
      await toPreview();

      component.close();

      expect(modalCtrl.dismiss).toHaveBeenCalledOnceWith(undefined, 'cancel', MODAL_ID);
      expect(acceptInvitation).not.toHaveBeenCalled();
      expect(service.addJoinedGroup).not.toHaveBeenCalled();
    });

    it('Beitreten: Request mit dem geprüften Code, Gruppe übernommen, Toast, Schließen mit JOIN_SUCCESS_ROLE', async () => {
      await check('k7mx 9p4r', { status: 'ok', preview: preview() });
      let savingAtDismiss: boolean | undefined;
      modalCtrl.dismiss.and.callFake(async () => {
        savingAtDismiss = saving();
        return true;
      });

      await join({ status: 'ok', group: joined });

      expect(acceptInvitation).toHaveBeenCalledOnceWith('K7MX-9P4R', undefined, { isCurrent: component.isCurrent });
      expect(service.addJoinedGroup).toHaveBeenCalledOnceWith(joined);
      expect(instant).toHaveBeenCalledWith('groups.join.joined', { group: 'Urlaub Norwegen' });
      expect(alerts.showToast).toHaveBeenCalledOnceWith('groups.join.joined');
      expect(modalCtrl.dismiss).toHaveBeenCalledOnceWith(undefined, JOIN_SUCCESS_ROLE, MODAL_ID);
      expect(savingAtDismiss).withContext('saving vor dem Schließen zurückgesetzt').toBeFalse();
    });

    it('während des Beitritts: Buttons gesperrt, Spinner, Doppeltipp ohne zweiten Request, Schließen wirkungslos', async () => {
      await toPreview();
      const respond = pending<InvitationAcceptResult>(acceptInvitation);

      const first = component.join();
      await component.join();
      component.close();
      component.back();
      await update();

      expect(acceptInvitation).toHaveBeenCalledTimes(1);
      expect(saving()).toBeTrue();
      expect(component.step()).toBe('preview');
      expect(modalCtrl.dismiss).not.toHaveBeenCalled();
      expect((el().querySelector('ion-button.btn-join') as HTMLIonButtonElement).disabled).toBeTrue();
      expect((el().querySelector('ion-button.btn-cancel') as HTMLIonButtonElement).disabled).toBeTrue();
      expect(exists('ion-button.btn-join ion-spinner')).toBeTrue();

      respond({ status: 'ok', group: joined });
      await first;
    });

    it('Vorschau alreadyMember (E7): Hinweis, nur „Schließen“, kein Beitreten', async () => {
      await toPreview(preview({ alreadyMember: true }));

      expect(text('.preview-already-member')).toBe('groups.join.already_member');
      expect(exists('ion-button.btn-join')).toBeFalse();
      expect(exists('.preview-question')).toBeFalse();
      expect(text('ion-button.btn-close-preview')).toBe('groups.join.btn_close');

      await component.join();
      expect(acceptInvitation).not.toHaveBeenCalled();
    });
  });

  describe('Fehler beim Beitritt (AK5, AK7)', () => {
    beforeEach(async () => {
      await render();
      await toPreview();
    });

    for (const [label, error, key] of [
      ['404 INVITATION_INVALID', httpError(404, 'INVITATION_INVALID'), 'groups.join.error.invalid'],
      ['410 INVITATION_EXPIRED (widerrufen/abgelaufen)', httpError(410, 'INVITATION_EXPIRED'), 'groups.join.error.expired'],
    ] as const) {
      it(`${label}: zurück zu Schritt 1 mit Meldung, Eingabe bleibt, kein State`, async () => {
        await join({ status: 'error', error });

        expect(component.step()).toBe('code');
        expect(component.code()).toBe('K7MX-9P4R');
        expect(text('.error-request')).toBe(key);
        expect(service.addJoinedGroup).not.toHaveBeenCalled();
        expect(saving()).toBeFalse();
      });
    }

    for (const [label, error, key] of [
      ['offline (Status 0)', httpError(0), 'groups.join.error.offline'],
      ['500', httpError(500), 'groups.join.error.join_failed'],
      ['429', httpError(429, 'TOO_MANY_INVITATION_ATTEMPTS'), 'groups.join.error.too_many'],
    ] as const) {
      it(`${label}: Schritt 2 bleibt mit Meldung, Beitreten erneut möglich, kein State, Sheet offen`, async () => {
        await join({ status: 'error', error });

        expect(component.step()).toBe('preview');
        expect(text('.error-request')).toBe(key);
        expect((el().querySelector('ion-button.btn-join') as HTMLIonButtonElement).disabled).toBeFalse();
        expect(service.addJoinedGroup).not.toHaveBeenCalled();
        expect(alerts.showToast).not.toHaveBeenCalled();
        expect(modalCtrl.dismiss).not.toHaveBeenCalled();
      });
    }

    it('403 MEMBER_ALREADY_EXISTS: Hinweis, kein Beitreten-Button, kein Abgleich ohne vorherigen unbekannten Ausgang', async () => {
      await join({ status: 'error', error: httpError(403, 'MEMBER_ALREADY_EXISTS') });

      expect(text('.preview-already-member')).toBe('groups.join.already_member');
      expect(exists('ion-button.btn-join')).toBeFalse();
      expect(service.reloadAfterConfirmedJoin).not.toHaveBeenCalled();
    });

    it('Antwort stale: nichts übernommen, kein Toast, Sheet bleibt', async () => {
      await join({ status: 'stale' });

      expect(service.addJoinedGroup).not.toHaveBeenCalled();
      expect(alerts.showToast).not.toHaveBeenCalled();
      expect(saving()).toBeFalse();
    });
  });

  // Codex-Plan-Review F-004: Ausgang unbekannt (Status 0/5xx), der nächste Versuch liefert „bereits Mitglied“
  describe('unbekannter Ausgang', () => {
    beforeEach(() => render());

    for (const [label, first] of [['Status 0', httpError(0)], ['Status 503', httpError(503)]] as const) {
      it(`${label}, dann 403 für denselben Code: Seitenleiste und Übersicht still nachladen, Hinweis`, async () => {
        await toPreview();
        await join({ status: 'error', error: first });
        await join({ status: 'error', error: httpError(403, 'MEMBER_ALREADY_EXISTS') });

        expect(service.reloadAfterConfirmedJoin).toHaveBeenCalledTimes(1);
        expect(text('.preview-already-member')).toBe('groups.join.already_member');
      });
    }

    it('nach Zurück und anderem Code: kein Abgleich', async () => {
      await toPreview();
      await join({ status: 'error', error: httpError(0) });
      component.back();
      await check('ABCD-EFGH', { status: 'ok', preview: preview() });
      await join({ status: 'error', error: httpError(403, 'MEMBER_ALREADY_EXISTS') });

      expect(service.reloadAfterConfirmedJoin).not.toHaveBeenCalled();
    });

    it('anderes Ergebnis dazwischen (500 → 429 → 403): kein Abgleich', async () => {
      await toPreview();
      await join({ status: 'error', error: httpError(500) });
      await join({ status: 'error', error: httpError(429) });
      await join({ status: 'error', error: httpError(403, 'MEMBER_ALREADY_EXISTS') });

      expect(service.reloadAfterConfirmedJoin).not.toHaveBeenCalled();
    });

    it('Kontext inzwischen ungültig: Sheet geschlossen, kein Abgleich', async () => {
      await toPreview();
      await join({ status: 'error', error: httpError(0) });
      const respond = pending<InvitationAcceptResult>(acceptInvitation);
      const second = component.join();
      service.session.update(v => v + 1);
      fixture.detectChanges();
      respond({ status: 'error', error: httpError(403, 'MEMBER_ALREADY_EXISTS') });
      await second;

      expect(service.reloadAfterConfirmedJoin).not.toHaveBeenCalled();
    });
  });

  describe('Kontext und überholte Antworten (N2, AK6)', () => {
    beforeEach(() => render());

    it('Sitzungswechsel bei offenem Sheet schließt es mit JOIN_CONTEXT_LOST_ROLE', () => {
      service.session.update(v => v + 1);
      fixture.detectChanges();

      expect(modalCtrl.dismiss).toHaveBeenCalledOnceWith(undefined, JOIN_CONTEXT_LOST_ROLE, MODAL_ID);
    });

    it('keine Gruppen mehr (Onboarding) schließt es', () => {
      service.hasNoGroups.set(true);
      fixture.detectChanges();

      expect(modalCtrl.dismiss).toHaveBeenCalledOnceWith(undefined, JOIN_CONTEXT_LOST_ROLE, MODAL_ID);
    });

    // Regression Codex-Implementierungsreview F-002: Der Service hat bei gültigem Kontext mit `ok` aufgelöst, die Sitzung
    // endet vor der Fortsetzung im Sheet, der Kontext-Effect ist noch nicht gelaufen (kein detectChanges)
    describe('Sitzungswechsel zwischen Antwort und Fortsetzung, vor dem Kontext-Effect', () => {
      it('Beitritt: Gruppe weder übernommen noch gespeichert, kein Toast, kein Erfolgs-Schließen', async () => {
        await toPreview();
        const respond = pending<InvitationAcceptResult>(acceptInvitation);
        const joining = component.join();

        respond({ status: 'ok', group: joined });
        service.session.update(v => v + 1);
        await joining;

        expect(service.addJoinedGroup).not.toHaveBeenCalled();
        expect(alerts.showToast).not.toHaveBeenCalled();
        expect(modalCtrl.dismiss).not.toHaveBeenCalledWith(undefined, JOIN_SUCCESS_ROLE, MODAL_ID);
        expect(saving()).toBeFalse();
      });

      it('Beitritt mit „bereits Mitglied“ nach unbekanntem Ausgang: kein Nachladen', async () => {
        await toPreview();
        await join({ status: 'error', error: httpError(0) });
        const respond = pending<InvitationAcceptResult>(acceptInvitation);
        const joining = component.join();

        respond({ status: 'error', error: httpError(403, 'MEMBER_ALREADY_EXISTS') });
        service.session.update(v => v + 1);
        await joining;

        expect(service.reloadAfterConfirmedJoin).not.toHaveBeenCalled();
      });

      it('Vorschau: bleibt bei der Codeeingabe, keine Vorschau übernommen', async () => {
        type('K7MX-9P4R');
        const respond = pending<InvitationPreviewResult>(previewInvitation);
        const checking = component.checkCode();

        respond({ status: 'ok', preview: preview() });
        service.session.update(v => v + 1);
        await checking;

        expect(component.step()).toBe('code');
        expect(component.preview()).toBeNull();
        expect(component.checking()).toBeFalse();
      });
    });

    it('Logout während des Beitritts: schließt sofort, spätere Antwort ohne State und Toast', async () => {
      await toPreview();
      const respond = pending<InvitationAcceptResult>(acceptInvitation);

      const joining = component.join();
      expect(saving()).toBeTrue();
      service.session.update(v => v + 1);
      fixture.detectChanges();
      expect(modalCtrl.dismiss).toHaveBeenCalledOnceWith(undefined, JOIN_CONTEXT_LOST_ROLE, MODAL_ID);

      respond({ status: 'ok', group: joined });
      await joining;

      expect(service.addJoinedGroup).not.toHaveBeenCalled();
      expect(alerts.showToast).not.toHaveBeenCalled();
      expect(modalCtrl.dismiss).toHaveBeenCalledTimes(1);
    });

    it('Vorschau-Antwort nach Zurück wird verworfen', async () => {
      type('K7MX-9P4R');
      const respond = pending<InvitationPreviewResult>(previewInvitation);
      const checking = component.checkCode();

      component.back();
      respond({ status: 'ok', preview: preview() });
      await checking;

      expect(component.step()).toBe('code');
      expect(component.preview()).toBeNull();
    });

    it('Vorschau-Antwort nach neuer Eingabe und neuer Vorschau wird verworfen; die neue gilt', async () => {
      type('K7MX-9P4R');
      const respondOld = pending<InvitationPreviewResult>(previewInvitation);
      const old = component.checkCode();

      type('ABCD-EFGH');
      const respondNew = pending<InvitationPreviewResult>(previewInvitation);
      const fresh = component.checkCode();
      respondOld({ status: 'ok', preview: preview({ groupName: 'Alt' }) });
      await old;
      expect(component.step()).withContext('alte Antwort ohne Wirkung').toBe('code');

      respondNew({ status: 'ok', preview: preview({ groupName: 'Neu' }) });
      await fresh;
      expect(component.preview()!.groupName).toBe('Neu');
      expect(previewInvitation.calls.allArgs().map(args => args[0])).toEqual(['K7MX-9P4R', 'ABCD-EFGH']);
    });

    it('Antworten nach dem Schließen des Sheets bewirken nichts', async () => {
      await toPreview();
      const respond = pending<InvitationAcceptResult>(acceptInvitation);
      const joining = component.join();

      fixture.destroy();
      respond({ status: 'ok', group: joined });
      await joining;

      expect(service.addJoinedGroup).not.toHaveBeenCalled();
      expect(alerts.showToast).not.toHaveBeenCalled();
      expect(modalCtrl.dismiss).not.toHaveBeenCalled();
    });
  });

  // Plan Phase 4 (N4): schmaler Screen, langer Gruppenname mit Emojis
  // DIV-135 (T25, AK 3–5): Beginn, Rückwirkung, Konflikt, Bestätigung, 409 → neue Vorschau, ungültige Einladung
  describe('Beginn der Kostenbeteiligung (DIV-135)', () => {
    /** Heute als UTC-Tag der Geräteuhr – wie der Flow ihn berechnet (keine gemockte Uhr: ionicReady braucht Timer). */
    const today = utcToday();
    const retroactive = (overrides: Partial<GroupInvitationPreviewDto> = {}) =>
      preview({ costShareStart: '2020-10-01', confirmationRequired: true, startResult: 'FIXED_DATE', ...overrides });
    const conflict = () => preview({
      costShareStart: today, confirmationRequired: true, startResult: 'CONFLICT_EARLIER_MEMBERSHIP',
      requestedCostShareStart: '2020-10-01', previousMembershipEnd: '2020-11-30',
    });
    const lines = () => Array.from(el().querySelectorAll('.preview-details li')).map(li => li.textContent!.trim());

    beforeEach(async () => {
      const translate = TestBed.inject(TranslateService);
      translate.setTranslation('de', de);
      translate.use('de');
      await render();
    });

    it('rückwirkender fester Tag: Beginn als dd.MM.yyyy, Hinweis ohne Zahlen, Button nennt den Tag', async () => {
      await toPreview(retroactive());

      expect(lines()[3]).toBe('Kostenbeteiligung ab 01.10.2020');
      expect(text('.start-retroactive')).toBe(de.groups.join.retroactive_hint);
      expect(exists('.start-conflict')).toBeFalse();
      expect(text('ion-button.btn-join')).toBe('Ab 01.10.2020 beitreten');
      // keine Finanzdaten: nur Admin, Währung, Mitglieder, Beginn
      expect(el().querySelectorAll('.preview-details li').length).toBe(4);
    });

    it('fester Tag heute: „ab heute“, kein Rückwirkungs-Hinweis', async () => {
      await toPreview(retroactive({ costShareStart: today }));

      expect(lines()[3]).toBe(`Kostenbeteiligung ab heute (${formatDisplayDate(today)})`);
      expect(exists('.start-retroactive')).toBeFalse();
      expect(text('ion-button.btn-join')).toBe('Ab heute beitreten');
    });

    it('Erstbeitritt ab Beitritt: „ab heute“, Button unverändert „Beitreten“', async () => {
      await toPreview(preview({ costShareStart: today, confirmationRequired: false, startResult: 'JOIN_DATE' }));

      expect(lines()[3]).toBe(`Kostenbeteiligung ab heute (${formatDisplayDate(today)})`);
      expect(text('ion-button.btn-join')).toBe('Beitreten');
    });

    it('Konflikt: Grund mit beiden Tagen, Alternative „ab heute“ zur Bestätigung', async () => {
      instant.calls.reset();
      await toPreview(conflict());

      expect(text('.start-conflict')).toBe(
        'Diese Einladung gilt ab 01.10.2020. Deine letzte Mitgliedschaft in dieser Gruppe endete am 30.11.2020. '
        + 'Du kannst deshalb nur ab heute beitreten.');
      expect(text('ion-button.btn-join')).toBe('Ab heute beitreten');

      acceptInvitation.and.resolveTo({ status: 'ok', group: joined });
      await component.join();
      expect(acceptInvitation).toHaveBeenCalledOnceWith('K7MX-9P4R', today, { isCurrent: component.isCurrent });
    });

    // D5: akzeptierte Abweichung vom wörtlichen AK 3
    it('bereits Mitglied: Hinweis ohne Beginn, ohne Rückwirkungs-Hinweis, kein Beitreten', async () => {
      await toPreview(preview({ alreadyMember: true, costShareStart: null, startResult: null }));

      expect(exists('.detail-start')).toBeFalse();
      expect(exists('.start-retroactive')).toBeFalse();
      expect(exists('ion-button.btn-join')).toBeFalse();
      expect(text('.preview-already-member')).toBe(de.groups.join.already_member);
    });

    it('start_invalid beim Beitritt: Meldung, kein Beginn, kein Beitreten, nur „Schließen“', async () => {
      await toPreview(retroactive());

      await join({ status: 'error', error: httpError(409, 'INVITATION_START_INVALID') });

      expect(text('.error-request')).toBe(de.groups.join.error.start_invalid);
      expect(exists('ion-button.btn-join')).toBeFalse();
      expect(exists('.detail-start')).toBeFalse();
      expect(exists('.preview-question')).toBeFalse();
      expect(exists('ion-button.btn-close-preview')).toBeTrue();
    });

    it('409 start_changed, Neuladen scheitert: „Vorschau erneut laden“ statt Beitreten; danach neue Vorschau mit neuem Beginn', async () => {
      await toPreview(retroactive());
      previewInvitation.and.resolveTo({ status: 'error', error: httpError(0) });

      await join({ status: 'error', error: httpError(409, 'INVITATION_START_CONFIRMATION_REQUIRED') });

      expect(exists('ion-button.btn-join')).toBeFalse();
      expect(text('ion-button.btn-reload-preview')).toBe('Vorschau erneut laden');
      expect(text('.error-request')).toBe(de.groups.join.error.offline);

      previewInvitation.and.resolveTo({ status: 'ok', preview: conflict() });
      await component.reloadPreview();
      await update();

      expect(exists('ion-button.btn-reload-preview')).toBeFalse();
      expect(text('ion-button.btn-join')).toBe('Ab heute beitreten');
      expect(text('.error-request')).toBe(de.groups.join.error.start_changed);
      expect(acceptInvitation).toHaveBeenCalledTimes(1);
    });
  });

  describe('Layout bei 320 px', () => {
    const WIDTH = 320;
    const longName = '🏔️ Urlaub Norwegen 2025 – Hütte am Fjord mit allen Freunden und Familien 🎉 '.repeat(3).trim();

    async function renderSized() {
      await render();
      Object.assign(el().style, { position: 'fixed', top: '0', left: '0', width: `${WIDTH}px` });
      await update();
      await new Promise(requestAnimationFrame);
    }

    /** Sichtbar und horizontal im Sheet; `fixed` (Kopf, Footer) zusätzlich vertikal im Viewport. */
    const inside = (selector: string, fixed = true) => {
      const box = (el().querySelector(selector) as HTMLElement).getBoundingClientRect();
      expect(box.width).withContext(`${selector} sichtbar`).toBeGreaterThan(0);
      expect(box.left).withContext(`${selector} links`).toBeGreaterThanOrEqual(-0.5);
      expect(box.right).withContext(`${selector} rechts`).toBeLessThanOrEqual(WIDTH + 0.5);
      if (fixed) {
        expect(box.top).withContext(`${selector} oben im Viewport`).toBeGreaterThanOrEqual(-0.5);
        expect(box.bottom).withContext(`${selector} unten im Viewport`).toBeLessThanOrEqual(window.innerHeight + 0.5);
      }
      return box;
    };

    it('Schritt 1: Feld und „Einladung prüfen“ vollständig sichtbar, kein horizontaler Überlauf', async () => {
      await renderSized();

      expect(el().scrollWidth).toBeLessThanOrEqual(WIDTH);
      inside('ion-input.invitation-code-input');
      expect(inside('ion-button.btn-check').height).withContext('Tippfläche').toBeGreaterThanOrEqual(36);
      inside('ion-button.btn-close');
    });

    it('Schritt 2: langer Name mit Emojis bricht um (voll im DOM), Abbrechen und Beitreten sichtbar', async () => {
      await renderSized();
      await toPreview(preview({ groupName: longName }));
      await new Promise(requestAnimationFrame);

      expect(el().scrollWidth).toBeLessThanOrEqual(WIDTH);
      expect(text('.preview-group-name')).toBe(longName);
      // Name und Details liegen im scrollenden Mittelteil; Kopf und Footer bleiben im Bild
      const name = inside('.preview-group-name', false);
      const lineHeight = parseFloat(getComputedStyle(el().querySelector('.preview-group-name')!).lineHeight) || 24;
      expect(name.height).withContext('bricht um').toBeGreaterThan(lineHeight * 1.5);
      inside('.preview-details', false);
      const body = el().querySelector('.preview-body') as HTMLElement;
      expect(body.scrollHeight).withContext('Mittelteil scrollt').toBeGreaterThan(body.clientHeight);
      for (const selector of ['.btn-back', '.btn-close', 'ion-button.btn-cancel', 'ion-button.btn-join']) {
        inside(selector);
      }
    });
  });
});
