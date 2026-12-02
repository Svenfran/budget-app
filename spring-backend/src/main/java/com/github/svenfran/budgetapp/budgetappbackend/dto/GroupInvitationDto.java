package com.github.svenfran.budgetapp.budgetappbackend.dto;

import java.time.Instant;

/**
 * Aktive Einladung einer Gruppe für den Admin (DIV-125): Code im Anzeigeformat {@code XXXX-XXXX}, Erstellungs- und
 * Ablaufzeitpunkt (ISO-8601, UTC).
 */
public class GroupInvitationDto {

    private String code;
    private Instant createdAt;
    private Instant expiresAt;

    public GroupInvitationDto(String code, Instant createdAt, Instant expiresAt) {
        this.code = code;
        this.createdAt = createdAt;
        this.expiresAt = expiresAt;
    }

    public GroupInvitationDto() {
    }

    public String getCode() {
        return code;
    }

    public void setCode(String code) {
        this.code = code;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public void setCreatedAt(Instant createdAt) {
        this.createdAt = createdAt;
    }

    public Instant getExpiresAt() {
        return expiresAt;
    }

    public void setExpiresAt(Instant expiresAt) {
        this.expiresAt = expiresAt;
    }

    /** Ohne {@code code}: der Code gehört nicht ins Log. */
    @Override
    public String toString() {
        return "GroupInvitationDto{createdAt=" + createdAt + ", expiresAt=" + expiresAt + '}';
    }
}
