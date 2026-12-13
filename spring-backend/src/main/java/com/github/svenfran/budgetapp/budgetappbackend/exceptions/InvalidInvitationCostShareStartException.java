package com.github.svenfran.budgetapp.budgetappbackend.exceptions;

/**
 * Ungültiger Body beim Erstellen eines Einladungscodes (DIV-134) → 400 {@code INVITATION_COST_SHARE_START_INVALID}:
 * fehlender {@code costShareMode}, {@code CUSTOM} ohne Datum oder außerhalb {@code [group.startDate, heute (UTC)]},
 * {@code costShareStart} zu einem anderen Modus.
 */
public class InvalidInvitationCostShareStartException extends Exception {
    public InvalidInvitationCostShareStartException() {
        super("Invalid invitation cost share start");
    }
}
