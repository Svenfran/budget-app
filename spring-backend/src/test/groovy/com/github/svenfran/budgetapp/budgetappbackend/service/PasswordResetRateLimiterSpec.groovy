package com.github.svenfran.budgetapp.budgetappbackend.service

import com.github.svenfran.budgetapp.budgetappbackend.config.ClientIp
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.TooManyPasswordResetAttemptsException
import com.github.svenfran.budgetapp.budgetappbackend.helper.LoginAttemptKeys
import com.github.svenfran.budgetapp.budgetappbackend.repository.LoginAttemptRepository
import com.github.svenfran.budgetapp.budgetappbackend.repository.LoginAttemptRepository.AttemptCount
import org.springframework.transaction.PlatformTransactionManager
import org.springframework.transaction.TransactionStatus
import spock.lang.Specification

import java.time.Clock
import java.time.Duration
import java.time.Instant
import java.time.LocalDateTime
import java.time.ZoneOffset

import static com.github.svenfran.budgetapp.budgetappbackend.constants.LoginAttemptScope.RESET_CONF_ACCOUNT
import static com.github.svenfran.budgetapp.budgetappbackend.constants.LoginAttemptScope.RESET_CONF_IP
import static com.github.svenfran.budgetapp.budgetappbackend.constants.LoginAttemptScope.RESET_REQ_ACCOUNT
import static com.github.svenfran.budgetapp.budgetappbackend.constants.LoginAttemptScope.RESET_REQ_IP

/**
 * Regeln des Reset-Rate-Limits ohne Datenbank (DIV-121): Konfigurationsvalidierung, Modi, Scopes je Schritt in
 * Sperrreihenfolge, Rollback-Markierung bei Überschreitung, Retry-After, Aufräumen nur eigener Scopes.
 * Repository und Transaktionsmanager sind Mocks.
 */
class PasswordResetRateLimiterSpec extends Specification {

    /** Dummy-Secret, nur für Tests. */
    static final String SECRET = 'cGFzc3dvcmQtcmVzZXQtcmF0ZS1saW1pdGVyLXNwZWMtZHVtbXk='
    static final String EMAIL = 'max@example.de'
    static final String CLIENT_IP = '203.0.113.7'
    static final Instant JETZT = Instant.parse('2025-06-15T10:00:00Z')
    static final LocalDateTime NOW = LocalDateTime.ofInstant(JETZT, ZoneOffset.UTC)

    LoginAttemptRepository repository = Mock()
    PlatformTransactionManager transactionManager = Mock()
    TransactionStatus status = Mock()
    def keys = new LoginAttemptKeys(SECRET)

    def setup() {
        transactionManager.getTransaction(_) >> status
    }

    def "Ungültige Konfiguration (#fall) verhindert den Start"() {
        when:
        limiter(mode: mode, window: window, requestAccount: reqAccount, confirmIp: confIp)

        then:
        def e = thrown(IllegalStateException)
        e.message.startsWith(property)

        where:
        fall                      | mode      | window | reqAccount | confIp || property
        'unbekannter Modus'       | 'BLOCK'   | '1h'   | 3          | 50     || 'app.security.password-reset-rate-limit.mode'
        'Fenster 0'               | 'ENFORCE' | '0s'   | 3          | 50     || 'app.security.password-reset-rate-limit.window'
        'Fenster kein Wert'       | 'ENFORCE' | 'abc'  | 3          | 50     || 'app.security.password-reset-rate-limit.window'
        'Anforderungslimit 0'     | 'ENFORCE' | '1h'   | 0          | 50     || 'app.security.password-reset-rate-limit.request-account-limit'
        'Bestätigungs-IP-Limit 0' | 'ENFORCE' | '1h'   | 3          | 0      || 'app.security.password-reset-rate-limit.confirm-ip-limit'
    }

    def "Anfordern zählt RESET_REQ_ACCOUNT, dann RESET_REQ_IP in einer Transaktion"() {
        when:
        limiter().acquireRequest(EMAIL, ip())

        then:
        1 * repository.increment(RESET_REQ_ACCOUNT, keys.keyHash(RESET_REQ_ACCOUNT, EMAIL, CLIENT_IP), NOW, NOW - Duration.ofHours(1)) >> new AttemptCount(1, NOW)

        then:
        1 * repository.increment(RESET_REQ_IP, keys.keyHash(RESET_REQ_IP, EMAIL, CLIENT_IP), NOW, NOW - Duration.ofHours(1)) >> new AttemptCount(1, NOW)
        0 * repository.increment(*_)
        0 * status.setRollbackOnly()
        1 * transactionManager.commit(status)
    }

