package com.github.svenfran.budgetapp.budgetappbackend.service

import com.github.svenfran.budgetapp.budgetappbackend.config.ClientIp
import com.github.svenfran.budgetapp.budgetappbackend.constants.LoginAttemptScope
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.TooManyGroupInvitationAttemptsException
import com.github.svenfran.budgetapp.budgetappbackend.helper.LoginAttemptKeys
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.IntegrationSpec
import org.slf4j.Logger
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.jdbc.core.JdbcTemplate

import java.time.Duration
import java.time.LocalDateTime
import java.time.ZoneOffset

/**
 * SQL- und Fensterlogik des Einladungs-Rate-Limits (DIV-125) gegen Postgres mit der Konfiguration aus
 * application.properties: 20 Versuche je Nutzer, 100 je IP, Fenster 1 Stunde.
 *
 * Rollback-Spec: Eine Abweisung markiert die gemeinsame Test-Transaktion nur als Rollback, deshalb prüft diese Spec
 * nach einer Abweisung keine Zählerstände (das tut GroupJoinServiceCommitIntegrationSpec). Der Limiter braucht keine
 * echten Nutzer; User-IDs ab 9 100 000 und IPs aus 192.0.2.0/24, damit Restzeilen anderer Specs nicht mitzählen.
 */
class GroupInvitationRateLimiterIntegrationSpec extends IntegrationSpec {

    private static final Logger LOG = LoggerFactory.getLogger(GroupInvitationRateLimiterIntegrationSpec)

    @Autowired GroupInvitationRateLimiter rateLimiter
    @Autowired LoginAttemptKeys keys
    @Autowired JdbcTemplate jdbcTemplate

    def "20 Versuche je Nutzer sind erlaubt, der 21. wird mit Retry-After 3600 abgewiesen"() {
        given:
        def userId = 9_100_001L
        LOG.info('Szenario: 21 Versuche von Nutzer {} aus wechselnden IPs', userId)

        when:
        def verlauf = (1..21).collect { i -> versuch { rateLimiter.acquire(userId, ip(i)) } }
        LOG.info('acquire x21 -> {} ok, letzter {}', verlauf.count { it == 'ok' }, verlauf.last())

        then:
        verlauf.count { it == 'ok' } == 20
        verlauf.last() == '429 Retry-After 3600'
    }

    def "100 Versuche verschiedener Nutzer von einer IP sind erlaubt, der 101. wird abgewiesen"() {
        given:
        LOG.info('Szenario: 101 Nutzer prüfen Codes von 192.0.2.100')

        when:
        def verlauf = (1..101).collect { i -> versuch { rateLimiter.acquire(9_100_100L + i, ip(100)) } }
        LOG.info('acquire -> {} ok, letzter {}', verlauf.count { it == 'ok' }, verlauf.last())

        then:
        verlauf.count { it == 'ok' } == 100
        verlauf.last() == '429 Retry-After 3600'
    }

    def "Nach Ablauf des Fensters beginnt ein neues Budget"() {
        given:
        def userId = 9_100_002L
        20.times { rateLimiter.acquire(userId, ip(30)) }
        testClock.advance(Duration.ofHours(1))
        LOG.info('Szenario: Nutzer {} hat 20 Versuche verbraucht, Uhr +1 h', userId)

        when:
        def naechster = versuch { rateLimiter.acquire(userId, ip(31)) }
        def zeile = zeile(LoginAttemptScope.INVITE_ACCOUNT, userId, '192.0.2.31')
        LOG.info('Versuch nach Fensterende -> {}, Zähler {}', naechster, zeile)

        then:
        naechster == 'ok'
        zeile.attempts == 1
        zeile.windowStart == jetzt()
    }

    def "Aufräumen löscht nur abgelaufene Einladungs-Zeilen, Reset- und Login-Zeilen bleiben"() {
        given:
        def alt = jetzt().minusHours(2)
        def einladungAlt = keys.inviteKeyHash(LoginAttemptScope.INVITE_ACCOUNT, 9_100_003L, null)
        def einladungIpAlt = keys.inviteKeyHash(LoginAttemptScope.INVITE_IP, 0L, '192.0.2.40')
        def einladungNeu = keys.inviteKeyHash(LoginAttemptScope.INVITE_ACCOUNT, 9_100_004L, null)
        def resetAlt = keys.keyHash(LoginAttemptScope.RESET_REQ_ACCOUNT, 'gil-cleanup-reset@example.org', null)
        def loginAlt = keys.keyHash(LoginAttemptScope.ACCOUNT, 'gil-cleanup-login@example.org', null)
        zeileAnlegen(LoginAttemptScope.INVITE_ACCOUNT, einladungAlt, alt)
        zeileAnlegen(LoginAttemptScope.INVITE_IP, einladungIpAlt, alt)
        zeileAnlegen(LoginAttemptScope.INVITE_ACCOUNT, einladungNeu, jetzt())
        zeileAnlegen(LoginAttemptScope.RESET_REQ_ACCOUNT, resetAlt, alt)
        zeileAnlegen(LoginAttemptScope.ACCOUNT, loginAlt, alt)
        LOG.info('Szenario: abgelaufene Zeilen INVITE_ACCOUNT, INVITE_IP, RESET_REQ_ACCOUNT, ACCOUNT und eine aktuelle INVITE_ACCOUNT')

        when:
        rateLimiter.deleteExpiredAttempts()
        def verbleibend = [einladungAlt, einladungIpAlt, einladungNeu, resetAlt, loginAlt].findAll { vorhanden(it) }
        LOG.info('deleteExpiredAttempts -> {} von 5 Zeilen verbleiben', verbleibend.size())

        then:
        verbleibend == [einladungNeu, resetAlt, loginAlt]
    }

    /** "ok" oder "429 Retry-After <s>". */
    private static String versuch(Closure aufruf) {
        try {
            aufruf.call()
            'ok'
        } catch (TooManyGroupInvitationAttemptsException e) {
            "429 Retry-After ${e.retryAfterSeconds}".toString()
        }
    }

    private Map zeile(LoginAttemptScope scope, long userId, String ip) {
        def rows = jdbcTemplate.query('select attempts, window_start from login_attempt where scope = ? and key_hash = ?',
                { rs, n -> [attempts: rs.getInt('attempts'), windowStart: rs.getObject('window_start', LocalDateTime)] },
                scope.name(), keys.inviteKeyHash(scope, userId, ip))
        rows ? rows[0] : null
    }

    private boolean vorhanden(String keyHash) {
        jdbcTemplate.queryForObject('select count(*) from login_attempt where key_hash = ?', Integer, keyHash) > 0
    }

    private void zeileAnlegen(LoginAttemptScope scope, String keyHash, LocalDateTime windowStart) {
        jdbcTemplate.update('insert into login_attempt (scope, key_hash, window_start, attempts) values (?, ?, ?, 1)',
                scope.name(), keyHash, windowStart)
    }

    private LocalDateTime jetzt() {
        LocalDateTime.ofInstant(testClock.instant(), ZoneOffset.UTC)
    }

    private static ClientIp ip(int letztesOktett) {
        new ClientIp("192.0.2.${letztesOktett}".toString(), ClientIp.Source.HEADER)
    }
}
