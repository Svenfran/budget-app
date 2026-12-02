package com.github.svenfran.budgetapp.budgetappbackend.service

import com.github.svenfran.budgetapp.budgetappbackend.entity.User
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.DatabaseCleaner
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.IntegrationSpec
import org.slf4j.Logger
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.security.core.context.SecurityContextHolder
import org.springframework.transaction.PlatformTransactionManager
import org.springframework.transaction.annotation.Propagation
import org.springframework.transaction.annotation.Transactional
import org.springframework.transaction.support.TransactionTemplate
import spock.util.concurrent.PollingConditions

import java.util.concurrent.Callable
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * Gleichzeitige Einladungsänderungen derselben Gruppe (DIV-125, AK5): Alle sperren zuerst die Gruppenzeile und laufen
 * deshalb nacheinander. Überlappung erzwungen: T1 hält seine Transaktion offen, bis T2 nachweislich auf eine Sperre
 * wartet (pg_stat_activity), dann committet T1.
 *
 * Commit-abhängig: keine Test-Transaktion, Aufräumen vor jedem Feature; jeder Thread meldet sich selbst an.
 * Muster: GroupCurrencyTransactionIntegrationSpec.
 */
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class GroupInvitationConcurrencyIntegrationSpec extends IntegrationSpec {

    private static final Logger LOG = LoggerFactory.getLogger(GroupInvitationConcurrencyIntegrationSpec)

    /** Sicherheitstimeout in Sekunden für Latches, das Warten auf die Sperre und die Threads. */
    private static final long TIMEOUT = 20

    @Autowired GroupInvitationService groupInvitationService
    @Autowired PlatformTransactionManager transactionManager
    @Autowired JdbcTemplate jdbcTemplate
    @Autowired DatabaseCleaner databaseCleaner

    TransactionTemplate transaction

    def setup() {
        databaseCleaner.truncateAll()
        transaction = new TransactionTemplate(transactionManager)
    }

    def "Zwei gleichzeitige Erstellungen ergeben genau eine offene Einladung mit demselben Code"() {
        given:
        def wg = fixtures.group()
        def groupId = wg.group.id
        LOG.info('Szenario: Gruppe {}, Owner {}, keine Einladung; T1 erstellt und hält offen, T2 erstellt', groupId, wg.owner.id)
        def ersterAusgefuehrt = new CountDownLatch(1)
        def commitFreigabe = new CountDownLatch(1)
        def pool = Executors.newFixedThreadPool(2)

        when:
        def t1 = pool.submit({
            inTransaction(wg.owner) {
                def result = groupInvitationService.createInvitation(groupId)
                ersterAusgefuehrt.countDown()
                assert commitFreigabe.await(TIMEOUT, TimeUnit.SECONDS)
                result
            }
        } as Callable)
        assert ersterAusgefuehrt.await(TIMEOUT, TimeUnit.SECONDS)
        def t2 = pool.submit({ inTransaction(wg.owner) { groupInvitationService.createInvitation(groupId) } } as Callable)
        wartetAufSperre()
        commitFreigabe.countDown()
        def erste = t1.get(TIMEOUT, TimeUnit.SECONDS)
        def zweite = t2.get(TIMEOUT, TimeUnit.SECONDS)
        def (offen, gesamt) = einladungen(groupId)
        LOG.info('T1 -> created {}, T2 -> created {}, gleicher Code {}; offene Einladungen {}, gesamt {}',
                erste.created(), zweite.created(), erste.invitation().code == zweite.invitation().code, offen, gesamt)

        then:
        erste.created()
        !zweite.created()
        zweite.invitation().code == erste.invitation().code
        offen == 1
        gesamt == 1

        cleanup:
        schliessen(pool, commitFreigabe)
    }

    def "Widerruf wartet auf eine laufende Erstellung und beendet danach die neue Einladung"() {
        given:
        def wg = fixtures.group()
        def groupId = wg.group.id
        LOG.info('Szenario: Gruppe {}, keine Einladung; T1 erstellt und hält offen, T2 widerruft', groupId)
        def ersterAusgefuehrt = new CountDownLatch(1)
        def commitFreigabe = new CountDownLatch(1)
        def pool = Executors.newFixedThreadPool(2)

        when:
        def t1 = pool.submit({
            inTransaction(wg.owner) {
                def result = groupInvitationService.createInvitation(groupId)
                ersterAusgefuehrt.countDown()
                assert commitFreigabe.await(TIMEOUT, TimeUnit.SECONDS)
                result
            }
        } as Callable)
        assert ersterAusgefuehrt.await(TIMEOUT, TimeUnit.SECONDS)
        def t2 = pool.submit({ inTransaction(wg.owner) { groupInvitationService.revokeInvitation(groupId) } } as Callable)
        wartetAufSperre()
        commitFreigabe.countDown()
        def erstellt = t1.get(TIMEOUT, TimeUnit.SECONDS)
        t2.get(TIMEOUT, TimeUnit.SECONDS)
        def (offen, gesamt) = einladungen(groupId)
        def grund = jdbcTemplate.queryForObject('select revoke_reason from group_invitation where group_id = ?', String, groupId)
        LOG.info('T1 -> created {}, T2 widerrufen; offene Einladungen {}, gesamt {}, Grund {}', erstellt.created(), offen, gesamt, grund)

        then:
        erstellt.created()
        offen == 0
        gesamt == 1
        grund == 'REVOKED'

        cleanup:
        schliessen(pool, commitFreigabe)
    }

    def "Erstellung wartet auf einen laufenden Widerruf und legt danach eine neue Einladung an"() {
        given:
        def wg = fixtures.group()
        def groupId = wg.group.id
        def alt = inTransaction(wg.owner) { groupInvitationService.createInvitation(groupId) }
        LOG.info('Szenario: Gruppe {} mit aktiver Einladung; T1 widerruft und hält offen, T2 erstellt', groupId)
        def ersterAusgefuehrt = new CountDownLatch(1)
        def commitFreigabe = new CountDownLatch(1)
        def pool = Executors.newFixedThreadPool(2)

        when:
        def t1 = pool.submit({
            inTransaction(wg.owner) {
                groupInvitationService.revokeInvitation(groupId)
                ersterAusgefuehrt.countDown()
                assert commitFreigabe.await(TIMEOUT, TimeUnit.SECONDS)
            }
        } as Callable)
        assert ersterAusgefuehrt.await(TIMEOUT, TimeUnit.SECONDS)
        def t2 = pool.submit({ inTransaction(wg.owner) { groupInvitationService.createInvitation(groupId) } } as Callable)
        wartetAufSperre()
        commitFreigabe.countDown()
        t1.get(TIMEOUT, TimeUnit.SECONDS)
        def neu = t2.get(TIMEOUT, TimeUnit.SECONDS)
        def (offen, gesamt) = einladungen(groupId)
        LOG.info('T1 widerrufen, T2 -> created {}, neuer Code {}; offene Einladungen {}, gesamt {}',
                neu.created(), neu.invitation().code != alt.invitation().code, offen, gesamt)

        then:
        neu.created()
        neu.invitation().code != alt.invitation().code
        offen == 1
        gesamt == 2

        cleanup:
        schliessen(pool, commitFreigabe)
    }

    /** Wartet, bis genau eine Verbindung auf eine Sperre wartet (T2 hängt an der Gruppensperre von T1). */
    private void wartetAufSperre() {
        new PollingConditions(timeout: TIMEOUT).eventually {
            assert jdbcTemplate.queryForObject(
                    "select count(*) from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
                    Integer) == 1
        }
    }

    /** Anzahl offener (nicht beendeter) und aller Einladungen der Gruppe, aus der Datenbank. */
    private List einladungen(Long groupId) {
        jdbcTemplate.queryForMap('''
                select count(*) filter (where revoked_at is null) as offen, count(*) as gesamt
                from group_invitation where group_id = ?''', groupId)
                .with { [it.offen as int, it.gesamt as int] }
    }

    /** Gibt wartende Threads frei und schließt den Pool, auch nach einem Fehler (siehe GroupCurrencyTransactionIntegrationSpec). */
    private static void schliessen(ExecutorService pool, CountDownLatch... freigaben) {
        freigaben.each { it.countDown() }
        pool.shutdownNow()
        if (!pool.awaitTermination(TIMEOUT, TimeUnit.SECONDS)) {
            LOG.warn('Test-Threads nach {} s nicht beendet', TIMEOUT)
        }
    }

    private Object inTransaction(User user, Closure aufruf) {
        loginAs(user)
        try {
            transaction.execute { aufruf.call() }
        } finally {
            SecurityContextHolder.clearContext()
        }
    }
}
