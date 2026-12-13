package com.github.svenfran.budgetapp.budgetappbackend.constants;

/** Warum eine Gruppeneinladung beendet wurde (DIV-125, Spalte {@code group_invitation.revoke_reason}, max. 20 Zeichen). */
public enum InvitationRevokeReason {
    /** Der Admin hat die Einladung widerrufen. */
    REVOKED,
    /** Beim Erstellen ersetzt: abgelaufen, nicht mehr entschlüsselbar (F4) oder ausdrücklich per {@code replaceExisting} (DIV-134). */
    REPLACED,
    /** Beim Owner-Wechsel widerrufen (E3). */
    OWNER_CHANGED
}
