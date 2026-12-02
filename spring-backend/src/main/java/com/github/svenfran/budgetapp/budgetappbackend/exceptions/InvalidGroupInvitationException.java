package com.github.svenfran.budgetapp.budgetappbackend.exceptions;

/**
 * Einladungscode unbekannt, formal ungültig oder leer bzw. die Gruppe existiert nicht mehr (DIV-125). HTTP 404
 * {@code INVITATION_INVALID}. Die Message enthält den Code nie.
 */
public class InvalidGroupInvitationException extends Exception {
    public InvalidGroupInvitationException() {
        super("Invalid invitation code");
    }
}
