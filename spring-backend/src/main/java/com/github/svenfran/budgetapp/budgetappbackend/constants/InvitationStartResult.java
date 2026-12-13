package com.github.svenfran.budgetapp.budgetappbackend.constants;

/** Ergebnis der Ermittlung des Beteiligungsbeginns beim Beitritt per Code (DIV-134, E19). */
public enum InvitationStartResult {
    /** Code „ab Beitritt“: Beginn ist der heutige UTC-Tag, keine Bestätigung nötig. */
    JOIN_DATE,
    /** Festes Datum des Codes ist für diesen Nutzer zulässig: Beginn ist dieses Datum, Bestätigung nötig. */
    FIXED_DATE,
    /** Festes Datum liegt vor dem Ende einer früheren Mitgliedschaft: Beginn ist heute, Bestätigung nötig. */
    CONFLICT_EARLIER_MEMBERSHIP
}
