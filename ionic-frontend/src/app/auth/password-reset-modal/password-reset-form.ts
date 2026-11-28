import { AbstractControl, FormBuilder, FormGroup, ValidationErrors, ValidatorFn, Validators } from '@angular/forms';

/** Passwortregel wie bei Registrierung und Passwortwechsel (Backend: VerificationService.verifyNewPasswordIsValid). */
export const PASSWORD_MIN_LENGTH = 6;
export const NO_WHITESPACE = /^\S*$/;

/** Genau 6 Ziffern 0–9 (wie der Code aus der Mail, führende Nullen erlaubt). */
const RESET_CODE = /^[0-9]{6}$/;

/** Code ohne umgebende Leerzeichen (z. B. beim Einfügen aus der Mail); so wird er auch gesendet. */
export function normalizeResetCode(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** Fehler `invalidCode`, wenn der Code (ohne umgebende Leerzeichen) nicht aus genau 6 Ziffern besteht. */
export const resetCodeValidator: ValidatorFn = (control: AbstractControl): ValidationErrors | null => {
  const code = normalizeResetCode(control.value);
  if (code === '') {
    return null; // „required“ meldet Validators.required
  }
  return RESET_CODE.test(code) ? null : { invalidCode: true };
};

/** Gruppen-Validator: Fehler `mismatch`, wenn `newPassword` und `newPasswordConfirmed` verschieden sind. */
export const passwordsMatchValidator: ValidatorFn = (group: AbstractControl): ValidationErrors | null => {
  const password = group.get('newPassword')?.value;
  const confirmed = group.get('newPasswordConfirmed')?.value;
  return confirmed && password !== confirmed ? { mismatch: true } : null;
};

/** Formular des Reset-Modals (DIV-121): Code, neues Passwort, Wiederholung. */
export function createPasswordResetForm(fb: FormBuilder): FormGroup {
  return fb.group({
    code: ['', [Validators.required, resetCodeValidator]],
    newPassword: ['', [Validators.required, Validators.minLength(PASSWORD_MIN_LENGTH), Validators.pattern(NO_WHITESPACE)]],
    newPasswordConfirmed: ['', [Validators.required]],
  }, { validators: passwordsMatchValidator });
}
