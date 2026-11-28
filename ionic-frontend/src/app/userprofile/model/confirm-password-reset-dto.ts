/** Schritt 2 des Passwort-Resets (DIV-121) ↔ Backend `PasswordResetConfirmDto`. */
export interface ConfirmPasswordResetDto {
    email: string;
    code: string;
    newPassword: string;
}
