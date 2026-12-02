package com.github.svenfran.budgetapp.budgetappbackend.constants;

/**
 * Zähler-Scopes der Rate-Limits in der Tabelle {@code login_attempt}: Login (DIV-64) und Passwort-Reset (DIV-121).
 *
 * <p><b>Die Reihenfolge der Konstanten ist die verbindliche Sperrreihenfolge</b>: Jede Operation, die mehrere Scopes in
 * einer Transaktion bearbeitet (Reservieren und Freigeben), iteriert ihre Scope-Teilmenge in {@code values()}-Reihenfolge.
 * So können sich zwei solche Transaktionen auf denselben Zeilen nur gegenseitig warten lassen, aber keinen Deadlock
 * bilden. Nicht umsortieren, neue Scopes nur hinten anhängen (Name höchstens 20 Zeichen, Spalte {@code scope}).
 *
 * <p>Teilmengen: Login nutzt {@code IP, ACCOUNT, ACCOUNT_IP} ({@code LoginRateLimiter.LOGIN_SCOPES}), Reset-Anfordern
 * {@code RESET_REQ_ACCOUNT, RESET_REQ_IP}, Reset-Bestätigen {@code RESET_CONF_ACCOUNT, RESET_CONF_IP}
 * ({@code PasswordResetRateLimiter}), Einladungs-Vorschau/-Beitritt {@code INVITE_ACCOUNT, INVITE_IP}
 * ({@code GroupInvitationRateLimiter}, DIV-125; Schlüssel über {@code LoginAttemptKeys.inviteKeyHash}, Account = User-ID).
 * Keine Transaktion mischt die Scopes verschiedener Limiter; jeder Limiter räumt nur seine eigenen Scopes auf
 * (unterschiedliche Fensterlängen).
 */
public enum LoginAttemptScope {
    /** Login: Client-IP über alle Accounts (IPv6 auf /64 gekürzt). */
    IP,
    /** Login: normalisierte E-Mail über alle IPs. */
    ACCOUNT,
    /** Login: normalisierte E-Mail + Client-IP. */
    ACCOUNT_IP,
    /** Reset anfordern: normalisierte E-Mail (DIV-121). */
    RESET_REQ_ACCOUNT,
    /** Reset anfordern: Client-IP (DIV-121). */
    RESET_REQ_IP,
    /** Reset bestätigen: normalisierte E-Mail (DIV-121). */
    RESET_CONF_ACCOUNT,
    /** Reset bestätigen: Client-IP (DIV-121). */
    RESET_CONF_IP,
    /** Einladung prüfen/annehmen: User-ID (DIV-125). */
    INVITE_ACCOUNT,
    /** Einladung prüfen/annehmen: Client-IP (DIV-125). */
    INVITE_IP
}
