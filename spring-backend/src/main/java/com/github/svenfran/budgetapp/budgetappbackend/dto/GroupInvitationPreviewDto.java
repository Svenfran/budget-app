package com.github.svenfran.budgetapp.budgetappbackend.dto;

import com.github.svenfran.budgetapp.budgetappbackend.constants.InvitationStartResult;

import java.time.Instant;
import java.time.LocalDate;

/**
 * Vorschau einer Gruppe vor dem Beitritt per Einladungscode (DIV-125): nur die Angaben, die für die Entscheidung nötig
 * sind – keine IDs, keine E-Mail, keine Finanzdaten. {@code memberCount} zählt Owner und aktuelle Mitglieder,
 * {@code alreadyMember} ist für Owner und Mitglieder {@code true}.
 * <p>
 * DIV-134: Beteiligungsbeginn für diesen Nutzer ({@code costShareStart}, {@code startResult}, {@code confirmationRequired};
 * bei {@code CONFLICT_EARLIER_MEMBERSHIP} zusätzlich {@code requestedCostShareStart} und {@code previousMembershipEnd}).
 * Für Owner und Mitglieder leer bzw. {@code false}. Alle Felder stehen immer im JSON, auch als {@code null}.
 */
public class GroupInvitationPreviewDto {

    private String groupName;
    private String ownerName;
    private String currencyCode;
    private int memberCount;
    private Instant expiresAt;
    private boolean alreadyMember;
    private LocalDate costShareStart;
    private boolean confirmationRequired;
    private InvitationStartResult startResult;
    private LocalDate requestedCostShareStart;
    private LocalDate previousMembershipEnd;

    public GroupInvitationPreviewDto(String groupName, String ownerName, String currencyCode, int memberCount,
                                     Instant expiresAt, boolean alreadyMember) {
        this.groupName = groupName;
        this.ownerName = ownerName;
        this.currencyCode = currencyCode;
        this.memberCount = memberCount;
        this.expiresAt = expiresAt;
        this.alreadyMember = alreadyMember;
    }

    public GroupInvitationPreviewDto() {
    }

    public String getGroupName() {
        return groupName;
    }

    public void setGroupName(String groupName) {
        this.groupName = groupName;
    }

    public String getOwnerName() {
        return ownerName;
    }

    public void setOwnerName(String ownerName) {
        this.ownerName = ownerName;
    }

    public String getCurrencyCode() {
        return currencyCode;
    }

    public void setCurrencyCode(String currencyCode) {
        this.currencyCode = currencyCode;
    }

    public int getMemberCount() {
        return memberCount;
    }

    public void setMemberCount(int memberCount) {
        this.memberCount = memberCount;
    }

    public Instant getExpiresAt() {
        return expiresAt;
    }

    public void setExpiresAt(Instant expiresAt) {
        this.expiresAt = expiresAt;
    }

    public boolean isAlreadyMember() {
        return alreadyMember;
    }

    public void setAlreadyMember(boolean alreadyMember) {
        this.alreadyMember = alreadyMember;
    }

    public LocalDate getCostShareStart() {
        return costShareStart;
    }

    public void setCostShareStart(LocalDate costShareStart) {
        this.costShareStart = costShareStart;
    }

    public boolean isConfirmationRequired() {
        return confirmationRequired;
    }

    public void setConfirmationRequired(boolean confirmationRequired) {
        this.confirmationRequired = confirmationRequired;
    }

    public InvitationStartResult getStartResult() {
        return startResult;
    }

    public void setStartResult(InvitationStartResult startResult) {
        this.startResult = startResult;
    }

    public LocalDate getRequestedCostShareStart() {
        return requestedCostShareStart;
    }

    public void setRequestedCostShareStart(LocalDate requestedCostShareStart) {
        this.requestedCostShareStart = requestedCostShareStart;
    }

    public LocalDate getPreviousMembershipEnd() {
        return previousMembershipEnd;
    }

    public void setPreviousMembershipEnd(LocalDate previousMembershipEnd) {
        this.previousMembershipEnd = previousMembershipEnd;
    }
}
