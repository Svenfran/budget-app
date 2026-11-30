import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ReactiveFormsModule } from '@angular/forms';
import { IonicModule, MenuController } from '@ionic/angular';
import { TranslateModule } from '@ngx-translate/core';
import { AddGroupResult, GroupService } from 'src/app/service/group.service';
import { provideServiceTesting } from 'src/testing/test-providers';
import { AFTER_CREATE_URL, OnboardingStartPage } from './onboarding-start.page';

// DIV-114: Ersteinrichtung – Auswahl, Vorbelegung, Bearbeitung, Validierung, Doppelauslösung, Fehler und Erfolg.
// TranslateService ohne Loader: instant() liefert den Schlüssel, Vorschlagsnamen sind daher die default_name-Schlüssel.
describe('OnboardingStartPage (DIV-114)', () => {
  let fixture: ComponentFixture<OnboardingStartPage>;
  let page: OnboardingStartPage;
  let groupService: {
    addGroup: jasmine.Spy;
    leaveNoGroupsState: jasmine.Spy;
    getGroupsForSideNav: jasmine.Spy;
    sessionGuard: jasmine.Spy;
  };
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
    };
    TestBed.configureTestingModule({
      declarations: [OnboardingStartPage],
      imports: [IonicModule.forRoot(), TranslateModule, ReactiveFormsModule],
      providers: [
        ...provideServiceTesting(),
        { provide: GroupService, useValue: groupService },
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

  it('zeigt drei Anwendungsfälle, Haushalt ist vorausgewählt und als Name vorbelegt, Währung EUR', () => {
    expect(el().querySelectorAll('.use-case-card').length).toBe(3);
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
});
