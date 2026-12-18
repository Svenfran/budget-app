import { HttpErrorResponse } from '@angular/common/http';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ReactiveFormsModule } from '@angular/forms';
import { IonicModule, MenuController, ModalController } from '@ionic/angular';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { GroupJoinCodeFieldComponent } from 'src/app/components/group-join-sheet/group-join-code-field.component';
import {
  GroupJoinPreviewSheetComponent, PREVIEW_STEP_LEFT_ROLE,
} from 'src/app/components/group-join-sheet/group-join-preview-sheet.component';
import { JOIN_CONTEXT_LOST_ROLE, JOIN_SUCCESS_ROLE } from 'src/app/components/group-join-sheet/group-join-sheet-roles';
import { GroupInvitationPreviewDto } from 'src/app/groupoverview/model/group-invitation-preview-dto';
import { JoinedGroupDto } from 'src/app/groupoverview/model/joined-group-dto';
import { AlertService } from 'src/app/service/alert.service';
import {
  GroupInvitationService, InvitationAcceptResult, InvitationPreviewResult,
} from 'src/app/service/group-invitation.service';
import { AddGroupResult, GroupService } from 'src/app/service/group.service';
import { ionicReady } from 'src/testing/ionic-ready';
import { alertServiceSpy, provideServiceTesting } from 'src/testing/test-providers';
import { GroupStartDateFieldComponent } from 'src/app/groupoverview/group-form-sheet/group-start-date-field/group-start-date-field.component';
import { AFTER_CREATE_URL, OnboardingStartPage } from './onboarding-start.page';

