package com.github.svenfran.budgetapp.budgetappbackend.exceptions;

import com.github.svenfran.budgetapp.budgetappbackend.constants.ApiErrorCode;

/**
 * Passwort-Reset abgewiesen (DIV-121): Code nach zu vielen Fehlversuchen gesperrt oder Rate-Limit für Anfordern bzw.
 * Bestätigen überschritten; wird auf HTTP 429 mit {@code Retry-After} abgebildet. Nennt nicht, was gegriffen hat.
 * Eigener Statushandler, daher liefert die Exception ihren Fehlercode selbst ({@link ApiErrorInfo}, DIV-108).
 */
public class TooManyPasswordResetAttemptsException extends Exception implements ApiErrorInfo {

    private final long retryAfterSeconds;

    public TooManyPasswordResetAttemptsException(long retryAfterSeconds) {
        super("Too many password reset attempts");
        this.retryAfterSeconds = retryAfterSeconds;
    }

    public long getRetryAfterSeconds() {
        return retryAfterSeconds;
    }

    @Override
    public ApiErrorCode getErrorCode() {
        return ApiErrorCode.TOO_MANY_PASSWORD_RESET_ATTEMPTS;
    }
}
