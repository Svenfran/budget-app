import { HttpErrorResponse } from '@angular/common/http';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ReactiveFormsModule } from '@angular/forms';
import { IonicModule, MenuController } from '@ionic/angular';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { GroupJoinCodeFieldComponent } from 'src/app/components/group-join-sheet/group-join-code-field.component';
import { GroupJoinPreviewComponent } from 'src/app/components/group-join-sheet/group-join-preview.component';
import { GroupInvitationPreviewDto } from 'src/app/groupoverview/model/group-invitation-preview-dto';
import { JoinedGroupDto } from 'src/app/groupoverview/model/joined-group-dto';
import { AlertService } from 'src/app/service/alert.service';
import {
  GroupInvitationService, InvitationAcceptResult, InvitationPreviewResult,
} from 'src/app/service/group-invitation.service';
import { AddGroupResult, GroupService } from 'src/app/service/group.service';
import { ionicReady } from 'src/testing/ionic-ready';
import { alertServiceSpy, provideServiceTesting } from 'src/testing/test-providers';
import { AFTER_CREATE_URL, OnboardingStartPage } from './onboarding-start.page';

/** Promise, das der Test selbst auflöst. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(res => resolve = res);
  return { promise, resolve };
}

const httpError = (status: number, code?: string) => new HttpErrorResponse({
  status,
  error: code ? { code, message: 'egal' } : status === 0 ? new ProgressEvent('error') : null,
});

// DIV-114: Ersteinrichtung – Auswahl, Vorbelegung, Bearbeitung, Validierung, Doppelauslösung, Fehler und Erfolg.
// TranslateService ohne Loader: instant() liefert den Schlüssel, Vorschlagsnamen sind daher die default_name-Schlüssel.
describe('OnboardingStartPage (DIV-114, DIV-128)', () => {
  let fixture: ComponentFixture<OnboardingStartPage>;
  let page: OnboardingStartPage;
  let groupService: {
    addGroup: jasmine.Spy;
    leaveNoGroupsState: jasmine.Spy;
    getGroupsForSideNav: jasmine.Spy;
    sessionGuard: jasmine.Spy;
    addJoinedGroup: jasmine.Spy;
    reloadAfterConfirmedJoin: jasmine.Spy;
  };
  let invitations: { previewInvitation: jasmine.Spy; acceptInvitation: jasmine.Spy };
  let alerts: jasmine.SpyObj<AlertService>;
  let sessionCurrent: boolean;

  const suggestion = (key: string) => `onboarding.start.use_cases.${key}.default_name`;
  const el = (): HTMLElement => fixture.nativeElement;
  const createButton = () => el().querySelector('ion-button.btn-create') as HTMLIonButtonElement;

  /** addGroup bleibt offen, bis der Test das Ergebnis liefert. */
  function holdAddGroup(): (result: AddGroupResult) => void {
    let settle!: (result: AddGroupResult) => void;
    groupService.addGroup.and.returnValue(new Promise<AddGroupResult>(resolve => settle = resolve));
    return result => settle(result);
  }

  beforeEach(() => {
    sessionCurrent = true;
    groupService = {
      addGroup: jasmine.createSpy('addGroup').and.resolveTo('ok'),
      leaveNoGroupsState: jasmine.createSpy('leaveNoGroupsState').and.resolveTo(true),
      getGroupsForSideNav: jasmine.createSpy('getGroupsForSideNav'),
      sessionGuard: jasmine.createSpy('sessionGuard').and.callFake(() => () => sessionCurrent),
      addJoinedGroup: jasmine.createSpy('addJoinedGroup'),
      reloadAfterConfirmedJoin: jasmine.createSpy('reloadAfterConfirmedJoin'),
    };
    invitations = {
      previewInvitation: jasmine.createSpy('previewInvitation'),
      acceptInvitation: jasmine.createSpy('acceptInvitation'),
    };
    alerts = alertServiceSpy();
    TestBed.configureTestingModule({
      declarations: [OnboardingStartPage],
      imports: [
        IonicModule.forRoot(), TranslateModule, ReactiveFormsModule, GroupJoinCodeFieldComponent, GroupJoinPreviewComponent,
      ],
      providers: [
        ...provideServiceTesting(),
        { provide: GroupService, useValue: groupService },
        { provide: GroupInvitationService, useValue: invitations },
        { provide: AlertService, useValue: alerts },
        { provide: MenuController, useValue: jasmine.createSpyObj('MenuController', ['enable']) },
      ],
    });
    fixture = TestBed.createComponent(OnboardingStartPage);
    page = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('ohne Header und Footer; das Profil (Logout, Konto löschen) ist als beschriftetes Icon oben erreichbar', () => {
    const profile = el().querySelector('ion-button.btn-profile')!;

    expect(el().querySelector('ion-header')).toBeNull();
    expect(el().querySelector('ion-footer')).toBeNull();
    expect(profile.getAttribute('aria-label')).toBe('onboarding.start.profile');
    expect(profile.getAttribute('routerLink') ?? profile.getAttribute('ng-reflect-router-link')).toBe('/userprofile');
  });

  it('zeigt drei Anwendungsfälle und „Gruppe beitreten“, Haushalt ist vorausgewählt und als Name vorbelegt, Währung EUR', () => {
    expect(el().querySelectorAll('.use-case-card').length).toBe(4);
    expect(page.selected()).toBe('household');
    expect(el().querySelector('.use-case-card.selected .use-case-title')!.textContent!.trim())
      .toBe('onboarding.start.use_cases.household.title');
    expect(page.form.getRawValue()).toEqual({ name: suggestion('household'), currencyCode: 'EUR' });
  });

  it('Auswahl einer anderen Karte setzt deren Vorschlag als Namen', () => {
    page.select('travel');
    fixture.detectChanges();

    expect(page.selected()).toBe('travel');
    expect(page.name.value).toBe(suggestion('travel'));
    expect(el().querySelector('.use-case-card.selected .use-case-title')!.textContent!.trim())
      .toBe('onboarding.start.use_cases.travel.title');
  });

  it('ein selbst eingegebener Name bleibt beim Kartenwechsel erhalten', () => {
    page.name.setValue('WG Lindenstraße');
    page.name.markAsDirty();

    page.select('own');

    expect(page.selected()).toBe('own');
    expect(page.name.value).toBe('WG Lindenstraße');
  });

  it('ein unberührter Vorschlag wird beim erneuten Betreten neu gesetzt, eine Eingabe nicht', () => {
    page.name.setValue('');
    page.ionViewWillEnter();
    expect(page.name.value).toBe(suggestion('household'));

    page.name.setValue('Eigene WG');
    page.name.markAsDirty();
    page.ionViewWillEnter();
    expect(page.name.value).toBe('Eigene WG');
  });

  it('leerer Name: Button deaktiviert, kein Request, Feldfehler sichtbar', async () => {
    page.name.setValue('   ');
    fixture.detectChanges();
    expect(createButton().disabled).toBeTrue();

    await page.onSubmit();
    fixture.detectChanges();

    expect(groupService.addGroup).not.toHaveBeenCalled();
    expect(el().querySelector('.error-name')!.textContent!.trim()).toBe('groups.form_sheet.name_required');
  });

  it('zu langer Name (> 200 Zeichen): Button deaktiviert, kein Request', async () => {
    page.name.setValue('x'.repeat(201));
    fixture.detectChanges();
    expect(createButton().disabled).toBeTrue();

    await page.onSubmit();

    expect(groupService.addGroup).not.toHaveBeenCalled();
  });

  it('sendet Name und gewählte Währung, auch nach einem Kartenwechsel', async () => {
    page.form.controls.currencyCode.setValue('CHF');
    page.select('travel');

    await page.onSubmit();

    expect(groupService.addGroup).toHaveBeenCalledOnceWith(
      jasmine.objectContaining({ name: suggestion('travel'), currencyCode: 'CHF' }));
  });

  it('zeigt während der Anlage einen Ladezustand und sperrt eine zweite Auslösung', async () => {
    const settle = holdAddGroup();

    const first = page.onSubmit();
    fixture.detectChanges();
    expect(page.saving()).toBeTrue();
    expect(createButton().disabled).toBeTrue();
    expect(el().querySelector('ion-button.btn-create ion-spinner')).not.toBeNull();
    expect(page.form.disabled).toBeTrue();

    await page.onSubmit();
    page.select('travel');
    settle('ok');
    await first;

    expect(groupService.addGroup).toHaveBeenCalledTimes(1);
    expect(page.selected()).withContext('Kartenwechsel während der Anlage').toBe('household');
  });

  it('Erfolg: verlässt die Ersteinrichtung direkt in die Ausgabenliste, ohne Abgleich', async () => {
    await page.onSubmit();

    expect(groupService.leaveNoGroupsState).toHaveBeenCalledOnceWith(AFTER_CREATE_URL);
    expect(AFTER_CREATE_URL).toBe('/domains/tabs/cartlist');
    expect(groupService.getGroupsForSideNav).not.toHaveBeenCalled();
  });

  // Codex-Implementierungsreview F-002: Erfolg entsperrte schon vor dem Seitenwechsel, ein zweiter Tipp legte eine weitere Gruppe an
  it('Erfolg: bleibt gesperrt, solange die Navigation läuft – ein zweiter Tipp legt keine weitere Gruppe an', async () => {
    let finishNavigation!: (navigated: boolean) => void;
    groupService.leaveNoGroupsState.and.returnValue(new Promise<boolean>(resolve => finishNavigation = resolve));

    const done = page.onSubmit();
    await new Promise(resolve => setTimeout(resolve));
    fixture.detectChanges();

    expect(groupService.leaveNoGroupsState).toHaveBeenCalledOnceWith(AFTER_CREATE_URL);
    expect(page.saving()).withContext('während der Navigation').toBeTrue();
    expect(page.form.disabled).toBeTrue();
    expect(createButton().disabled).toBeTrue();

    await page.onSubmit();
    expect(groupService.addGroup).toHaveBeenCalledTimes(1);

    finishNavigation(true);
    await done;
    expect(page.saving()).withContext('nach dem Seitenwechsel').toBeTrue();
    expect(groupService.addGroup).toHaveBeenCalledTimes(1);
  });

  it('Erfolg, aber Navigation gescheitert: Seite wird wieder bedienbar', async () => {
    groupService.leaveNoGroupsState.and.resolveTo(false);

    await page.onSubmit();

    expect(page.saving()).toBeFalse();
    expect(page.form.enabled).toBeTrue();
  });

  it('Fehler: bleibt mit den Eingaben, gleicht still ab und erlaubt einen erneuten Versuch', async () => {
    groupService.addGroup.and.resolveTo('error');
    page.name.setValue('Unsere Reise');
    page.form.controls.currencyCode.setValue('USD');

    await page.onSubmit();

    expect(groupService.leaveNoGroupsState).not.toHaveBeenCalled();
    expect(page.form.getRawValue()).toEqual({ name: 'Unsere Reise', currencyCode: 'USD' });
    expect(page.form.enabled).toBeTrue();
    expect(page.saving()).toBeFalse();
    expect(groupService.getGroupsForSideNav).toHaveBeenCalledOnceWith(jasmine.objectContaining({ silent: true }));

    groupService.addGroup.and.resolveTo('ok');
    await page.onSubmit();

    expect(groupService.addGroup).toHaveBeenCalledTimes(2);
    expect(groupService.leaveNoGroupsState).toHaveBeenCalledOnceWith(AFTER_CREATE_URL);
  });

  it('Antwort nach Logout (stale): weder Navigation noch Abgleich', async () => {
    groupService.addGroup.and.resolveTo('stale');

    await page.onSubmit();

    expect(groupService.leaveNoGroupsState).not.toHaveBeenCalled();
    expect(groupService.getGroupsForSideNav).not.toHaveBeenCalled();
    expect(page.saving()).toBeFalse();
  });

  it('Sitzungswechsel während der Anlage: auch ein ok führt nicht weiter', async () => {
    const settle = holdAddGroup();

    const done = page.onSubmit();
    sessionCurrent = false;
    settle('ok');
    await done;

    expect(groupService.leaveNoGroupsState).not.toHaveBeenCalled();
    expect(groupService.getGroupsForSideNav).not.toHaveBeenCalled();
  });

  // DIV-128: vierte Option „Gruppe beitreten“ – Ablauf über den gemeinsamen GroupJoinFlow, inline in der Ersteinrichtung
  describe('Gruppe beitreten (DIV-128)', () => {
    const preview = (overrides: Partial<GroupInvitationPreviewDto> = {}): GroupInvitationPreviewDto => ({
      groupName: 'Urlaub Norwegen', ownerName: 'Montse', currencyCode: 'NOK', memberCount: 3,
      expiresAt: '2025-06-22T10:00:00Z', alreadyMember: false, ...overrides,
    });
    const joined: JoinedGroupDto = {
      id: 77, name: 'Urlaub Norwegen', dateCreated: new Date('2025-06-01T00:00:00Z'), currencyCode: 'NOK',
      userDto: { id: 5, userName: 'Montse' },
    };
    const text = (selector: string) => el().querySelector(selector)?.textContent?.trim() ?? null;
    const exists = (selector: string) => el().querySelector(selector) !== null;
    const button = (selector: string) => el().querySelector(`ion-button.${selector}`) as HTMLIonButtonElement;
    let instant: jasmine.Spy;

    async function update() {
      fixture.detectChanges();
      await ionicReady(el());
    }

    async function selectJoin() {
      page.select('join');
      await update();
    }

    async function check(value: string, result: InvitationPreviewResult) {
      page.joinFlow().onCodeInput(value);
      invitations.previewInvitation.and.resolveTo(result);
      await page.joinFlow().checkCode();
      await update();
    }

    async function toPreview(dto = preview()) {
      await check('k7mx 9p4r', { status: 'ok', preview: dto });
    }

    /** acceptInvitation bleibt offen, bis der Test das Ergebnis liefert. */
    function holdAccept(): (result: InvitationAcceptResult) => void {
      const d = deferred<InvitationAcceptResult>();
      invitations.acceptInvitation.and.returnValue(d.promise);
      return d.resolve;
    }

    beforeEach(async () => {
      instant = spyOn(TestBed.inject(TranslateService), 'instant').and.callThrough();
      await selectJoin();
    });

    it('vierte Karte mit Beitritts-Icon, Titel und Beschreibung, auswählbar (AK2)', () => {
      const card = el().querySelector('.use-case-card.join-card')!;

      expect(card.querySelector('ion-icon')!.getAttribute('name')).toBe('enter-outline');
      expect(card.querySelector('.use-case-title')!.textContent!.trim()).toBe('onboarding.start.join.title');
      expect(card.querySelector('.use-case-description')!.textContent!.trim()).toBe('onboarding.start.join.description');
      expect(card.classList).toContain('selected');
      expect(page.selected()).toBe('join');
    });

    it('blendet Name, Währung und „Gruppe erstellen“ aus; zeigt Hinweis, Codefeld und „Einladung prüfen“ (AK3)', () => {
      expect(exists('.group-name-input')).toBeFalse();
      expect(exists('.currency-select')).toBeFalse();
      expect(exists('ion-button.btn-create')).toBeFalse();

      expect(text('.join-intro')).toBe('groups.join.intro');
      expect(exists('ion-input.invitation-code-input')).toBeTrue();
      expect(text('ion-button.btn-check')).toBe('groups.join.btn_check');
      expect(text('.onboarding-subtitle')).toBe('onboarding.start.subtitle');
    });

    it('formal ungültiger Code: Feldfehler, kein Request (AK4)', async () => {
      page.joinFlow().onCodeInput('K7MX-9P4');
      await page.joinFlow().checkCode();
      await update();

      expect(invitations.previewInvitation).not.toHaveBeenCalled();
      expect(text('.error-format')).toBe('groups.join.error.format');
    });

    it('gültiger Code wird normalisiert gesendet; Vorschau zeigt Name, Admin, Währung, Mitglieder (AK4)', async () => {
      await toPreview();

      expect(invitations.previewInvitation).toHaveBeenCalledOnceWith('K7MX-9P4R', jasmine.anything());
      expect(text('.preview-group-name')).toBe('Urlaub Norwegen');
      expect(exists('.detail-owner')).toBeTrue();
      expect(exists('.detail-currency')).toBeTrue();
      expect(exists('.detail-members')).toBeTrue();
      expect(text('ion-button.btn-join')).toBe('onboarding.start.join.submit');
      expect(invitations.acceptInvitation).not.toHaveBeenCalled();
    });

    it('„Gruppe beitreten“: Gruppe übernommen, Toast, Ausgabenliste; keine eigene Gruppe angelegt (AK4, AK6)', async () => {
      await toPreview();
      invitations.acceptInvitation.and.resolveTo({ status: 'ok', group: joined });

      await page.joinFlow().join();

      expect(invitations.acceptInvitation).toHaveBeenCalledOnceWith('K7MX-9P4R', jasmine.anything());
      expect(groupService.addJoinedGroup).toHaveBeenCalledOnceWith(joined);
      expect(instant).toHaveBeenCalledWith('groups.join.joined', { group: 'Urlaub Norwegen' });
      expect(alerts.showToast).toHaveBeenCalledOnceWith('groups.join.joined');
      expect(groupService.leaveNoGroupsState).toHaveBeenCalledOnceWith(AFTER_CREATE_URL);
      expect(groupService.addGroup).not.toHaveBeenCalled();
    });

    it('während des Beitritts: Spinner, Karten und Buttons gesperrt, Doppeltipp ohne zweiten Request (AK8)', async () => {
      await toPreview();
      const settle = holdAccept();

      const first = page.joinFlow().join();
      await update();
      expect(page.saving()).toBeTrue();
      expect(button('btn-join').disabled).toBeTrue();
      expect(button('btn-cancel').disabled).toBeTrue();
      expect(el().querySelector('ion-button.btn-join ion-spinner')).not.toBeNull();
      expect((el().querySelector('.use-case-card') as HTMLIonItemElement).disabled).toBeTrue();

      await page.joinFlow().join();
      page.select('own');
      settle({ status: 'ok', group: joined });
      await first;

      expect(invitations.acceptInvitation).toHaveBeenCalledTimes(1);
      expect(page.selected()).withContext('Kartenwechsel während des Beitritts').toBe('join');
    });

    it('Erfolg: bleibt bis zum Navigationsergebnis gesperrt; gescheiterte Navigation entsperrt (AK8)', async () => {
      await toPreview();
      const navigation = deferred<boolean>();
      groupService.leaveNoGroupsState.and.returnValue(navigation.promise);
      invitations.acceptInvitation.and.resolveTo({ status: 'ok', group: joined });

      const done = page.joinFlow().join();
      await new Promise(resolve => setTimeout(resolve));
      expect(page.saving()).withContext('während der Navigation').toBeTrue();

      navigation.resolve(false);
      await done;
      expect(page.saving()).withContext('Navigation gescheitert').toBeFalse();
    });

    it('Abbrechen in der Vorschau: zurück zur Codeeingabe, Code bleibt, kein Request, kein State (AK7)', async () => {
      await toPreview();

      button('btn-cancel').click();
      await update();

      expect(page.joinFlow().step()).toBe('code');
      expect(page.joinFlow().code()).toBe('k7mx 9p4r');
      expect(invitations.acceptInvitation).not.toHaveBeenCalled();
      expect(groupService.addJoinedGroup).not.toHaveBeenCalled();
      expect(groupService.leaveNoGroupsState).not.toHaveBeenCalled();
    });

    const previewFailures: [string, HttpErrorResponse, string][] = [
      ['ungültig (404)', httpError(404, 'INVITATION_INVALID'), 'groups.join.error.invalid'],
      ['abgelaufen/widerrufen (410)', httpError(410, 'INVITATION_EXPIRED'), 'groups.join.error.expired'],
      ['offline', httpError(0), 'groups.join.error.offline'],
      ['Serverfehler', httpError(500), 'groups.join.error.preview_failed'],
      ['zu viele Versuche (429)', httpError(429), 'groups.join.error.too_many'],
    ];
    previewFailures.forEach(([label, error, key]) => {
      it(`Vorschau-Fehler ${label}: bleibt in der Ersteinrichtung mit Meldung, kein State (AK7)`, async () => {
        await check('K7MX-9P4R', { status: 'error', error });

        expect(text('.error-request')).toBe(key);
        expect(page.joinFlow().step()).toBe('code');
        expect(groupService.addJoinedGroup).not.toHaveBeenCalled();
        expect(groupService.leaveNoGroupsState).not.toHaveBeenCalled();
      });
    });

    const joinFailures: [string, HttpErrorResponse, string, string][] = [
      ['ungültig (404)', httpError(404, 'INVITATION_INVALID'), 'groups.join.error.invalid', 'code'],
      ['abgelaufen/widerrufen (410)', httpError(410, 'INVITATION_EXPIRED'), 'groups.join.error.expired', 'code'],
      ['offline', httpError(0), 'groups.join.error.offline', 'preview'],
      ['Serverfehler', httpError(500), 'groups.join.error.join_failed', 'preview'],
    ];
    joinFailures.forEach(([label, error, key, step]) => {
      it(`Beitritts-Fehler ${label}: bleibt in der Ersteinrichtung mit Meldung, kein State (AK7)`, async () => {
        await toPreview();
        invitations.acceptInvitation.and.resolveTo({ status: 'error', error });

        await page.joinFlow().join();
        await update();

        expect(text('.error-request')).toBe(key);
        expect(page.joinFlow().step()).toBe(step);
        expect(page.saving()).toBeFalse();
        expect(groupService.addJoinedGroup).not.toHaveBeenCalled();
        expect(groupService.leaveNoGroupsState).not.toHaveBeenCalled();
        expect(groupService.reloadAfterConfirmedJoin).not.toHaveBeenCalled();
      });
    });

    it('Vorschau „bereits Mitglied“ (Variante B): Hinweis, kein Beitreten, stiller Abgleich genau einmal', async () => {
      await toPreview(preview({ alreadyMember: true }));

      expect(text('.preview-already-member')).toBe('groups.join.already_member');
      expect(exists('ion-button.btn-join')).toBeFalse();
      expect(text('ion-button.btn-back')).toBe('groups.join.btn_back');
      expect(groupService.reloadAfterConfirmedJoin).toHaveBeenCalledTimes(1);
    });

    it('Beitritt 403 „bereits Mitglied“ ohne vorherigen unbekannten Ausgang (Variante B): Hinweis und Abgleich', async () => {
      await toPreview();
      invitations.acceptInvitation.and.resolveTo({ status: 'error', error: httpError(403, 'MEMBER_ALREADY_EXISTS') });

      await page.joinFlow().join();
      await update();

      expect(text('.preview-already-member')).toBe('groups.join.already_member');
      expect(groupService.reloadAfterConfirmedJoin).toHaveBeenCalledTimes(1);
      expect(groupService.addJoinedGroup).not.toHaveBeenCalled();
    });

    it('Optionswechsel während laufender Vorschau verwirft die späte Antwort (AK7)', async () => {
      const answer = deferred<InvitationPreviewResult>();
      invitations.previewInvitation.and.returnValue(answer.promise);
      page.joinFlow().onCodeInput('K7MX-9P4R');
      const checking = page.joinFlow().checkCode();

      page.select('travel');
      answer.resolve({ status: 'ok', preview: preview() });
      await checking;
      await selectJoin();

      expect(page.joinFlow().step()).toBe('code');
      expect(exists('.preview-group-name')).toBeFalse();
    });

    it('Optionswechsel nach der Vorschau verwirft sie; zurück zu einem Anwendungsfall stellt dessen Vorschlag her (AK7, AK2)', async () => {
      await toPreview();

      page.select('travel');
      await update();
      expect(page.name.value).toBe(suggestion('travel'));
      expect(exists('ion-button.btn-create')).toBeTrue();

      await selectJoin();
      expect(page.joinFlow().step()).toBe('code');
      expect(page.joinFlow().preview()).toBeNull();
    });

    it('ein selbst eingegebener Name bleibt über den Wechsel zu „Gruppe beitreten“ und zurück erhalten', async () => {
      page.select('own');
      page.name.setValue('WG Lindenstraße');
      page.name.markAsDirty();

      await selectJoin();
      page.select('household');

      expect(page.name.value).toBe('WG Lindenstraße');
    });

    it('Optionswechsel löscht Format- und Request-Fehler, der Code bleibt (Review F-003)', async () => {
      page.joinFlow().onCodeInput('abc');
      await page.joinFlow().checkCode();
      await update();
      expect(exists('.error-format')).toBeTrue();

      page.select('own');
      await selectJoin();

      expect(page.joinFlow().code()).toBe('abc');
      expect(exists('.error-format')).toBeFalse();
      expect(exists('.error-request')).toBeFalse();
      expect((el().querySelector('ion-input.invitation-code-input') as HTMLIonInputElement).value).toBe('abc');
    });

    it('unberührter Namensvorschlag beim Wiederbetreten mit gewähltem „Gruppe beitreten“: über den letzten Anwendungsfall', () => {
      page.name.setValue('');

      page.ionViewWillEnter();

      expect(page.name.value).toBe(suggestion('household'));
    });

    describe('Seite verlassen und wieder betreten (Review F-001/F-002)', () => {
      it('Profil und zurück: Beitritt bedienbar, Code übernommen, eine alte Vorschau-Antwort erscheint nicht', async () => {
        const answer = deferred<InvitationPreviewResult>();
        invitations.previewInvitation.and.returnValue(answer.promise);
        page.joinFlow().onCodeInput('K7MX-9P4R');
        const checking = page.joinFlow().checkCode();

        page.ionViewWillLeave();
        page.ionViewWillEnter();
        answer.resolve({ status: 'ok', preview: preview() });
        await checking;
        await update();

        expect(page.joinFlow().step()).toBe('code');
        expect(page.joinFlow().checking()).toBeFalse();
        expect(page.joinFlow().code()).toBe('K7MX-9P4R');
        expect(button('btn-check').disabled).toBeFalse();

        invitations.previewInvitation.and.resolveTo({ status: 'ok', preview: preview() });
        await page.joinFlow().checkCode();
        expect(page.joinFlow().step()).withContext('neue Prüfung möglich').toBe('preview');
      });

      it('laufender Beitritt beim Verlassen: nach der Rückkehr gesperrt; die alte ok-Antwort wird genau einmal übernommen', async () => {
        await toPreview();
        const settle = holdAccept();
        const joining = page.joinFlow().join();

        page.ionViewWillLeave();
        page.ionViewWillEnter();
        await update();
        expect(page.saving()).toBeTrue();
        expect(button('btn-check').disabled).withContext('neuer Flow gesperrt').toBeTrue();

        settle({ status: 'ok', group: joined });
        await joining;

        expect(groupService.addJoinedGroup).toHaveBeenCalledOnceWith(joined);
        expect(groupService.leaveNoGroupsState).toHaveBeenCalledOnceWith(AFTER_CREATE_URL);
        expect(page.joinFlow().step()).withContext('neuer Flow unverändert').toBe('code');
      });

      it('Seite inzwischen verlassen (z. B. Abgleich hat das Onboarding verlassen): ok wird trotzdem genau einmal übernommen', async () => {
        await toPreview();
        const settle = holdAccept();
        const joining = page.joinFlow().join();

        page.ionViewWillLeave();
        settle({ status: 'ok', group: joined });
        await joining;

        expect(groupService.addJoinedGroup).toHaveBeenCalledOnceWith(joined);
        expect(alerts.showToast).toHaveBeenCalledTimes(1);
        expect(groupService.leaveNoGroupsState).toHaveBeenCalledOnceWith(AFTER_CREATE_URL);
      });

      it('Logout vor der Antwort: kein State, kein Toast, keine Navigation', async () => {
        await toPreview();
        const settle = holdAccept();
        const joining = page.joinFlow().join();

        sessionCurrent = false;
        settle({ status: 'ok', group: joined });
        await joining;

        expect(groupService.addJoinedGroup).not.toHaveBeenCalled();
        expect(alerts.showToast).not.toHaveBeenCalled();
        expect(groupService.leaveNoGroupsState).not.toHaveBeenCalled();
      });

      it('Antwort stale (Sitzung gewechselt): kein State, keine Navigation', async () => {
        await toPreview();
        invitations.acceptInvitation.and.resolveTo({ status: 'stale' });

        await page.joinFlow().join();

        expect(groupService.addJoinedGroup).not.toHaveBeenCalled();
        expect(groupService.leaveNoGroupsState).not.toHaveBeenCalled();
        expect(page.saving()).toBeFalse();
      });

      it('nach dem Verlassen: Fehler- bzw. „bereits Mitglied“-Antwort ändert keine Anzeige und gleicht nicht ab', async () => {
        for (const error of [httpError(500), httpError(403, 'MEMBER_ALREADY_EXISTS')]) {
          await toPreview();
          const settle = holdAccept();
          const joining = page.joinFlow().join();

          page.ionViewWillLeave();
          settle({ status: 'error', error });
          await joining;

          expect(page.joinFlow().error()).toBeNull();
          expect(page.joinFlow().alreadyMember()).toBeFalse();
          page.ionViewWillEnter();
          await update();
        }
        expect(groupService.reloadAfterConfirmedJoin).not.toHaveBeenCalled();
        expect(groupService.addJoinedGroup).not.toHaveBeenCalled();
      });
    });
  });
});
