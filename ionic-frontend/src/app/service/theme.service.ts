import { Injectable, signal } from '@angular/core';
import { isPlatform } from '@ionic/angular';
import { StatusBar, Style } from '@capacitor/status-bar';
import { NavigationBar } from '@hugotomazi/capacitor-navigation-bar';
import { StorageService } from './storage.service';

/**
 * Dark/Light-Theme der App (aus `AppComponent` verschoben, DIV-112 Phase 5): setzt `body[color-theme]` – darauf reagieren
 * die Ionic-Variablen und `ChartThemeService` –, auf Mobilgeräten Status- und Navigationsleiste, und speichert die Wahl
 * unter `darkMode`. Ohne gespeicherten Wert gilt dunkel (bisheriger Default).
 */
@Injectable({
  providedIn: 'root'
})
export class ThemeService {

  private readonly _darkMode = signal(true);
  readonly darkMode = this._darkMode.asReadonly();

  constructor(private storageService: StorageService) {}

  /** Beim App-Start: gespeicherte Wahl übernehmen (fehlt sie, den Default speichern) und anwenden. */
  async init(): Promise<void> {
    const stored = await this.storageService.getItem<boolean>('darkMode');
    if (stored == null) {
      this.storageService.setItem('darkMode', this._darkMode());
    } else {
      this._darkMode.set(stored);
    }
    this.apply();
  }

  setDarkMode(dark: boolean): void {
    this._darkMode.set(dark);
    this.apply();
    this.storageService.setItem('darkMode', dark);
  }

  private apply(): void {
    const dark = this._darkMode();
    document.body.setAttribute('color-theme', dark ? 'dark' : 'light');
    if (!isPlatform('mobile')) return;
    StatusBar.setStyle({ style: dark ? Style.Dark : Style.Light });
    StatusBar.setBackgroundColor({ color: dark ? '#000000' : '#FFFFFF' });
    NavigationBar.setColor({ color: dark ? '#000000' : '#FFFFFF', darkButtons: !dark });
  }
}
