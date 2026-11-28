package com.github.svenfran.budgetapp.budgetappbackend.exceptions;

/**
 * Bestätigung des Passwort-Resets abgelehnt (DIV-121): falscher, abgelaufener, verwendeter oder ersetzter Code, kein
 * Code angefordert oder unbekannte Adresse – bewusst ein einheitlicher Fehler (keine Enumeration); der Grund steht nur
 * im Log. HTTP 400.
 */
public class InvalidPasswordResetCodeException extends Exception {
    public InvalidPasswordResetCodeException() {
        super("Invalid or expired password reset code");
    }
}
