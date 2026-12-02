package com.github.svenfran.budgetapp.budgetappbackend.service;

import com.github.svenfran.budgetapp.budgetappbackend.config.ClientIp;
import com.github.svenfran.budgetapp.budgetappbackend.constants.LoginAttemptScope;
import com.github.svenfran.budgetapp.budgetappbackend.constants.LoginRateLimitMode;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.TooManyGroupInvitationAttemptsException;
import com.github.svenfran.budgetapp.budgetappbackend.helper.LoginAttemptKeys;
import com.github.svenfran.budgetapp.budgetappbackend.repository.LoginAttemptRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Clock;
import java.time.Duration;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.Collections;
import java.util.EnumMap;
import java.util.EnumSet;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * Rate-Limit für Vorschau und Beitritt per Einladungscode (DIV-125), Muster {@link PasswordResetRateLimiter} und
 * dieselbe Tabelle {@code login_attempt} mit eigenen Scopes: {@code INVITE_ACCOUNT} je User-ID (stabil, eine
 * E-Mail-Änderung setzt das Budget nicht zurück) und {@code INVITE_IP} je Client-IP. Jeder Versuch zählt – gültiger
 * oder ungültiger Code, Vorschau und Beitritt aus demselben Budget. Feste Fenster, Upsert in Sperrreihenfolge in einer
 * eigenen Transaktion, Rollback bei Überschreitung (abgewiesene Versuche zählen nicht).
 * <p>
 * Muss außerhalb einer laufenden Transaktion aufgerufen werden (Fassade {@link GroupJoinService}): Nur dann committet
 * der Zähler unabhängig davon, ob der anschließende Versuch scheitert. Eigener Modus
 * ({@code app.security.group-invitation-rate-limit.mode}, ENFORCE|OBSERVE|OFF). Logs nur mit User-ID und IP-Pseudonym.
 */
@Service
public class GroupInvitationRateLimiter {

    private static final Logger LOG = LoggerFactory.getLogger(GroupInvitationRateLimiter.class);

    private static final String PROPERTY_PREFIX = "app.security.group-invitation-rate-limit.";

    /** Scopes in Sperrreihenfolge ({@link LoginAttemptScope}). */
    static final Set<LoginAttemptScope> INVITE_SCOPES =
            Collections.unmodifiableSet(EnumSet.of(LoginAttemptScope.INVITE_ACCOUNT, LoginAttemptScope.INVITE_IP));

    private final LoginAttemptRepository repository;
    private final LoginAttemptKeys keys;
    private final TransactionTemplate transaction;
    private final Clock clock;
    private final LoginRateLimitMode mode;
    private final Duration window;
    private final Map<LoginAttemptScope, Integer> limits;
    private final int cleanupBatchSize;

    @Autowired
    public GroupInvitationRateLimiter(LoginAttemptRepository repository, LoginAttemptKeys keys,
                                      PlatformTransactionManager transactionManager, Clock clock,
                                      @Value("${app.security.group-invitation-rate-limit.mode}") String mode,
                                      @Value("${app.security.group-invitation-rate-limit.window}") String window,
                                      @Value("${app.security.group-invitation-rate-limit.account-limit}") int accountLimit,
                                      @Value("${app.security.group-invitation-rate-limit.ip-limit}") int ipLimit) {
        this(repository, keys, transactionManager, clock, mode, window, accountLimit, ipLimit,
                LoginRateLimiter.DEFAULT_CLEANUP_BATCH_SIZE);
    }

    /** Wie der Spring-Konstruktor, mit wählbarer Batchgröße des Aufräumens (Tests). */
    GroupInvitationRateLimiter(LoginAttemptRepository repository, LoginAttemptKeys keys,
                               PlatformTransactionManager transactionManager, Clock clock, String mode, String window,
                               int accountLimit, int ipLimit, int cleanupBatchSize) {
        this.repository = repository;
        this.keys = keys;
        this.transaction = new TransactionTemplate(transactionManager);
        this.clock = clock;
        this.mode = LoginRateLimiter.parseMode(PROPERTY_PREFIX + "mode", mode);
        this.window = LoginRateLimiter.parseWindow(PROPERTY_PREFIX + "window", window);
        this.limits = new EnumMap<>(Map.of(
                LoginAttemptScope.INVITE_ACCOUNT, LoginRateLimiter.requirePositive(PROPERTY_PREFIX + "account-limit", accountLimit),
                LoginAttemptScope.INVITE_IP, LoginRateLimiter.requirePositive(PROPERTY_PREFIX + "ip-limit", ipLimit)));
        this.cleanupBatchSize = LoginRateLimiter.requirePositive("group invitation rate limit cleanup batch size", cleanupBatchSize);
    }

    /** Zählt einen Versuch (Vorschau oder Beitritt) für Nutzer und Client-IP; 429 im Modus ENFORCE bei Überschreitung. */
    public void acquire(long userId, ClientIp client) throws TooManyGroupInvitationAttemptsException {
        if (mode == LoginRateLimitMode.OFF) {
            return;
        }
        var clientIp = client.address();
        var now = now();
        var threshold = now.minus(window);

        var exceeded = Objects.requireNonNull(transaction.execute(status -> {
            var over = new EnumMap<LoginAttemptScope, Long>(LoginAttemptScope.class);
            for (var scope : INVITE_SCOPES) {
                var count = repository.increment(scope, keys.inviteKeyHash(scope, userId, clientIp), now, threshold);
                if (count.attempts() > limits.get(scope)) {
                    over.put(scope, LoginRateLimiter.retryAfterSeconds(count.windowStart().plus(window), now));
                }
            }
            if (!over.isEmpty()) {
                // Abgewiesene Versuche zählen nicht: alle Upserts dieser Transaktion zurückrollen
                status.setRollbackOnly();
            }
            return over;
        }));
        if (exceeded.isEmpty()) {
            return;
        }

        var retryAfter = exceeded.values().stream().mapToLong(Long::longValue).max().orElseThrow();
        var scopeNames = exceeded.keySet().stream().map(Enum::name).collect(Collectors.joining(","));
        var ip = keys.ipPseudonym(clientIp);
        var ipSource = client.source().logValue();
        if (mode == LoginRateLimitMode.OBSERVE) {
            LOG.warn("event=group_invitation_rate_limit_would_block scope={} userId={} ip={} ipSource={} retryAfter={}",
                    scopeNames, userId, ip, ipSource, retryAfter);
            return;
        }
        LOG.warn("event=group_invitation_rate_limited scope={} userId={} ip={} ipSource={} retryAfter={}",
                scopeNames, userId, ip, ipSource, retryAfter);
        throw new TooManyGroupInvitationAttemptsException(retryAfter);
    }

    /** Löscht abgelaufene Fenster der Einladungs-Scopes in Batches (je Batch eine eigene Transaktion). */
    @Scheduled(cron = "${task.clearLoginAttempts.schedule}")
    public void deleteExpiredAttempts() {
        var threshold = now().minus(window);
        int total = 0;
        int deleted;
        do {
            deleted = Objects.requireNonNull(transaction.execute(status ->
                    repository.deleteExpiredBatch(INVITE_SCOPES, threshold, cleanupBatchSize)));
            total += deleted;
        } while (deleted == cleanupBatchSize);
        if (total > 0) {
            LOG.info("event=group_invitation_attempts_cleanup deleted={}", total);
        }
    }

    private LocalDateTime now() {
        return LocalDateTime.ofInstant(clock.instant(), ZoneOffset.UTC);
    }
}
