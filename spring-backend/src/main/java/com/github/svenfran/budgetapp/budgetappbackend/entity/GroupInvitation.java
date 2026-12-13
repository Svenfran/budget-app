package com.github.svenfran.budgetapp.budgetappbackend.entity;

import com.github.svenfran.budgetapp.budgetappbackend.constants.InvitationRevokeReason;

import javax.persistence.*;
import java.time.LocalDate;
import java.time.LocalDateTime;

/**
 * Einladungscode einer Gruppe (DIV-125). Der Code selbst steht nur als HMAC-Hash in {@code codeHash} (Lookup) und
 * verschlüsselt in {@code codeEncrypted} (Wiederanzeige für den Admin), siehe {@code helper.GroupInvitationCodes}.
 * <p>
 * Gruppe und Ersteller sind bewusst skalare IDs statt Assoziationen: Das Laden einer Einladung darf keinen
 * Gruppenzustand vor der Gruppensperre in den Persistence Context holen. Zeilen werden nicht überschrieben, sondern
 * beendet ({@link #end}); höchstens eine nicht beendete Zeile je Gruppe (partieller Unique-Index). Aktiv, solange nicht
 * beendet und {@code expiresAt} nicht erreicht. Zeiten in UTC.
 */
@Entity
@Table(name = "group_invitation")
public class GroupInvitation {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    @Column(name = "id", nullable = false)
    private Long id;

    @Column(name = "group_id", nullable = false)
    private Long groupId;

    @Column(name = "code_hash", nullable = false, unique = true, length = 64)
    private String codeHash;

    @Column(name = "code_encrypted", nullable = false, length = 128)
    private String codeEncrypted;

    @Column(name = "created_by_user_id", nullable = false)
    private Long createdByUserId;

    @Column(name = "created_at", nullable = false)
    private LocalDateTime createdAt;

    @Column(name = "expires_at", nullable = false)
    private LocalDateTime expiresAt;

    @Column(name = "revoked_at")
    private LocalDateTime revokedAt;

    @Enumerated(EnumType.STRING)
    @Column(name = "revoke_reason", length = 20)
    private InvitationRevokeReason revokeReason;

    /** Beteiligungsbeginn (DIV-134): {@code null} = ab Beitritt, sonst fester UTC-Tag; während der Gültigkeit unveränderlich. */
    @Column(name = "cost_share_start", updatable = false)
    private LocalDate costShareStart;

    public GroupInvitation() {
    }

    /** Abgelaufen, sobald {@code now} die Ablaufzeit erreicht (Grenzfall {@code expiresAt == now} zählt als abgelaufen). */
    public boolean isExpiredAt(LocalDateTime now) {
        return !expiresAt.isAfter(now);
    }

    public boolean isEnded() {
        return revokedAt != null;
    }

    /** Weder beendet noch abgelaufen. */
    public boolean isActiveAt(LocalDateTime now) {
        return !isEnded() && !isExpiredAt(now);
    }

    /** Beendet die Einladung; eine bereits beendete bleibt unverändert. */
    public void end(LocalDateTime now, InvitationRevokeReason reason) {
        if (isEnded()) {
            return;
        }
        this.revokedAt = now;
        this.revokeReason = reason;
    }

    public Long getId() {
        return id;
    }

    public void setId(Long id) {
        this.id = id;
    }

    public Long getGroupId() {
        return groupId;
    }

    public void setGroupId(Long groupId) {
        this.groupId = groupId;
    }

    public String getCodeHash() {
        return codeHash;
    }

    public void setCodeHash(String codeHash) {
        this.codeHash = codeHash;
    }

    public String getCodeEncrypted() {
        return codeEncrypted;
    }

    public void setCodeEncrypted(String codeEncrypted) {
        this.codeEncrypted = codeEncrypted;
    }

    public Long getCreatedByUserId() {
        return createdByUserId;
    }

    public void setCreatedByUserId(Long createdByUserId) {
        this.createdByUserId = createdByUserId;
    }

    public LocalDateTime getCreatedAt() {
        return createdAt;
    }

    public void setCreatedAt(LocalDateTime createdAt) {
        this.createdAt = createdAt;
    }

    public LocalDateTime getExpiresAt() {
        return expiresAt;
    }

    public void setExpiresAt(LocalDateTime expiresAt) {
        this.expiresAt = expiresAt;
    }

    public LocalDateTime getRevokedAt() {
        return revokedAt;
    }

    public void setRevokedAt(LocalDateTime revokedAt) {
        this.revokedAt = revokedAt;
    }

    public InvitationRevokeReason getRevokeReason() {
        return revokeReason;
    }

    public void setRevokeReason(InvitationRevokeReason revokeReason) {
        this.revokeReason = revokeReason;
    }

    public LocalDate getCostShareStart() {
        return costShareStart;
    }

    public void setCostShareStart(LocalDate costShareStart) {
        this.costShareStart = costShareStart;
    }

    /** Ohne {@code codeHash} und {@code codeEncrypted}: Code-Ableitungen gehören nicht ins Log. */
    @Override
    public String toString() {
        return "GroupInvitation{" +
                "id=" + id +
                ", groupId=" + groupId +
                ", createdByUserId=" + createdByUserId +
                ", createdAt=" + createdAt +
                ", expiresAt=" + expiresAt +
                ", revokedAt=" + revokedAt +
                ", revokeReason=" + revokeReason +
                ", costShareStart=" + costShareStart +
                '}';
    }
}
