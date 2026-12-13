package com.github.svenfran.budgetapp.budgetappbackend.exceptions;

import com.github.svenfran.budgetapp.budgetappbackend.constants.ApiErrorCode;

import java.time.LocalDate;
import java.util.HashMap;
import java.util.Map;

/**
 * Die aktive Einladung hat einen anderen Beteiligungsbeginn als angefordert, und {@code replaceExisting} fehlt
 * (DIV-134, E18) → 409 {@code INVITATION_SETTINGS_CONFLICT}. {@code details.costShareStart} nennt die Einstellung des
 * aktiven Codes ({@code null} = ab Beitritt, der Schlüssel ist dann trotzdem enthalten). Nie den Code selbst.
 */
public class InvitationSettingsConflictException extends Exception implements ApiErrorInfo {

    private final LocalDate activeCostShareStart;

    public InvitationSettingsConflictException(LocalDate activeCostShareStart) {
        super("Active invitation has different settings");
        this.activeCostShareStart = activeCostShareStart;
    }

    public LocalDate getActiveCostShareStart() {
        return activeCostShareStart;
    }

    @Override
    public ApiErrorCode getErrorCode() {
        return ApiErrorCode.INVITATION_SETTINGS_CONFLICT;
    }

    @Override
    public Map<String, Object> getErrorDetails() {
        // HashMap statt Map.of: der Wert darf null sein (aktiver Code „ab Beitritt“)
        var details = new HashMap<String, Object>();
        details.put("costShareStart", activeCostShareStart);
        return details;
    }
}
