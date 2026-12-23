import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { IonicModule, ModalController } from '@ionic/angular';
import { provideServiceTesting } from 'src/testing/test-providers';
import { ionicReady } from 'src/testing/ionic-ready';
import { UpdateRequiredComponent } from './update-required.component';

/** Inhalt eines Sheets, das das Schließen verweigert (z. B. ein Formular mit laufender Speicherung). */
@Component({
  selector: 'app-test-locked-sheet',
  template: '<button class="locked-sheet-button">Speichern</button>',
  standalone: true,
})
class LockedSheetComponent {}

/**
 * Pflichtscreen (DIV-153): Texte, Buttons und die Abschirmung der übrigen App (Codex-Review 3 F-002). Der Screen
 * steht wie in der App in einem `ion-app` neben Menü und Outlet; Ionic hängt präsentierte Overlays ebenfalls dort an.
 */
describe('UpdateRequiredComponent (DIV-153)', () => {
  let fixture: ComponentFixture<UpdateRequiredComponent>;
  let ionApp: HTMLElement;
  let menu: HTMLElement;
  let modalCtrl: ModalController;

  const el = (): HTMLElement => fixture.nativeElement;
  const settle = () => new Promise<void>(resolve => setTimeout(resolve, 50));

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [UpdateRequiredComponent, IonicModule.forRoot()],
      providers: provideServiceTesting(),
    });
    ionApp = document.createElement('ion-app');
    menu = ionApp.appendChild(document.createElement('div'));
    menu.className = 'test-menu';
    menu.appendChild(document.createElement('button'));
    document.body.prepend(ionApp);
    modalCtrl = TestBed.inject(ModalController);
  });

  // In der App ist ion-app längst hydriert; die Hydrierung verschiebt Kinder (Slot-Polyfill) und nähme den Fokus mit
  beforeEach(async () => {
    await customElements.whenDefined('ion-app');
    await (ionApp as HTMLElement & { componentOnReady(): Promise<unknown> }).componentOnReady();
  });

  afterEach(async () => {
    fixture?.destroy();
    ionApp.remove();
  });

  /** Erzeugt den Screen als Kind von ion-app (wie im Template der AppComponent) und rendert ihn. */
  async function render(inputs: Partial<UpdateRequiredComponent> = {}) {
    fixture = TestBed.createComponent(UpdateRequiredComponent);
    ionApp.appendChild(el());
    Object.entries({ latestVersion: '0.2.0', installedCode: 10, downloadUrl: 'https://example.org/download', ...inputs })
      .forEach(([key, value]) => fixture.componentRef.setInput(key, value));
    fixture.detectChanges();
    await ionicReady(el());
  }

  it('zeigt Titel, Text mit Zielversion und installiertem Build sowie beide Buttons', async () => {
    await render();

    expect(el().querySelector('.update-required__title')!.textContent).toContain('app_update.required.title');
    expect(el().querySelector('.update-required__text')!.textContent).toContain('app_update.required.text');
    expect(el().querySelector('.update-required__installed')).not.toBeNull();
    expect(el().querySelector('.update-required__update')!.textContent).toContain('app_update.action.update');
    expect(el().querySelector('.update-required__recheck')!.textContent).toContain('app_update.action.recheck');
    expect(el().querySelector('.update-required__hint')).toBeNull();
  });

  describe('Kontrast im Light- und Dark-Theme (Gerätetest Phase 3)', () => {
    afterEach(() => document.body.removeAttribute('color-theme'));

    function colors() {
      const style = getComputedStyle(el());
      return { text: style.color, background: style.backgroundColor };
    }

    it('Light: dunkle Schrift auf hellem Grund', async () => {
      document.body.removeAttribute('color-theme');
      await render();

      expect(colors()).toEqual({ text: 'rgb(0, 0, 0)', background: 'rgb(248, 248, 248)' });
    });

    it('Dark: helle Schrift auf dunklem Grund', async () => {
      document.body.setAttribute('color-theme', 'dark');
      await render();

      const { text, background } = colors();
      expect(text).toBe('rgb(255, 255, 255)');
      expect(['rgb(18, 18, 18)', 'rgb(0, 0, 0)']).toContain(background);
    });
  });

  it('meldet „Jetzt aktualisieren" und „Erneut prüfen"', async () => {
    await render();
    const update = jasmine.createSpy('update');
    const recheck = jasmine.createSpy('recheck');
    fixture.componentInstance.update.subscribe(update);
    fixture.componentInstance.recheck.subscribe(recheck);

    (el().querySelector('.update-required__update') as HTMLElement).click();
    (el().querySelector('.update-required__recheck') as HTMLElement).click();

    expect(update).toHaveBeenCalledTimes(1);
    expect(recheck).toHaveBeenCalledTimes(1);
  });

  it('zeigt den Hinweis „Download-Seite nicht geöffnet" und sperrt „Erneut prüfen" während der Prüfung', async () => {
    await render({ hint: 'open_failed', checking: true });

    expect(el().querySelector('.update-required__hint')!.textContent).toContain('app_update.open_failed');
    expect(el().querySelector('.update-required__recheck')!.hasAttribute('disabled')).toBeTrue();
    expect(el().querySelector('.update-required__recheck ion-spinner')).not.toBeNull();
  });

  it('ein später erscheinender Hinweis ist nicht inert (Codex-Review F-002)', async () => {
    await render();
    fixture.componentRef.setInput('hint', 'open_failed');
    fixture.detectChanges();
    await settle();

    const hint = el().querySelector('.update-required__hint')!;
    expect(hint).not.toBeNull();
    expect(hint.closest('[inert]')).toBeNull();
  });

  it('macht Menü und Seiten inert, fokussiert den Titel und gibt beim Ausblenden frei', async () => {
    await render();

    expect(menu.hasAttribute('inert')).toBeTrue();
    expect(el().hasAttribute('inert')).toBeFalse();
    expect(document.activeElement).toBe(el().querySelector('.update-required__title'));

    fixture.destroy();
    expect(menu.hasAttribute('inert')).toBeFalse();
  });

  it('schließt ein offenes Modal und setzt den Fokus wieder auf den Titel', async () => {
    const modal = await modalCtrl.create({ component: LockedSheetComponent });
    await modal.present();

    await render();
    await modal.onDidDismiss();
    await settle();

    expect(await modalCtrl.getTop()).toBeUndefined();
    expect(document.activeElement).toBe(el().querySelector('.update-required__title'));
  });

  it('ein Sheet, das das Schließen verweigert, bleibt, ist aber inert und nicht fokussierbar', async () => {
    const modal = await modalCtrl.create({ component: LockedSheetComponent, canDismiss: false });
    await modal.present();

    await render();
    await settle();

    expect(await modalCtrl.getTop()).toBe(modal);
    expect(modal.parentElement).toBe(ionApp);
    expect(modal.hasAttribute('inert')).toBeTrue();
    const button = modal.querySelector<HTMLElement>('.locked-sheet-button')!;
    button.focus();
    expect(document.activeElement).not.toBe(button);

    fixture.destroy();
    await modal.dismiss();
  });

  it('ein während der Sperre geöffnetes Overlay bleibt inert, auch nach seiner Einblend-Animation', async () => {
    await render();
    const modal = await modalCtrl.create({ component: LockedSheetComponent });
    await modal.present();
    await settle();

    expect(modal.hasAttribute('inert')).toBeTrue();
    const button = modal.querySelector<HTMLElement>('.locked-sheet-button')!;
    button.focus();
    expect(document.activeElement).not.toBe(button);
    fixture.destroy();
    await modal.dismiss();
  });
});
