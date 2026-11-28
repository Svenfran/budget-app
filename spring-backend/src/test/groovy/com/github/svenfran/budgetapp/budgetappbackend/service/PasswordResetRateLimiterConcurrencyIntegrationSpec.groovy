package com.github.svenfran.budgetapp.budgetappbackend.service

import com.github.svenfran.budgetapp.budgetappbackend.config.ClientIp
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.TooManyPasswordResetAttemptsException
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.DatabaseCleaner
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.IntegrationSpec
import org.slf4j.Logger
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.transaction.annotation.Propagation
import org.springframework.transaction.annotation.Transactional

import java.util.concurrent.Callable
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * Nebenläufigkeit des Reset-Rate-Limits (DIV-121, Review 1 F-005): Parallele Versuche an der Grenze kommen nicht über
 * das Limit, abgewiesene Versuche hinterlassen keine Zählung (Rollback ihrer Upserts).
 *
 * Commit-abhängig: keine Test-Transaktion, Aufräumen vor jedem Feature; jeder Limiter-Aufruf committet einzeln (wie in
 * Produktion). Muster wie LoginRateLimiterConcurrencyIntegrationSpec.
 */
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class PasswordResetRateLimiterConcurrencyIntegrationSpec extends IntegrationSpec {

    private static final Logger LOG = LoggerFactory.getLogger(PasswordResetRateLimiterConcurrencyIntegrationSpec)

    private static final long TIMEOUT = 20

    @Autowired PasswordResetRateLimiter rateLimiter
    @Autowired JdbcTemplate jdbcTemplate
    @Autowired DatabaseCleaner databaseCleaner

    def setup() {
        databaseCleaner.truncateAll()
    }

    def "#anzahl parallele #schritt für dieselbe Adresse: genau #erlaubt kommen durch, Zähler #erlaubt"() {
        given:
        def email = 'prlc-parallel@example.org'
        LOG.info('Szenario: {} parallele {} für {} von verschiedenen IPs', anzahl, schritt, email)

        when:
        def ergebnisse = parallel((0..<anzahl).collect { i ->
            def client = new ClientIp("203.0.113.${i + 10}".toString(), ClientIp.Source.HEADER)
            return { -> abgewiesen { aufruf.call(rateLimiter, email, client) } }
        })
        def durchgekommen = ergebnisse.count { it == null }
        def zaehler = jdbcTemplate.queryForList('select attempts from login_attempt where scope = ?', Integer, scope)
        LOG.info('-> durchgekommen {}, abgewiesen {}, Zähler {}', durchgekommen, anzahl - durchgekommen, zaehler)

        then:
        durchgekommen == erlaubt
        ergebnisse.findAll { it != null }.every { it instanceof TooManyPasswordResetAttemptsException }
        zaehler == [erlaubt]

        where:
        schritt         | anzahl | scope                | erlaubt | aufruf
        'Anforderungen' | 10     | 'RESET_REQ_ACCOUNT'  | 3       | { PasswordResetRateLimiter l, String e, ClientIp c -> l.acquireRequest(e, c) }
        'Bestätigungen' | 20     | 'RESET_CONF_ACCOUNT' | 10      | { PasswordResetRateLimiter l, String e, ClientIp c -> l.acquireConfirm(e, c) }
    }

    /** Startet alle Aufrufe gleichzeitig (Latch) und liefert ihre Ergebnisse in Reihenfolge. */
    private List parallel(List<Closure> aufrufe) {
        def start = new CountDownLatch(1)
        def pool = Executors.newFixedThreadPool(aufrufe.size())
        try {
            def futures = aufrufe.collect { aufruf ->
                pool.submit({
                    assert start.await(TIMEOUT, TimeUnit.SECONDS)
                    aufruf.call()
                } as Callable)
            }
            start.countDown()
            futures.collect { it.get(TIMEOUT, TimeUnit.SECONDS) }
        } finally {
            pool.shutdownNow()
        }
    }

    /** null = durchgekommen, sonst die Abweisung. */
    private static Object abgewiesen(Closure aufruf) {
        try {
            aufruf.call()
            null
        } catch (TooManyPasswordResetAttemptsException e) {
            e
        }
    }
}
