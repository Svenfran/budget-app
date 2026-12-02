package com.github.svenfran.budgetapp.budgetappbackend.service

import com.github.svenfran.budgetapp.budgetappbackend.config.ClientIp
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.TooManyGroupInvitationAttemptsException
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

import static com.github.svenfran.budgetapp.budgetappbackend.constants.LoginAttemptScope.INVITE_ACCOUNT
import static com.github.svenfran.budgetapp.budgetappbackend.constants.LoginAttemptScope.INVITE_IP

/**
 * Regeln des Einladungs-Rate-Limits ohne Datenbank (DIV-125): Konfigurationsvalidierung, Modi, Scopes in
 * Sperrreihenfolge mit User-ID-Schlüssel, Rollback-Markierung bei Überschreitung, Retry-After, Aufräumen nur eigener
 * Scopes. Repository und Transaktionsmanager sind Mocks.
 */
class GroupInvitationRateLimiterSpec extends Specification {

    /** Dummy-Secret, nur für Tests. */
    static final String SECRET = 'Z3JvdXAtaW52aXRhdGlvbi1yYXRlLWxpbWl0ZXItc3BlYy1kdW1teQ=='
    static final long USER_ID = 42L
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
        limiter(mode: mode, window: window, account: account, ip: ipLimit)

        then:
        def e = thrown(IllegalStateException)
        e.message.startsWith(property)

        where:
        fall                | mode      | window | account | ipLimit || property
        'unbekannter Modus' | 'BLOCK'   | '1h'   | 20      | 100     || 'app.security.group-invitation-rate-limit.mode'
        'Fenster 0'         | 'ENFORCE' | '0s'   | 20      | 100     || 'app.security.group-invitation-rate-limit.window'
        'Nutzerlimit 0'     | 'ENFORCE' | '1h'   | 0       | 100     || 'app.security.group-invitation-rate-limit.account-limit'
        'IP-Limit 0'        | 'ENFORCE' | '1h'   | 20      | 0       || 'app.security.group-invitation-rate-limit.ip-limit'
    }

    def "Ein Versuch zählt INVITE_ACCOUNT (User-ID), dann INVITE_IP in einer Transaktion"() {
        when:
        limiter().acquire(USER_ID, ip())

        then:
        1 * repository.increment(INVITE_ACCOUNT, keys.inviteKeyHash(INVITE_ACCOUNT, USER_ID, CLIENT_IP), NOW, NOW - Duration.ofHours(1)) >> new AttemptCount(1, NOW)

        then:
        1 * repository.increment(INVITE_IP, keys.inviteKeyHash(INVITE_IP, USER_ID, CLIENT_IP), NOW, NOW - Duration.ofHours(1)) >> new AttemptCount(1, NOW)
        0 * repository.increment(*_)
        0 * status.setRollbackOnly()
        1 * transactionManager.commit(status)
    }

    def "Genau am Nutzerlimit (20) wird nicht abgewiesen, darüber mit Rollback und Retry-After"() {
        given:
        def limiter = limiter()
        repository.increment(INVITE_ACCOUNT, _, _, _) >>> [new AttemptCount(20, NOW), new AttemptCount(21, NOW - Duration.ofMinutes(20))]
        repository.increment(INVITE_IP, _, _, _) >> new AttemptCount(1, NOW)

        when:
        limiter.acquire(USER_ID, ip())

        then:
        0 * status.setRollbackOnly()

        when:
        limiter.acquire(USER_ID, ip())

        then:
        1 * status.setRollbackOnly()
        def e = thrown(TooManyGroupInvitationAttemptsException)
        e.retryAfterSeconds == 2400
    }

    def "IP-Limit (100) überschritten: abgewiesen, Retry-After aus dem IP-Fenster"() {
        given:
        repository.increment(INVITE_ACCOUNT, _, _, _) >> new AttemptCount(1, NOW)
        repository.increment(INVITE_IP, _, _, _) >> new AttemptCount(101, NOW - Duration.ofMinutes(59) - Duration.ofMillis(500))

        when:
        limiter().acquire(USER_ID, ip())

        then:
        def e = thrown(TooManyGroupInvitationAttemptsException)
        e.retryAfterSeconds == 60
    }

    def "Modus OFF zählt nichts"() {
        when:
        limiter(mode: 'off').acquire(USER_ID, ip())

        then:
        0 * repository._
        0 * transactionManager.getTransaction(_)
    }

    def "Modus OBSERVE: Überschreitung wird zurückgerollt, aber nicht abgewiesen"() {
        given:
        repository.increment(INVITE_ACCOUNT, _, _, _) >> new AttemptCount(21, NOW)
        repository.increment(INVITE_IP, _, _, _) >> new AttemptCount(1, NOW)

        when:
        limiter(mode: 'OBSERVE').acquire(USER_ID, ip())

        then:
        1 * status.setRollbackOnly()
        noExceptionThrown()
    }

    def "Aufräumen löscht nur die Einladungs-Scopes in Batches, je Batch eine Transaktion"() {
        when:
        limiter(batchSize: 2).deleteExpiredAttempts()

        then:
        3 * repository.deleteExpiredBatch([INVITE_ACCOUNT, INVITE_IP] as Set, NOW - Duration.ofHours(1), 2) >>> [2, 2, 1]
        3 * transactionManager.commit(status)
    }

    private GroupInvitationRateLimiter limiter(Map args = [:]) {
        new GroupInvitationRateLimiter(repository, keys, transactionManager, Clock.fixed(JETZT, ZoneOffset.UTC),
                args.containsKey('mode') ? args.mode : 'ENFORCE', args.window ?: '1h',
                args.containsKey('account') ? args.account : 20, args.containsKey('ip') ? args.ip : 100,
                args.batchSize ?: 500)
    }

    private static ClientIp ip() {
        new ClientIp(CLIENT_IP, ClientIp.Source.HEADER)
    }
}
