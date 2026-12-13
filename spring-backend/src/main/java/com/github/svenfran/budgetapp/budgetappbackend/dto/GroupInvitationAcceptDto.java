package com.github.svenfran.budgetapp.budgetappbackend.dto;

import java.time.LocalDate;

/**
 * Request für den Beitritt per Einladungscode (DIV-134): wie {@link GroupInvitationCodeDto}, dazu optional der in der
 * Vorschau angezeigte und vom Nutzer bestätigte Beteiligungsbeginn ({@code "YYYY-MM-DD"}). Bei einem Code mit festem
 * Datum muss er dem neu ermittelten Beginn entsprechen, sonst 409; bei „ab Beitritt“ wird er ignoriert. Er setzt nie
 * selbst das Datum.
 */
public class GroupInvitationAcceptDto extends GroupInvitationCodeDto {

    private LocalDate confirmedCostShareStart;

    public GroupInvitationAcceptDto(String code, LocalDate confirmedCostShareStart) {
        super(code);
        this.confirmedCostShareStart = confirmedCostShareStart;
    }

    public GroupInvitationAcceptDto() {
    }

    public LocalDate getConfirmedCostShareStart() {
        return confirmedCostShareStart;
    }

    public void setConfirmedCostShareStart(LocalDate confirmedCostShareStart) {
        this.confirmedCostShareStart = confirmedCostShareStart;
    }

    /** Ohne {@code code}: der Code gehört nicht ins Log. */
    @Override
    public String toString() {
        return "GroupInvitationAcceptDto{confirmedCostShareStart=" + confirmedCostShareStart + '}';
    }
}
