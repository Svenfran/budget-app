package com.github.svenfran.budgetapp.budgetappbackend.exceptions;

/**
 * Einladungscode gehört zu einer abgelaufenen oder widerrufenen Einladung (DIV-125). HTTP 410
 * {@code INVITATION_EXPIRED}. Die Message enthält den Code nie.
 */
public class GroupInvitationExpiredException extends Exception {
    public GroupInvitationExpiredException() {
        super("Invitation expired or revoked");
    }
}
