package com.github.svenfran.budgetapp.budgetappbackend.service.auth;

import com.github.svenfran.budgetapp.budgetappbackend.service.PasswordResetCodeService;

/**
 * Ergebnis von {@link PasswordResetCodeService#confirm} (DIV-121). Der Service wirft bei Ablehnung keine Exception,
 * damit ein gezählter Fehlversuch sicher committet wird; erst die Fassade außerhalb der Transaktion übersetzt
 * {@link Invalid} bzw. {@link Locked} in eine HTTP-Antwort.
 */
public sealed interface PasswordResetResult {

    /** Passwort gesetzt, Code verbraucht, alle Sessions widerrufen; Daten für die Bestätigungsmail. */
    record Success(Long userId, String userName, String email) implements PasswordResetResult {
    }

    /**
     * Abgelehnt (nach außen einheitlich 400); {@code reason} und {@code failedAttempts} (Stand nach diesem Versuch,
     * 0 ohne Code) nur für Logs und Tests.
     */
    record Invalid(Reason reason, int failedAttempts) implements PasswordResetResult {
    }

    /** Code nach zu vielen Fehlversuchen gesperrt (429); Retry-After = Restlaufzeit des Codes. */
    record Locked(long retryAfterSeconds, int failedAttempts) implements PasswordResetResult {
    }

    enum Reason {
        /** Keine (aktive) Nutzerzeile zur Adresse – unbekannt oder gelöscht (anonymisiert). */
        UNKNOWN_ACCOUNT,
        /** Kein Code angefordert bzw. Code verworfen (Kontolöschung, E-Mail-Änderung). */
        NO_CODE,
        USED,
        EXPIRED,
        /** Falscher oder formal ungültiger Code (zählt als Fehlversuch). */
        WRONG_CODE
    }
}
