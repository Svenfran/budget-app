package com.github.svenfran.budgetapp.budgetappbackend.exceptions;

import com.github.svenfran.budgetapp.budgetappbackend.constants.ApiErrorCode;

/**
 * Rate-Limit für Vorschau und Beitritt per Einladungscode überschritten (DIV-125); wird auf HTTP 429 mit
 * {@code Retry-After} abgebildet. Nennt nicht, welches Limit gegriffen hat. Eigener Statushandler, daher liefert die
 * Exception ihren Fehlercode selbst ({@link ApiErrorInfo}).
 */
public class TooManyGroupInvitationAttemptsException extends Exception implements ApiErrorInfo {

    private final long retryAfterSeconds;

    public TooManyGroupInvitationAttemptsException(long retryAfterSeconds) {
        super("Too many invitation attempts");
        this.retryAfterSeconds = retryAfterSeconds;
    }

    public long getRetryAfterSeconds() {
        return retryAfterSeconds;
    }

    @Override
    public ApiErrorCode getErrorCode() {
        return ApiErrorCode.TOO_MANY_INVITATION_ATTEMPTS;
    }
}
