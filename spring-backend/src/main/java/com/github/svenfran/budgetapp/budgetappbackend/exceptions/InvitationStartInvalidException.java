package com.github.svenfran.budgetapp.budgetappbackend.exceptions;

/**
 * Der Beteiligungsbeginn ist für diesen Nutzer nicht ermittelbar (DIV-134, E19) → 409 {@code INVITATION_START_INVALID}:
 * festes Datum des Codes außerhalb {@code [group.startDate, heute]} oder inkonsistente Mitgliedschaftshistorie. Ohne
 * Alternative; den Grund nennt nur das Log.
 */
public class InvitationStartInvalidException extends Exception {
    public InvitationStartInvalidException() {
        super("Invitation cannot be used");
    }
}
