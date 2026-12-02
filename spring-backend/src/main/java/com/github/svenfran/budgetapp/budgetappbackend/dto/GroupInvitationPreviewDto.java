package com.github.svenfran.budgetapp.budgetappbackend.dto;

import java.time.Instant;

/**
 * Vorschau einer Gruppe vor dem Beitritt per Einladungscode (DIV-125): nur die Angaben, die für die Entscheidung nötig
 * sind – keine IDs, keine E-Mail, keine Finanzdaten. {@code memberCount} zählt Owner und aktuelle Mitglieder,
 * {@code alreadyMember} ist für Owner und Mitglieder {@code true}.
 */
public class GroupInvitationPreviewDto {

    private String groupName;
    private String ownerName;
    private String currencyCode;
    private int memberCount;
    private Instant expiresAt;
    private boolean alreadyMember;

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
}