/** Berechneter Hintergrund der Feldzeile (`.item-native` im Shadow DOM von `ion-item`). */
const itemBackground = (item: Element | null) =>
  getComputedStyle(item!.shadowRoot!.querySelector('.item-native')!).backgroundColor;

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
  let modalCtrl: jasmine.SpyObj<ModalController>;
  let modals: ModalStub[];

  const suggestion = (key: string) => `onboarding.start.use_cases.${key}.default_name`;
  const el = (): HTMLElement => fixture.nativeElement;
  const createButton = () => el().querySelector('ion-button.btn-create') as HTMLIonButtonElement;

  /** Vorschau-Sheet-Attrappe: dismiss löst onDidDismiss mit der Rolle aus (einmalig, wie Ionic). */
  type ModalStub = {
    present: jasmine.Spy; dismiss: jasmine.Spy; remove: jasmine.Spy; onDidDismiss: () => Promise<{ role?: string }>;
  };
  function modalStub(): ModalStub {
    const closed = deferred<{ role?: string }>();
    let open = true;
    return {
      present: jasmine.createSpy('present').and.resolveTo(),
      dismiss: jasmine.createSpy('dismiss').and.callFake(async (_data?: unknown, role?: string) => {
        if (!open) return false;
        open = false;
        closed.resolve({ role });
        return true;
      }),
      remove: jasmine.createSpy('remove'),
      onDidDismiss: () => closed.promise,
    };
  }
  const lastModal = () => modals[modals.length - 1];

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
    modals = [];
    modalCtrl = jasmine.createSpyObj<ModalController>('ModalController', ['create']);
    modalCtrl.create.and.callFake(async () => {
      const modal = modalStub();
      modals.push(modal);
      return modal as unknown as HTMLIonModalElement;
    });
    TestBed.configureTestingModule({
      declarations: [OnboardingStartPage],
      imports: [
        IonicModule.forRoot(), TranslateModule, ReactiveFormsModule, GroupJoinCodeFieldComponent, GroupStartDateFieldComponent,
      ],
      providers: [
        ...provideServiceTesting(),
        { provide: GroupService, useValue: groupService },
        { provide: GroupInvitationService, useValue: invitations },
        { provide: AlertService, useValue: alerts },
        { provide: ModalController, useValue: modalCtrl },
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
    expect(page.form.getRawValue())
      .toEqual({ name: suggestion('household'), currencyCode: 'EUR', startMode: 'today', startDate: null });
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

  // DIV-133 (Codex-Review 3, F-001): Datumsfehler sperren den Button nicht – nur so erreicht ein Tipp die Revalidierung
  it('Gruppenbeginn: Zukunftsdatum blockiert beim Tippen; nach UTC-Mitternacht legt derselbe Button ohne Eingabe an', async () => {
    await ionicReady(el());
    jasmine.clock().install();
    try {
      jasmine.clock().mockDate(new Date('2026-12-20T23:00:00Z'));
      page.form.patchValue({ startMode: 'custom', startDate: '2026-12-21' });
      fixture.detectChanges();

      createButton().click();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(page.form.errors).toEqual({ startDateFuture: true });
      expect(page.submitted()).toBeTrue();
      expect(groupService.addGroup).not.toHaveBeenCalled();
      expect(createButton().disabled).toBeFalse();
      expect(el().querySelector('.error-start-date')!.textContent!.trim()).toBe('groups.form_sheet.start_date_future');

      jasmine.clock().mockDate(new Date('2026-12-21T00:30:00Z'));
      createButton().click();
      await fixture.whenStable();

      expect(groupService.addGroup).toHaveBeenCalledOnceWith(jasmine.objectContaining({ startDate: '2026-12-21' }));
    } finally {
      jasmine.clock().uninstall();
    }
  });

  // DIV-133: Gruppenbeginn in der Ersteinrichtung
  it('Gruppenbeginn: Datumszeile mit demselben Hintergrund wie Name und Währung', async () => {
    page.form.controls.startMode.setValue('custom');
    fixture.detectChanges();
    await ionicReady(el());

    const name = itemBackground(el().querySelector('ion-item.onboarding-field'));
    expect(itemBackground(el().querySelector('ion-item.start-date-item'))).toBe(name);
  });

  it('Gruppenbeginn: Feld sichtbar, Standard sendet kein startDate', async () => {
    expect(el().querySelector('app-group-start-date-field')).not.toBeNull();

    await page.onSubmit();

    expect('startDate' in groupService.addGroup.calls.mostRecent().args[0]).toBeFalse();
  });

  it('Gruppenbeginn: früheres Datum geht mit, danach wie bisher in die Ausgabenliste (AC2)', async () => {
    jasmine.clock().install();
    try {
      jasmine.clock().mockDate(new Date('2026-12-20T12:00:00Z'));
      page.form.patchValue({ startMode: 'custom', startDate: '2019-01-01' });

      await page.onSubmit();
    } finally {
      jasmine.clock().uninstall();
    }

    expect(groupService.addGroup).toHaveBeenCalledOnceWith(jasmine.objectContaining({ startDate: '2019-01-01' }));
    expect(groupService.leaveNoGroupsState).toHaveBeenCalledOnceWith(AFTER_CREATE_URL);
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
    expect(page.form.getRawValue()).toEqual({ name: 'Unsere Reise', currencyCode: 'USD', startMode: 'today', startDate: null });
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

  // DIV-128: vierte Option „Gruppe beitreten“ – Ablauf über den gemeinsamen GroupJoinFlow; Code inline, Vorschau als
  // Bottom Sheet (dessen Inhalt prüft group-join-preview-sheet.component.spec.ts)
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

    const flush = async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
    };

    async function update() {
      fixture.detectChanges();
      await ionicReady(el());
      await flush();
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

    /** Das Vorschau-Sheet wird durch den Nutzer bzw. selbst geschlossen. */
    async function dismissSheet(role: string) {
      await lastModal().dismiss(undefined, role);
      await update();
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
      expect(exists('app-group-start-date-field')).withContext('kein Gruppenbeginn beim Beitritt (DIV-133)').toBeFalse();

      expect(text('.join-intro')).toBe('groups.join.intro');
      expect(exists('ion-input.invitation-code-input')).toBeTrue();
      expect(text('ion-button.btn-check')).toBe('groups.join.btn_check');
      expect(text('.onboarding-subtitle')).toBe('onboarding.start.subtitle');
    });

    it('formal ungültiger Code: Feldfehler, kein Request, kein Sheet (AK4)', async () => {
      page.joinFlow().onCodeInput('K7MX-9P4');
      await page.joinFlow().checkCode();
      await update();

      expect(invitations.previewInvitation).not.toHaveBeenCalled();
      expect(text('.error-format')).toBe('groups.join.error.format');
      expect(modalCtrl.create).not.toHaveBeenCalled();
    });

    it('gültiger Code wird normalisiert gesendet; die Vorschau öffnet sich als Sheet mit dem Flow der Seite (AK4)', async () => {
      await toPreview();

      expect(invitations.previewInvitation).toHaveBeenCalledOnceWith('K7MX-9P4R', jasmine.anything());
      expect(modalCtrl.create).toHaveBeenCalledTimes(1);
      const options = modalCtrl.create.calls.mostRecent().args[0];
      expect(options.component).toBe(GroupJoinPreviewSheetComponent);
      expect(options.componentProps).toEqual(jasmine.objectContaining({ flow: page.joinFlow() }));
      expect(lastModal().present).toHaveBeenCalled();
      expect(button('btn-check').disabled).withContext('Prüfen gesperrt, solange die Vorschau offen ist').toBeTrue();
      expect(invitations.acceptInvitation).not.toHaveBeenCalled();
    });

    it('Bestätigung: Gruppe übernommen, Toast, Sheet geschlossen, Ausgabenliste; keine eigene Gruppe (AK4, AK6)', async () => {
      await toPreview();
      invitations.acceptInvitation.and.resolveTo({ status: 'ok', group: joined });

      await page.joinFlow().join();

      expect(invitations.acceptInvitation).toHaveBeenCalledOnceWith('K7MX-9P4R', undefined, jasmine.anything());
      expect(groupService.addJoinedGroup).toHaveBeenCalledOnceWith(joined);
      expect(instant).toHaveBeenCalledWith('groups.join.joined', { group: 'Urlaub Norwegen' });
      expect(alerts.showToast).toHaveBeenCalledOnceWith('groups.join.joined');
      expect(lastModal().dismiss).toHaveBeenCalledOnceWith(undefined, JOIN_SUCCESS_ROLE);
      expect(groupService.leaveNoGroupsState).toHaveBeenCalledOnceWith(AFTER_CREATE_URL);
      expect(groupService.addGroup).not.toHaveBeenCalled();
      expect(page.joinFlow().step()).withContext('kein Zurück nach Erfolg').toBe('preview');
    });

    it('während des Beitritts: Karten und Prüfen gesperrt, Doppeltipp ohne zweiten Request (AK8)', async () => {
      await toPreview();
      const settle = holdAccept();

      const first = page.joinFlow().join();
      await update();
      expect(page.saving()).toBeTrue();
      expect((el().querySelector('.use-case-card') as HTMLIonItemElement).disabled).toBeTrue();
      expect(button('btn-check').disabled).toBeTrue();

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

    ['cancel', 'backdrop'].forEach(role => {
      it(`Sheet geschlossen (${role}): zurück zur Codeeingabe, Code bleibt, kein Request, kein State (AK7)`, async () => {
        await toPreview();

        await dismissSheet(role);

        expect(page.joinFlow().step()).toBe('code');
        expect(page.joinFlow().code()).toBe('k7mx 9p4r');
        expect(button('btn-check').disabled).toBeFalse();
        expect(invitations.acceptInvitation).not.toHaveBeenCalled();
        expect(groupService.addJoinedGroup).not.toHaveBeenCalled();
        expect(groupService.leaveNoGroupsState).not.toHaveBeenCalled();
      });
    });

    it('nach dem Schließen öffnet eine erneute Prüfung wieder ein Sheet', async () => {
      await toPreview();
      await dismissSheet('cancel');

      invitations.previewInvitation.and.resolveTo({ status: 'ok', preview: preview() });
      await page.joinFlow().checkCode();
      await update();

      expect(modalCtrl.create).toHaveBeenCalledTimes(2);
    });

    const previewFailures: [string, HttpErrorResponse, string][] = [
      ['ungültig (404)', httpError(404, 'INVITATION_INVALID'), 'groups.join.error.invalid'],
      ['abgelaufen/widerrufen (410)', httpError(410, 'INVITATION_EXPIRED'), 'groups.join.error.expired'],
      ['offline', httpError(0), 'groups.join.error.offline'],
      ['Serverfehler', httpError(500), 'groups.join.error.preview_failed'],
      ['zu viele Versuche (429)', httpError(429), 'groups.join.error.too_many'],
    ];
    previewFailures.forEach(([label, error, key]) => {
      it(`Vorschau-Fehler ${label}: Meldung am Feld, kein Sheet, kein State (AK7)`, async () => {
        await check('K7MX-9P4R', { status: 'error', error });

        expect(text('.error-request')).toBe(key);
        expect(page.joinFlow().step()).toBe('code');
        expect(modalCtrl.create).not.toHaveBeenCalled();
        expect(groupService.addJoinedGroup).not.toHaveBeenCalled();
        expect(groupService.leaveNoGroupsState).not.toHaveBeenCalled();
      });
    });

    const backToCode: [string, HttpErrorResponse, string][] = [
      ['ungültig (404)', httpError(404, 'INVITATION_INVALID'), 'groups.join.error.invalid'],
      ['abgelaufen/widerrufen (410)', httpError(410, 'INVITATION_EXPIRED'), 'groups.join.error.expired'],
    ];
    backToCode.forEach(([label, error, key]) => {
      it(`Beitritts-Fehler ${label}: zurück zur Codeeingabe, Meldung am Feld bleibt nach dem Schließen (AK7)`, async () => {
        await toPreview();
        invitations.acceptInvitation.and.resolveTo({ status: 'error', error });

        await page.joinFlow().join();
        await dismissSheet(PREVIEW_STEP_LEFT_ROLE);

        expect(page.joinFlow().step()).toBe('code');
        expect(text('.error-request')).toBe(key);
        expect(page.saving()).toBeFalse();
        expect(groupService.addJoinedGroup).not.toHaveBeenCalled();
        expect(groupService.leaveNoGroupsState).not.toHaveBeenCalled();
      });
    });

    const stayInPreview: [string, HttpErrorResponse, string][] = [
      ['offline', httpError(0), 'groups.join.error.offline'],
      ['Serverfehler', httpError(500), 'groups.join.error.join_failed'],
    ];
    stayInPreview.forEach(([label, error, key]) => {
      it(`Beitritts-Fehler ${label}: Vorschau bleibt mit Meldung (im Sheet), kein State (AK7)`, async () => {
        await toPreview();
        invitations.acceptInvitation.and.resolveTo({ status: 'error', error });

        await page.joinFlow().join();
        await update();

        expect(page.joinFlow().step()).toBe('preview');
        expect(page.joinFlow().error()?.key).toBe(key);
        expect(exists('.error-request')).withContext('nicht doppelt am Feld').toBeFalse();
        expect(lastModal().dismiss).not.toHaveBeenCalled();
        expect(groupService.addJoinedGroup).not.toHaveBeenCalled();
        expect(groupService.reloadAfterConfirmedJoin).not.toHaveBeenCalled();
      });
    });

    it('Vorschau „bereits Mitglied“ (Variante B): Sheet mit Hinweis, stiller Abgleich genau einmal', async () => {
      await toPreview(preview({ alreadyMember: true }));

      expect(page.joinFlow().alreadyMember()).toBeTrue();
      expect(modalCtrl.create).toHaveBeenCalledTimes(1);
      expect(groupService.reloadAfterConfirmedJoin).toHaveBeenCalledTimes(1);
    });

    it('Beitritt 403 „bereits Mitglied“ ohne vorherigen unbekannten Ausgang (Variante B): Hinweis und Abgleich', async () => {
      await toPreview();
      invitations.acceptInvitation.and.resolveTo({ status: 'error', error: httpError(403, 'MEMBER_ALREADY_EXISTS') });

      await page.joinFlow().join();

      expect(page.joinFlow().alreadyMember()).toBeTrue();
      expect(groupService.reloadAfterConfirmedJoin).toHaveBeenCalledTimes(1);
      expect(groupService.addJoinedGroup).not.toHaveBeenCalled();
    });

    it('Optionswechsel während laufender Prüfung verwirft die späte Antwort, kein Sheet (AK7)', async () => {
      const answer = deferred<InvitationPreviewResult>();
      invitations.previewInvitation.and.returnValue(answer.promise);
      page.joinFlow().onCodeInput('K7MX-9P4R');
      const checking = page.joinFlow().checkCode();

      page.select('travel');
      answer.resolve({ status: 'ok', preview: preview() });
      await checking;
      await selectJoin();

      expect(page.joinFlow().step()).toBe('code');
      expect(modalCtrl.create).not.toHaveBeenCalled();
    });

    it('zurück zu einem Anwendungsfall stellt dessen Vorschlag und „Gruppe erstellen“ her (AK2)', async () => {
      page.select('travel');
      await update();

      expect(page.name.value).toBe(suggestion('travel'));
      expect(exists('ion-button.btn-create')).toBeTrue();
      expect(exists('ion-input.invitation-code-input')).toBeFalse();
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

    it('Sheet lässt sich nicht öffnen: zurück zur Codeeingabe', async () => {
      spyOn(console, 'error');
      modalCtrl.create.and.rejectWith(new Error('kaputt'));

      await toPreview();

      expect(page.joinFlow().step()).toBe('code');
    });

    describe('Seite verlassen und wieder betreten (Review F-001/F-002)', () => {
      it('Verlassen schließt ein offenes Vorschau-Sheet (Kontextverlust)', async () => {
        await toPreview();

        page.ionViewWillLeave();

        expect(lastModal().dismiss).toHaveBeenCalledOnceWith(undefined, JOIN_CONTEXT_LOST_ROLE);
      });

      it('Profil und zurück: Beitritt bedienbar, Code übernommen, eine alte Vorschau-Antwort öffnet kein Sheet', async () => {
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
        expect(modalCtrl.create).not.toHaveBeenCalled();

        invitations.previewInvitation.and.resolveTo({ status: 'ok', preview: preview() });
        await page.joinFlow().checkCode();
        await update();
        expect(modalCtrl.create).withContext('neue Prüfung öffnet das Sheet').toHaveBeenCalledTimes(1);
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
