package com.github.svenfran.budgetapp.budgetappbackend.constants;

/** Einstellung des Beteiligungsbeginns beim Erstellen eines Einladungscodes (DIV-134). */
public enum CostShareMode {
    /** Ab Beitritt: gespeichert als {@code cost_share_start = NULL}, Beginn ist der Beitrittstag. */
    JOIN_DATE,
    /** Ab Gruppenbeginn: der Server setzt {@code group.startDate}. */
    GROUP_START,
    /** Ab individuellem Datum {@code costShareStart}, geprüft gegen {@code [group.startDate, heute (UTC)]}. */
    CUSTOM
}
