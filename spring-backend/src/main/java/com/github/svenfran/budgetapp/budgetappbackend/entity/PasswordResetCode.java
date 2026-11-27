package com.github.svenfran.budgetapp.budgetappbackend.entity;

import javax.persistence.*;
import java.time.LocalDateTime;

/**
 * Einmal-Code des Passwort-Resets (DIV-121); höchstens einer je Nutzer. Der Code selbst steht nur als HMAC-Hash in
 * {@code codeHash} ({@code helper.PasswordResetCodeHasher}). Gültig, solange {@code usedAt} leer und {@code expiresAt}
 * nicht erreicht ist; nach {@code maxAttempts} Fehlversuchen gesperrt. Zugriffe nur unter der Sperre der Nutzerzeile.
 * Zeiten in UTC.
 */
@Entity
@Table(name = "password_reset_code")
public class PasswordResetCode {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    @Column(name = "id", nullable = false)
    private Long id;

    @Column(name = "user_id", nullable = false, unique = true)
    private Long userId;

    @Column(name = "code_hash", nullable = false, length = 64)
    private String codeHash;

    @Column(name = "created_at", nullable = false)
    private LocalDateTime createdAt;

    @Column(name = "expires_at", nullable = false)
    private LocalDateTime expiresAt;

    @Column(name = "used_at")
    private LocalDateTime usedAt;

    @Column(name = "failed_attempts", nullable = false)
    private int failedAttempts;

    public PasswordResetCode() {
    }

    /** Abgelaufen, sobald {@code now} die Ablaufzeit erreicht (Grenzfall {@code expiresAt == now} zählt als abgelaufen). */
    public boolean isExpiredAt(LocalDateTime now) {
        return !expiresAt.isAfter(now);
    }

    public Long getId() {
        return id;
    }

    public void setId(Long id) {
        this.id = id;
    }

    public Long getUserId() {
        return userId;
    }

    public void setUserId(Long userId) {
        this.userId = userId;
    }

    public String getCodeHash() {
        return codeHash;
    }

    public void setCodeHash(String codeHash) {
        this.codeHash = codeHash;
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

    public LocalDateTime getUsedAt() {
        return usedAt;
    }

    public void setUsedAt(LocalDateTime usedAt) {
        this.usedAt = usedAt;
    }

    public int getFailedAttempts() {
        return failedAttempts;
    }

    public void setFailedAttempts(int failedAttempts) {
        this.failedAttempts = failedAttempts;
    }

    /** Ohne {@code codeHash}: der Hash gehört nicht ins Log. */
    @Override
    public String toString() {
        return "PasswordResetCode{" +
                "id=" + id +
                ", userId=" + userId +
                ", createdAt=" + createdAt +
                ", expiresAt=" + expiresAt +
                ", usedAt=" + usedAt +
                ", failedAttempts=" + failedAttempts +
                '}';
    }
}
