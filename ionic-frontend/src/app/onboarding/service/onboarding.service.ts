import { Injectable } from '@angular/core';
import { StorageService } from 'src/app/service/storage.service';

/**
 * Willkommensstatus des Onboardings (DIV-113), pro Nutzer auf dem Gerät (Preferences, kein Backend-Feld).
 *
 * Der Key wird nur nach einer erfolgreichen Registrierung gesetzt, deshalb sehen bestehende Nutzer das Willkommen nie,
 * auch nicht ohne Gruppen. Gelöscht wird er bei „Divvy entdecken“/„Überspringen“, beim Verlassen des 0-Gruppen-Zustands
 * und nach jedem Gruppenabruf mit Gruppen. Logout löscht ihn nicht, damit das Onboarding nach erneutem Login weitergeht.
 *
 * Keine Methode weist zurück: Ein Storage-Fehler darf weder eine Seite blockieren noch einen Gruppenbeitritt verhindern;
 * schlimmstenfalls erscheint das Willkommen einmal zu viel oder gar nicht.
 */
@Injectable({
  providedIn: 'root'
})
export class OnboardingService {

  constructor(private storageService: StorageService) {}

  /** `false`, wenn das Speichern fehlgeschlagen ist (dann ist nur die Wiederaufnahme nach einem Neustart betroffen). */
  async markWelcomePending(userId: number): Promise<boolean> {
    try {
      await this.storageService.setItem(this.key(userId), true);
      return true;
    } catch (err) {
      console.warn('Could not store pending welcome:', err);
      return false;
    }
  }

  /** Bei einem Lesefehler `false`: lieber kein Willkommen als ein hängender Einstieg. */
  async isWelcomePending(userId: number): Promise<boolean> {
    try {
      return await this.storageService.getItem<boolean>(this.key(userId)) === true;
    } catch (err) {
      console.warn('Could not read pending welcome:', err);
      return false;
    }
  }

  /** `true`, wenn der Status gelöscht ist (auch wenn es keinen gab), `false` bei einem Fehler. */
  async clearWelcomePending(userId: number): Promise<boolean> {
    try {
      await this.storageService.removeItem(this.key(userId));
      return true;
    } catch (err) {
      console.warn('Could not clear pending welcome:', err);
      return false;
    }
  }

  private key(userId: number): string {
    return `WELCOME_PENDING_${userId}`;
  }
}
