package com.github.svenfran.budgetapp.budgetappbackend.dto;

import java.time.Instant;
import java.time.LocalDate;

/**
 * Aktive Einladung einer Gruppe für den Admin (DIV-125): Code im Anzeigeformat {@code XXXX-XXXX}, Erstellungs- und
 * Ablaufzeitpunkt (ISO-8601, UTC) sowie Beteiligungsbeginn {@code costShareStart} (DIV-134: {@code "YYYY-MM-DD"},
 * {@code null} = ab Beitritt; immer im JSON enthalten, auch als {@code null}).
 */
public class GroupInvitationDto {

    private String code;
    private Instant createdAt;
    private Instant expiresAt;
    private LocalDate costShareStart;

    public GroupInvitationDto(String code, Instant createdAt, Instant expiresAt, LocalDate costShareStart) {
        this.code = code;
        this.createdAt = createdAt;
        this.expiresAt = expiresAt;
        this.costShareStart = costShareStart;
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

    public LocalDate getCostShareStart() {
        return costShareStart;
    }

    public void setCostShareStart(LocalDate costShareStart) {
        this.costShareStart = costShareStart;
    }

    /** Ohne {@code code}: der Code gehört nicht ins Log. */
    @Override
    public String toString() {
        return "GroupInvitationDto{createdAt=" + createdAt + ", expiresAt=" + expiresAt + ", costShareStart=" + costShareStart + '}';
    }
}
