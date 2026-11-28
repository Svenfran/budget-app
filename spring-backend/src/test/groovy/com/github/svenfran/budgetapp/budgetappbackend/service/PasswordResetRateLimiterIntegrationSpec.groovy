package com.github.svenfran.budgetapp.budgetappbackend.service

import com.github.svenfran.budgetapp.budgetappbackend.config.ClientIp
import com.github.svenfran.budgetapp.budgetappbackend.constants.LoginAttemptScope
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.TooManyPasswordResetAttemptsException
import com.github.svenfran.budgetapp.budgetappbackend.helper.LoginAttemptKeys
import com.github.svenfran.budgetapp.budgetappbackend.repository.LoginAttemptRepository
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.IntegrationSpec
import org.slf4j.Logger
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.transaction.PlatformTransactionManager

import java.time.Duration
import java.time.LocalDateTime
import java.time.ZoneOffset

/**
 * SQL- und Fensterlogik des Reset-Rate-Limits (DIV-121) gegen Postgres mit der Konfiguration aus
 * application.properties: Anfordern 3 je Adresse / 30 je IP, Bestätigen 10 je Adresse / 50 je IP, Fenster 1 Stunde.
 *
 * Rollback-Spec: Eine Abweisung markiert die gemeinsame Test-Transaktion nur als Rollback, deshalb prüft diese Spec
 * nach einer Abweisung keine Zählerstände (das tut PasswordResetRateLimiterConcurrencyIntegrationSpec).
 * IPs aus 198.51.100.200–254 und E-Mails mit Präfix "prl-", damit Restzeilen von Commit-Specs nicht mitzählen.
 */
class PasswordResetRateLimiterIntegrationSpec extends IntegrationSpec {

    private static final Logger LOG = LoggerFactory.getLogger(PasswordResetRateLimiterIntegrationSpec)

    @Autowired PasswordResetRateLimiter rateLimiter
    @Autowired LoginAttemptKeys keys
    @Autowired LoginAttemptRepository repository
    @Autowired PlatformTransactionManager transactionManager
    @Autowired JdbcTemplate jdbcTemplate

    def "Drei Anforderungen je Adresse sind erlaubt, die vierte wird mit Retry-After 3600 abgewiesen (AC5)"() {
        given:
        def email = 'prl-req@example.org'
        LOG.info('Szenario: 4 Anforderungen für prl-req von wechselnden IPs')

        when:
        def verlauf = (1..4).collect { i -> versuch { rateLimiter.acquireRequest(email, ip(200 + i)) } }
        LOG.info('acquireRequest x4 -> {}', verlauf)

        then:
        verlauf == ['ok', 'ok', 'ok', '429 Retry-After 3600']
    }

    def "Zähler je Adresse sind unabhängig von der Schreibweise der Adresse"() {
        given:
        LOG.info('Szenario: Anforderungen mit drei Schreibweisen derselben Adresse, dann eine vierte')

        when:
        ['prl-case@example.org', 'PRL-Case@Example.org', ' prl-case@example.org '].each { rateLimiter.acquireRequest(it, ip(210)) }
        def vierte = versuch { rateLimiter.acquireRequest('prl-case@EXAMPLE.org', ip(211)) }
        LOG.info('vierte Anforderung -> {}', vierte)

        then:
        vierte == '429 Retry-After 3600'
    }

    def "30 Anforderungen verschiedener Adressen von einer IP sind erlaubt, die 31. wird abgewiesen"() {
        given:
        def adressen = (1..31).collect { "prl-ip-${it}@example.org".toString() }
        LOG.info('Szenario: 31 Adressen fordern von 198.51.100.220 an')

        when:
        def verlauf = adressen.collect { email -> versuch { rateLimiter.acquireRequest(email, ip(220)) } }
        LOG.info('acquireRequest -> {} ok, letzter {}', verlauf.count { it == 'ok' }, verlauf.last())

        then:
        verlauf.count { it == 'ok' } == 30
        verlauf.last() == '429 Retry-After 3600'
    }

    def "Zehn Bestätigungen je Adresse sind erlaubt, die elfte wird abgewiesen; Anforderungen zählen getrennt (AC5)"() {
        given:
        def email = 'prl-conf@example.org'
        3.times { rateLimiter.acquireRequest(email, ip(230)) }
        LOG.info('Szenario: 3 Anforderungen ausgeschöpft, dann 11 Bestätigungen für prl-conf')

        when:
        def verlauf = (1..11).collect { versuch { rateLimiter.acquireConfirm(email, ip(230)) } }
        LOG.info('acquireConfirm x11 -> {}', verlauf)

        then:
        verlauf == ['ok'] * 10 + ['429 Retry-After 3600']
    }