    def "Bestätigen zählt RESET_CONF_ACCOUNT, dann RESET_CONF_IP"() {
        when:
        limiter().acquireConfirm(EMAIL, ip())

        then:
        1 * repository.increment(RESET_CONF_ACCOUNT, _, _, _) >> new AttemptCount(1, NOW)

        then:
        1 * repository.increment(RESET_CONF_IP, _, _, _) >> new AttemptCount(1, NOW)
        0 * repository.increment(*_)
    }

    def "Genau am Limit (#schritt: #limit) wird nicht abgewiesen, darüber mit Rollback und Retry-After"() {
        given:
        def limiter = limiter()
        repository.increment(accountScope, _, _, _) >>> [new AttemptCount(limit, NOW), new AttemptCount(limit + 1, NOW - Duration.ofMinutes(20))]
        repository.increment(ipScope, _, _, _) >> new AttemptCount(1, NOW)

        when:
        aufruf.call(limiter)

        then:
        0 * status.setRollbackOnly()

        when:
        aufruf.call(limiter)

        then:
        1 * status.setRollbackOnly()
        def e = thrown(TooManyPasswordResetAttemptsException)
        e.retryAfterSeconds == 2400

        where:
        schritt       | limit | accountScope       | ipScope       | aufruf
        'Anfordern'   | 3     | RESET_REQ_ACCOUNT  | RESET_REQ_IP  | { PasswordResetRateLimiter l -> l.acquireRequest(EMAIL, ip()) }
        'Bestätigen'  | 10    | RESET_CONF_ACCOUNT | RESET_CONF_IP | { PasswordResetRateLimiter l -> l.acquireConfirm(EMAIL, ip()) }
    }

    def "IP-Limit überschritten: abgewiesen, Retry-After aus dem IP-Fenster"() {
        given:
        repository.increment(RESET_REQ_ACCOUNT, _, _, _) >> new AttemptCount(1, NOW)
        repository.increment(RESET_REQ_IP, _, _, _) >> new AttemptCount(31, NOW - Duration.ofMinutes(59) - Duration.ofMillis(500))

        when:
        limiter().acquireRequest(EMAIL, ip())

        then:
        def e = thrown(TooManyPasswordResetAttemptsException)
        e.retryAfterSeconds == 60
    }

    def "Modus OFF zählt nichts"() {
        when:
        limiter(mode: 'off').acquireRequest(EMAIL, ip())
        limiter(mode: 'off').acquireConfirm(EMAIL, ip())

        then:
        0 * repository._
        0 * transactionManager.getTransaction(_)
    }

    def "Modus OBSERVE: Überschreitung wird zurückgerollt, aber nicht abgewiesen"() {
        given:
        repository.increment(RESET_CONF_ACCOUNT, _, _, _) >> new AttemptCount(11, NOW)
        repository.increment(RESET_CONF_IP, _, _, _) >> new AttemptCount(1, NOW)

        when:
        limiter(mode: 'OBSERVE').acquireConfirm(EMAIL, ip())

        then:
        1 * status.setRollbackOnly()
        noExceptionThrown()
    }

    def "Aufräumen löscht nur die Reset-Scopes in Batches, je Batch eine Transaktion"() {
        when:
        limiter(batchSize: 2).deleteExpiredAttempts()

        then:
        3 * repository.deleteExpiredBatch([RESET_REQ_ACCOUNT, RESET_REQ_IP, RESET_CONF_ACCOUNT, RESET_CONF_IP] as Set,
                NOW - Duration.ofHours(1), 2) >>> [2, 2, 1]
        3 * transactionManager.commit(status)
    }

    private PasswordResetRateLimiter limiter(Map args = [:]) {
        new PasswordResetRateLimiter(repository, keys, transactionManager, Clock.fixed(JETZT, ZoneOffset.UTC),
                args.containsKey('mode') ? args.mode : 'ENFORCE', args.window ?: '1h',
                args.containsKey('requestAccount') ? args.requestAccount : 3, 30,
                10, args.containsKey('confirmIp') ? args.confirmIp : 50,
                args.batchSize ?: 500)
    }

    private static ClientIp ip() {
        new ClientIp(CLIENT_IP, ClientIp.Source.HEADER)
    }
}
