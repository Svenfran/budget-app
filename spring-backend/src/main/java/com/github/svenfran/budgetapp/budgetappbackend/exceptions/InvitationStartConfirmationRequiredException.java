package com.github.svenfran.budgetapp.budgetappbackend.exceptions;

import com.github.svenfran.budgetapp.budgetappbackend.constants.ApiErrorCode;
import com.github.svenfran.budgetapp.budgetappbackend.constants.InvitationStartResult;

import java.time.LocalDate;
import java.util.Map;

/**
 * Beitritt mit festem Beteiligungsbeginn ohne passende Bestätigung (DIV-134, E20) → 409
 * {@code INVITATION_START_CONFIRMATION_REQUIRED}; {@code details} nennt den neu ermittelten Beginn und das Ergebnis,
 * damit die App erneut fragen kann.
 */
public class InvitationStartConfirmationRequiredException extends Exception implements ApiErrorInfo {

    private final LocalDate costShareStart;
    private final InvitationStartResult startResult;

    public InvitationStartConfirmationRequiredException(LocalDate costShareStart, InvitationStartResult startResult) {
        super("Invitation start confirmation required");
        this.costShareStart = costShareStart;
        this.startResult = startResult;
    }

    @Override
    public ApiErrorCode getErrorCode() {
        return ApiErrorCode.INVITATION_START_CONFIRMATION_REQUIRED;
    }

    @Override
    public Map<String, Object> getErrorDetails() {
        return Map.of("costShareStart", costShareStart, "startResult", startResult.name());
    }
}
