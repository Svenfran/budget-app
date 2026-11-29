import { Component, signal } from '@angular/core';
import { MenuController } from '@ionic/angular';
import { ONBOARDING_START_URL } from 'src/app/constants/default-values';
import { GroupService } from 'src/app/service/group.service';
import { OnboardingService } from '../service/onboarding.service';

/** Kernnutzen auf dem Willkommensbildschirm: Icon und i18n-Präfix (`onboarding.welcome.features.<key>`). */
export const WELCOME_FEATURES = [
  { key: 'expenses', icon: 'people-outline' },
  { key: 'shopping', icon: 'cart-outline' },
  { key: 'overview', icon: 'bar-chart-outline' },
] as const;

/**
 * Willkommensbildschirm (DIV-113): einmalig nach der Registrierung, eine Seite, keine Tour. „Divvy entdecken“ und
 * „Überspringen“ führen beide zur Ersteinrichtung und schließen den Willkommensschritt ab (`clearWelcomePending`).
 * Navigiert nach dem Speichern nur, wenn die Onboarding-Fortsetzung noch gilt: Ein Sitzungswechsel oder ein inzwischen
 * übernommener Gruppenbeitritt gewinnt. Scheitert das Löschen, geht es trotzdem weiter – der Nutzer hängt nie hier fest.
 */
@Component({
  selector: 'app-welcome',
  templateUrl: './welcome.page.html',
  styleUrls: ['./welcome.page.scss'],
  standalone: false
})
export class WelcomePage {

  readonly features = WELCOME_FEATURES;
  /** Weiter läuft: ein zweiter Tipp (auch auf die andere Aktion) bewirkt nichts. */
  readonly busy = signal(false);

  constructor(
    private groupService: GroupService,
    private onboardingService: OnboardingService,
    private menuCtrl: MenuController,
  ) {}

  ionViewDidEnter() {
    this.menuCtrl.enable(false);
  }

  ionViewWillLeave() {
    this.menuCtrl.enable(true);
  }

  /** „Divvy entdecken“ und „Überspringen“ verhalten sich gleich. */
  async continue() {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      const stillValid = this.groupService.onboardingGuard();
      const userId = this.groupService.currentUserId;
      if (userId !== null) await this.onboardingService.clearWelcomePending(userId);
      if (stillValid()) this.groupService.navigateInOnboarding(ONBOARDING_START_URL);
    } finally {
      this.busy.set(false);
    }
  }
}
