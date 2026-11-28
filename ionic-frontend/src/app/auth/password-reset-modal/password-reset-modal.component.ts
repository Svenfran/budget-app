import { Component, Input, signal } from '@angular/core';
import { FormBuilder, FormGroup } from '@angular/forms';
import { ModalController } from '@ionic/angular';
import { TranslateService } from '@ngx-translate/core';
import { AlertService } from 'src/app/service/alert.service';
import { UserprofileService } from 'src/app/userprofile/service/userprofile.service';
import { createPasswordResetForm, normalizeResetCode } from './password-reset-form';

/** Rückgabe beim Schließen: `success` nach geändertem Passwort, ohne Daten bei Abbruch. */
export interface PasswordResetModalResult {
  success: boolean;
}

/**
 * Passwort-Reset Schritt 2 (DIV-121): Code aus der Mail und neues Passwort eingeben. Bei Erfolg schließt das Modal mit
 * `{ success: true }`; bei Fehlern (Hinweis zeigt der Service) bleibt es mit den Eingaben offen. „Code erneut senden“
 * fordert für dieselbe Adresse einen neuen Code an (der alte wird damit ungültig).
 */
@Component({
  selector: 'app-password-reset-modal',
  templateUrl: './password-reset-modal.component.html',
  styleUrls: ['./password-reset-modal.component.scss'],
  standalone: false,
})
export class PasswordResetModalComponent {

  @Input() email!: string;

  form: FormGroup;
  saving = signal(false);
  resending = signal(false);
  showPassword = signal(false);

  constructor(
    fb: FormBuilder,
    private userprofileService: UserprofileService,
    private modalCtrl: ModalController,
    private alertService: AlertService,
    private translate: TranslateService
  ) {
    this.form = createPasswordResetForm(fb);
  }

  get code() { return this.form.get('code'); }
  get newPassword() { return this.form.get('newPassword'); }
  get newPasswordConfirmed() { return this.form.get('newPasswordConfirmed'); }

  toggleShowPassword() {
    this.showPassword.update(show => !show);
  }

  // Absenden und „Code erneut senden“ sperren sich gegenseitig: ein neuer Code würde den eingegebenen ersetzen und die
  // laufende Bestätigung einen Fehlversuch kosten; nach erfolgreichem Reset wäre ein neuer Code überflüssig.
  submit() {
    if (this.saving() || this.resending()) return;
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    this.saving.set(true);
    this.userprofileService.confirmPasswordReset(
      { email: this.email, code: normalizeResetCode(this.form.value.code), newPassword: this.form.value.newPassword },
      () => this.modalCtrl.dismiss({ success: true } satisfies PasswordResetModalResult),
      () => this.saving.set(false));
  }

  resend() {
    if (this.resending() || this.saving()) return;
    this.resending.set(true);
    this.userprofileService.requestPasswordReset(this.email,
      () => {
        let header = this.translate.instant('alerts.reset_password.code_sent.header');
        let message = this.translate.instant('alerts.reset_password.code_sent.message', { email: this.email });
        this.alertService.showErrorAlert(header, message);
      },
      () => this.resending.set(false));
  }

  cancel() {
    this.modalCtrl.dismiss();
  }
}
