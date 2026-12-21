import { CommonModule } from '@angular/common';
import {
  AfterViewInit, Component, ElementRef, EventEmitter, Input, OnDestroy, Output, ViewChild,
} from '@angular/core';
import {
  ActionSheetController, AlertController, IonicModule, LoadingController, ModalController, PopoverController,
  ToastController,
} from '@ionic/angular';
import { TranslateModule } from '@ngx-translate/core';
import { InertShield, shieldSiblings } from './inert-siblings';

/** Hinweis unter den Buttons: Download-Seite nicht geöffnet bzw. erneute Prüfung fehlgeschlagen. */
export type UpdateRequiredHint = 'open_failed' | 'recheck_failed' | null;

/**
 * Nicht überspringbarer Pflichtscreen (DIV-153): Vollbild über der ganzen App, gerendert als letztes Kind von
 * `ion-app` (außerhalb des Router-Outlets, also unabhängig von Route, Deep Link und Login). Beim Erscheinen schließt er
 * offene Ionic-Overlays (best effort) und macht alle übrigen Kinder von `ion-app` inert, auch später geöffnete
 * (`shieldSiblings`); ein Sheet, das das Schließen verweigert, bleibt so unbedienbar. Hardware-Back behandelt die
 * AppComponent.
 */
@Component({
  selector: 'app-update-required',
  templateUrl: './update-required.component.html',
  styleUrls: ['./update-required.component.scss'],
  standalone: true,
  imports: [CommonModule, IonicModule, TranslateModule],
})
export class UpdateRequiredComponent implements AfterViewInit, OnDestroy {
  /** `latestVersion` der neuen APK, z. B. `0.2.0`. */
  @Input() latestVersion: string | null = null;
  @Input() installedCode: number | null = null;
  @Input() downloadUrl: string | null = null;
  @Input() hint: UpdateRequiredHint = null;
  /** Erneute Prüfung läuft: Button gesperrt mit Spinner. */
  @Input() checking = false;
  @Output() update = new EventEmitter<void>();
  @Output() recheck = new EventEmitter<void>();

  @ViewChild('title') private title?: ElementRef<HTMLElement>;
  private shield: InertShield | null = null;

  constructor(
    private host: ElementRef<HTMLElement>,
    private alertCtrl: AlertController,
    private actionSheetCtrl: ActionSheetController,
    private popoverCtrl: PopoverController,
    private modalCtrl: ModalController,
    private loadingCtrl: LoadingController,
    private toastCtrl: ToastController,
  ) {}

  ngAfterViewInit(): void {
    const root = this.host.nativeElement.parentElement;
    if (root) this.shield = shieldSiblings(root, this.host.nativeElement);
    this.focusTitle();
    // Ionic gibt den Fokus beim Schließen an das auslösende Element zurück – danach erneut auf den Titel
    void this.dismissOpenOverlays().then(() => this.focusTitle());
  }

  private focusTitle(): void {
    if (this.shield) this.title?.nativeElement.focus();
  }

  ngOnDestroy(): void {
    this.shield?.release();
    this.shield = null;
  }

  /** Offene Overlays schließen; eines, das verweigert (`canDismiss`), bleibt – inert und unter dem Pflichtscreen. */
  private async dismissOpenOverlays(): Promise<void> {
    const controllers = [this.alertCtrl, this.actionSheetCtrl, this.popoverCtrl, this.modalCtrl, this.loadingCtrl,
      this.toastCtrl];
    for (const ctrl of controllers) {
      for (let i = 0; i < 10; i++) {
        const top = await ctrl.getTop();
        if (!top || !(await top.dismiss().catch(() => false))) break;
      }
    }
  }
}
