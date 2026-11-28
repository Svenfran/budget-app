package com.github.svenfran.budgetapp.budgetappbackend.service;

import com.github.svenfran.budgetapp.budgetappbackend.config.ClientIp;
import com.github.svenfran.budgetapp.budgetappbackend.constants.LoginAttemptScope;
import com.github.svenfran.budgetapp.budgetappbackend.constants.LoginRateLimitMode;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.TooManyPasswordResetAttemptsException;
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
 * Rate-Limit des Passwort-Resets (DIV-121), Muster wie {@link LoginRateLimiter} (DIV-64) und dieselbe Tabelle
 * {@code login_attempt} mit eigenen Scopes: Anfordern zählt je Adresse und Client-IP ({@code RESET_REQ_*}), Bestätigen
 * ebenso ({@code RESET_CONF_*}) – jeweils jeder Versuch, unabhängig davon, ob die Adresse existiert (keine
 * Enumeration). Feste Fenster, Upsert in Sperrreihenfolge in einer eigenen Transaktion, Rollback bei Überschreitung
 * (abgewiesene Versuche zählen nicht). Keine Freigabe nach Erfolg.
 *
 * <p>Eigener Modus ({@code app.security.password-reset-rate-limit.mode}, ENFORCE|OBSERVE|OFF). Das Versuchslimit je
 * Code ({@link PasswordResetCodeService}) gilt unabhängig davon immer. Die IP-Limits sind großzügig, damit eine falsch
 * erkannte Proxy-IP nicht alle Nutzer gemeinsam begrenzt; die Adress-Limits greifen unabhängig davon.
 */
@Service
public class PasswordResetRateLimiter {

    private static final Logger LOG = LoggerFactory.getLogger(PasswordResetRateLimiter.class);

    private static final String PROPERTY_PREFIX = "app.security.password-reset-rate-limit.";

    /** Scopes der beiden Schritte in Sperrreihenfolge ({@link LoginAttemptScope}). */
    static final Set<LoginAttemptScope> REQUEST_SCOPES =
            Collections.unmodifiableSet(EnumSet.of(LoginAttemptScope.RESET_REQ_ACCOUNT, LoginAttemptScope.RESET_REQ_IP));
    static final Set<LoginAttemptScope> CONFIRM_SCOPES =
            Collections.unmodifiableSet(EnumSet.of(LoginAttemptScope.RESET_CONF_ACCOUNT, LoginAttemptScope.RESET_CONF_IP));
    static final Set<LoginAttemptScope> RESET_SCOPES =
            Collections.unmodifiableSet(EnumSet.of(LoginAttemptScope.RESET_REQ_ACCOUNT, LoginAttemptScope.RESET_REQ_IP,
                    LoginAttemptScope.RESET_CONF_ACCOUNT, LoginAttemptScope.RESET_CONF_IP));

    private final LoginAttemptRepository repository;
    private final LoginAttemptKeys keys;
    private final TransactionTemplate transaction;
    private final Clock clock;
    private final LoginRateLimitMode mode;
    private final Duration window;
    private final Map<LoginAttemptScope, Integer> limits;
    private final int cleanupBatchSize;

    @Autowired
    public PasswordResetRateLimiter(LoginAttemptRepository repository, LoginAttemptKeys keys,
                                    PlatformTransactionManager transactionManager, Clock clock,
                                    @Value("${app.security.password-reset-rate-limit.mode}") String mode,
                                    @Value("${app.security.password-reset-rate-limit.window}") String window,
                                    @Value("${app.security.password-reset-rate-limit.request-account-limit}") int requestAccountLimit,
                                    @Value("${app.security.password-reset-rate-limit.request-ip-limit}") int requestIpLimit,
                                    @Value("${app.security.password-reset-rate-limit.confirm-account-limit}") int confirmAccountLimit,
                                    @Value("${app.security.password-reset-rate-limit.confirm-ip-limit}") int confirmIpLimit) {
        this(repository, keys, transactionManager, clock, mode, window, requestAccountLimit, requestIpLimit,
                confirmAccountLimit, confirmIpLimit, LoginRateLimiter.DEFAULT_CLEANUP_BATCH_SIZE);
    }