    def "Nach Ablauf der Stunde ist eine neue Anforderung erlaubt und beginnt ein neues Fenster"() {
        given:
        def email = 'prl-fenster@example.org'
        3.times { rateLimiter.acquireRequest(email, ip(240)) }
        testClock.advance(Duration.ofMinutes(59))
        def kurzVorher = versuch { rateLimiter.acquireRequest(email, ip(240)) }
        LOG.info('Szenario: 3 Anforderungen, nach 59 min -> {}', kurzVorher)
        testClock.advance(Duration.ofMinutes(1))

        when:
        def danach = versuch { rateLimiter.acquireRequest(email, ip(241)) }
        def zeile = zeile(LoginAttemptScope.RESET_REQ_ACCOUNT, email, null)
        LOG.info('nach 60 min -> {}, Zeile {}', danach, zeile)

        then:
        kurzVorher == '429 Retry-After 60'
        danach == 'ok'
        zeile.attempts == 1
        zeile.windowStart == jetzt()
    }

    def "Reset-Aufräumen löscht nur abgelaufene Reset-Zeilen, keine Login-Zeilen und keine laufenden Fenster"() {
        given:
        def limiter = new PasswordResetRateLimiter(repository, keys, transactionManager, testClock,
                'ENFORCE', '1h', 3, 30, 10, 50, 2)
        def jetzt = jetzt()
        def resetScopes = [LoginAttemptScope.RESET_REQ_ACCOUNT, LoginAttemptScope.RESET_REQ_IP,
                           LoginAttemptScope.RESET_CONF_ACCOUNT, LoginAttemptScope.RESET_CONF_IP]
        resetScopes.each { zeileAnlegen("prl-cleanup-alt-${it.name()}".toString(), jetzt - Duration.ofMinutes(61), it) }
        zeileAnlegen('prl-cleanup-neu', jetzt - Duration.ofMinutes(59), LoginAttemptScope.RESET_REQ_ACCOUNT)
        zeileAnlegen('prl-cleanup-login', jetzt - Duration.ofHours(2), LoginAttemptScope.IP)
        LOG.info('Szenario: Uhr {}, 4 Reset-Zeilen 61 min alt, 1 Reset-Zeile 59 min, 1 Login-Zeile 2 h; Batchgröße 2', jetzt)

        when:
        limiter.deleteExpiredAttempts()
        def verbleibend = jdbcTemplate.queryForList(
                "select key_hash from login_attempt where key_hash like 'prl-cleanup-%' order by key_hash", String)
        LOG.info('deleteExpiredAttempts() -> verbleibend {}', verbleibend)

        then:
        verbleibend == ['prl-cleanup-login', 'prl-cleanup-neu']
    }

    /** "ok" oder "429 Retry-After <s>". */
    private static String versuch(Closure aufruf) {
        try {
            aufruf.call()
            'ok'
        } catch (TooManyPasswordResetAttemptsException e) {
            "429 Retry-After ${e.retryAfterSeconds}".toString()
        }
    }

    private Map zeile(LoginAttemptScope scope, String email, String ip) {
        def rows = jdbcTemplate.query('select attempts, window_start from login_attempt where scope = ? and key_hash = ?',
                { rs, n -> [attempts: rs.getInt('attempts'), windowStart: rs.getObject('window_start', LocalDateTime)] },
                scope.name(), keys.keyHash(scope, email, ip))
        rows ? rows[0] : null
    }

    private void zeileAnlegen(String keyHash, LocalDateTime windowStart, LoginAttemptScope scope) {
        jdbcTemplate.update('insert into login_attempt (scope, key_hash, window_start, attempts) values (?, ?, ?, 1)',
                scope.name(), keyHash, windowStart)
    }

    private LocalDateTime jetzt() {
        LocalDateTime.ofInstant(testClock.instant(), ZoneOffset.UTC)
    }

    private static ClientIp ip(int letztesOktett) {
        new ClientIp("198.51.100.${letztesOktett}".toString(), ClientIp.Source.HEADER)
    }
}
