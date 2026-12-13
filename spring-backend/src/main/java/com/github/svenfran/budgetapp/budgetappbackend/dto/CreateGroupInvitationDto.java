package com.github.svenfran.budgetapp.budgetappbackend.dto;

import com.github.svenfran.budgetapp.budgetappbackend.constants.CostShareMode;

import java.time.LocalDate;

/**
 * Optionaler Body von {@code POST /api/groups/{groupId}/invitation} (DIV-134). Ohne Body gilt das bisherige Verhalten
 * (ältere Apps): ein aktiver Code wird unverändert zurückgegeben. {@code costShareMode} ist Pflicht, sobald ein Body
 * gesendet wird; {@code costShareStart} nur bei {@link CostShareMode#CUSTOM}; {@code replaceExisting} ersetzt einen
 * aktiven Code ausdrücklich.
 */
public class CreateGroupInvitationDto {

    private CostShareMode costShareMode;
    private LocalDate costShareStart;
    private Boolean replaceExisting;

    public CreateGroupInvitationDto(CostShareMode costShareMode, LocalDate costShareStart, Boolean replaceExisting) {
        this.costShareMode = costShareMode;
        this.costShareStart = costShareStart;
        this.replaceExisting = replaceExisting;
    }

    public CreateGroupInvitationDto() {
    }

    public CostShareMode getCostShareMode() {
        return costShareMode;
    }

    public void setCostShareMode(CostShareMode costShareMode) {
        this.costShareMode = costShareMode;
    }

    public LocalDate getCostShareStart() {
        return costShareStart;
    }

    public void setCostShareStart(LocalDate costShareStart) {
        this.costShareStart = costShareStart;
    }

    public Boolean getReplaceExisting() {
        return replaceExisting;
    }

    public void setReplaceExisting(Boolean replaceExisting) {
        this.replaceExisting = replaceExisting;
    }

    @Override
    public String toString() {
        return "CreateGroupInvitationDto{costShareMode=" + costShareMode + ", costShareStart=" + costShareStart
                + ", replaceExisting=" + replaceExisting + '}';
    }
}