    /** Wie der Spring-Konstruktor, mit wählbarer Batchgröße des Aufräumens (Tests). */
    PasswordResetRateLimiter(LoginAttemptRepository repository, LoginAttemptKeys keys,
                             PlatformTransactionManager transactionManager, Clock clock, String mode, String window,
                             int requestAccountLimit, int requestIpLimit, int confirmAccountLimit, int confirmIpLimit,
                             int cleanupBatchSize) {
        this.repository = repository;
        this.keys = keys;
        this.transaction = new TransactionTemplate(transactionManager);
        this.clock = clock;
        this.mode = LoginRateLimiter.parseMode(PROPERTY_PREFIX + "mode", mode);
        this.window = LoginRateLimiter.parseWindow(PROPERTY_PREFIX + "window", window);
        this.limits = new EnumMap<>(Map.of(
                LoginAttemptScope.RESET_REQ_ACCOUNT, LoginRateLimiter.requirePositive(PROPERTY_PREFIX + "request-account-limit", requestAccountLimit),
                LoginAttemptScope.RESET_REQ_IP, LoginRateLimiter.requirePositive(PROPERTY_PREFIX + "request-ip-limit", requestIpLimit),
                LoginAttemptScope.RESET_CONF_ACCOUNT, LoginRateLimiter.requirePositive(PROPERTY_PREFIX + "confirm-account-limit", confirmAccountLimit),
                LoginAttemptScope.RESET_CONF_IP, LoginRateLimiter.requirePositive(PROPERTY_PREFIX + "confirm-ip-limit", confirmIpLimit)));
        this.cleanupBatchSize = LoginRateLimiter.requirePositive("password reset rate limit cleanup batch size", cleanupBatchSize);
    }

    /** Zählt eine Reset-Anforderung für Adresse und Client-IP; 429 im Modus ENFORCE bei Überschreitung. */
    public void acquireRequest(String email, ClientIp client) throws TooManyPasswordResetAttemptsException {
        acquire("request", REQUEST_SCOPES, email, client);
    }

    /** Zählt einen Bestätigungsversuch für Adresse und Client-IP; 429 im Modus ENFORCE bei Überschreitung. */
    public void acquireConfirm(String email, ClientIp client) throws TooManyPasswordResetAttemptsException {
        acquire("confirm", CONFIRM_SCOPES, email, client);
    }

    private void acquire(String step, Set<LoginAttemptScope> scopes, String email, ClientIp client)
            throws TooManyPasswordResetAttemptsException {
        if (mode == LoginRateLimitMode.OFF) {
            return;
        }
        var clientIp = client.address();
        var now = now();
        var threshold = now.minus(window);

        var exceeded = Objects.requireNonNull(transaction.execute(status -> {
            var over = new EnumMap<LoginAttemptScope, Long>(LoginAttemptScope.class);
            for (var scope : scopes) {
                var count = repository.increment(scope, keys.keyHash(scope, email, clientIp), now, threshold);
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
        var account = keys.accountPseudonym(email);
        var ip = keys.ipPseudonym(clientIp);
        var ipSource = client.source().logValue();
        if (mode == LoginRateLimitMode.OBSERVE) {
            LOG.warn("event=password_reset_rate_limit_would_block step={} scope={} account={} ip={} ipSource={} retryAfter={}",
                    step, scopeNames, account, ip, ipSource, retryAfter);
            return;
        }
        LOG.warn("event=password_reset_rate_limited step={} scope={} account={} ip={} ipSource={} retryAfter={}",
                step, scopeNames, account, ip, ipSource, retryAfter);
        throw new TooManyPasswordResetAttemptsException(retryAfter);
    }

    /**
     * Löscht abgelaufene Fenster der Reset-Scopes in Batches (je Batch eine eigene Transaktion), ohne auf Sperren zu
     * warten. Login-Zeilen räumt {@link LoginRateLimiter} auf.
     */
    @Scheduled(cron = "${task.clearLoginAttempts.schedule}")
    public void deleteExpiredAttempts() {
        var threshold = now().minus(window);
        int total = 0;
        int deleted;
        do {
            deleted = Objects.requireNonNull(transaction.execute(status ->
                    repository.deleteExpiredBatch(RESET_SCOPES, threshold, cleanupBatchSize)));
            total += deleted;
        } while (deleted == cleanupBatchSize);
        if (total > 0) {
            LOG.info("event=password_reset_attempts_cleanup deleted={}", total);
        }
    }

    private LocalDateTime now() {
        return LocalDateTime.ofInstant(clock.instant(), ZoneOffset.UTC);
    }
}
