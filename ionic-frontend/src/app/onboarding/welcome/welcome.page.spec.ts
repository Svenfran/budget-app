import { ComponentFixture, TestBed } from '@angular/core/testing';
import { IonicModule, MenuController } from '@ionic/angular';
import { TranslateModule } from '@ngx-translate/core';
import { GroupService } from 'src/app/service/group.service';
import { provideServiceTesting } from 'src/testing/test-providers';
import { OnboardingService } from '../service/onboarding.service';
import { WelcomePage } from './welcome.page';

// DIV-113: Willkommensbildschirm – Weiter, Überspringen, Doppeltipp, Löschfehler (Codex-Review 1 F-004),
// Sitzungswechsel (F-002) und Gruppenbeitritt während des Speicherns (Codex-Review 2 F-001).
describe('WelcomePage (DIV-113)', () => {
  let fixture: ComponentFixture<WelcomePage>;
  let page: WelcomePage;
  let groupService: { onboardingGuard: jasmine.Spy; navigateInOnboarding: jasmine.Spy; currentUserId: number | null };
  let onboarding: { clearWelcomePending: jasmine.Spy };
  let stillValid: boolean;

  const el = (): HTMLElement => fixture.nativeElement;

  /** Das Löschen bleibt offen, bis der Test es abschließt. */
  function holdClear(): (cleared: boolean) => void {
    let settle!: (cleared: boolean) => void;
    onboarding.clearWelcomePending.and.returnValue(new Promise<boolean>(resolve => settle = resolve));
    return cleared => settle(cleared);
  }

  beforeEach(() => {
    stillValid = true;
    groupService = {
      onboardingGuard: jasmine.createSpy('onboardingGuard').and.callFake(() => () => stillValid),
      navigateInOnboarding: jasmine.createSpy('navigateInOnboarding'),
      currentUserId: 7,
    };
    onboarding = { clearWelcomePending: jasmine.createSpy('clearWelcomePending').and.resolveTo(true) };
    TestBed.configureTestingModule({
      declarations: [WelcomePage],
      imports: [IonicModule.forRoot(), TranslateModule],
      providers: [
        ...provideServiceTesting(),
        { provide: GroupService, useValue: groupService },
        { provide: OnboardingService, useValue: onboarding },
        { provide: MenuController, useValue: jasmine.createSpyObj('MenuController', ['enable']) },
      ],
    });
    fixture = TestBed.createComponent(WelcomePage);
    page = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('zeigt Titel, Leitmotiv, drei Vorteile, „Divvy entdecken“ und „Überspringen“ – ohne Header und Footer', () => {
    expect(el().querySelector('.welcome-title')!.textContent!.trim()).toBe('onboarding.welcome.title');
    expect(el().querySelector('.welcome-claim')!.textContent!.trim()).toBe('onboarding.welcome.claim');
    expect(el().querySelectorAll('.welcome-feature').length).toBe(3);
    expect(el().querySelector('ion-button.btn-discover')!.textContent!.trim()).toBe('onboarding.welcome.cta');
    expect(el().querySelector('ion-button.btn-skip')!.textContent!.trim()).toBe('onboarding.welcome.skip');
    expect(el().querySelector('ion-header')).toBeNull();
    expect(el().querySelector('ion-footer')).toBeNull();
  });

  [
    { aktion: '„Divvy entdecken“', button: 'btn-discover' },
    { aktion: '„Überspringen“', button: 'btn-skip' },
  ].forEach(({ aktion, button }) => {
    it(`${aktion} schließt den Willkommensschritt ab und führt zur Ersteinrichtung`, async () => {
      (el().querySelector(`ion-button.${button}`) as HTMLElement).click();
      await fixture.whenStable();

      expect(onboarding.clearWelcomePending).toHaveBeenCalledOnceWith(7);
      expect(groupService.navigateInOnboarding).toHaveBeenCalledOnceWith('/onboarding/start');
      expect(page.busy()).toBeFalse();
    });
  });

  it('Doppeltipp (auch auf die andere Aktion): nur ein Abschluss und eine Navigation', async () => {
    const settle = holdClear();

    const first = page.continue();
    fixture.detectChanges();
    expect((el().querySelector('ion-button.btn-discover') as HTMLIonButtonElement).disabled).toBeTrue();
    expect((el().querySelector('ion-button.btn-skip') as HTMLIonButtonElement).disabled).toBeTrue();
    await page.continue();
    settle(true);
    await first;

    expect(onboarding.clearWelcomePending).toHaveBeenCalledTimes(1);
    expect(groupService.navigateInOnboarding).toHaveBeenCalledTimes(1);
  });

  it('Löschen scheitert: geht trotzdem weiter, die Seite bleibt nicht gesperrt', async () => {
    onboarding.clearWelcomePending.and.resolveTo(false);

    await page.continue();

    expect(groupService.navigateInOnboarding).toHaveBeenCalledOnceWith('/onboarding/start');
    expect(page.busy()).toBeFalse();
  });

  it('Sitzungswechsel bzw. Gruppenbeitritt während des Speicherns: keine Navigation zur Ersteinrichtung', async () => {
    const settle = holdClear();

    const done = page.continue();
    stillValid = false;
    settle(true);
    await done;

    expect(groupService.navigateInOnboarding).not.toHaveBeenCalled();
    expect(page.busy()).toBeFalse();
  });
});
