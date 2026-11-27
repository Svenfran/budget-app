package com.github.svenfran.budgetapp.budgetappbackend.dto;

import com.github.svenfran.budgetapp.budgetappbackend.validator.ValidEmail;

import javax.validation.constraints.NotEmpty;
import javax.validation.constraints.NotNull;

/**
 * Schritt 2 des Passwort-Resets (DIV-121): Adresse, Einmal-Code aus der Mail und neues Passwort. Code und Passwort
 * prüft der Service (zählt bzw. Passwortregel), nicht Bean Validation. Bewusst ohne {@code toString}: Code und Passwort
 * dürfen nicht ins Log.
 */
public class PasswordResetConfirmDto {

    @ValidEmail
    @NotNull
    @NotEmpty
    private String email;

    private String code;

    private String newPassword;

    public PasswordResetConfirmDto() {
    }

    public PasswordResetConfirmDto(String email, String code, String newPassword) {
        this.email = email;
        this.code = code;
        this.newPassword = newPassword;
    }

    public String getEmail() {
        return email;
    }

    public void setEmail(String email) {
        this.email = email;
    }

    public String getCode() {
        return code;
    }

    public void setCode(String code) {
        this.code = code;
    }

    public String getNewPassword() {
        return newPassword;
    }

    public void setNewPassword(String newPassword) {
        this.newPassword = newPassword;
    }
}
