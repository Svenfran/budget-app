package com.github.svenfran.budgetapp.budgetappbackend.service

import com.github.svenfran.budgetapp.budgetappbackend.constants.CostShareMode
import com.github.svenfran.budgetapp.budgetappbackend.dto.CreateGroupInvitationDto
import com.github.svenfran.budgetapp.budgetappbackend.entity.User
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.GroupInvitationExpiredException
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.MemberAlreadyExistsException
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

import java.lang.reflect.UndeclaredThrowableException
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

    // ----- Beitritt (Phase 5) -----

    def "Zwei gleichzeitige Beitritte desselben Nutzers: genau eine Mitgliedschaft und eine neue Historie"() {
        given:
        def wg = fixtures.group()
        def cleo = fixtures.user()
        def groupId = wg.group.id
        def code = erstellen(wg.owner, groupId)
        LOG.info('Szenario: Gruppe {} mit Einladung; T1 und T2 lassen Cleo {} beitreten', groupId, cleo.id)

        when:
        def (r1, r2) = ueberlappend(cleo, { groupInvitationService.join(code, cleo.id).id }, cleo, { groupInvitationService.join(code, cleo.id).id })
        def mitglieder = mitglieder(groupId)
        def historie = offeneHistorie(groupId, cleo.id)
        LOG.info('T1 -> {}, T2 -> {}; Mitglieder {}, offene Historie Cleo {}', r1, name(r2), mitglieder, historie)

        then:
        r1 == groupId
        r2 instanceof MemberAlreadyExistsException
        mitglieder == [cleo.id]
        historie == 1
    }

    def "Widerruf zuerst, dann Beitritt: 410, keine Mitgliedschaft"() {
        given:
        def wg = fixtures.group()
        def cleo = fixtures.user()
        def groupId = wg.group.id
        def code = erstellen(wg.owner, groupId)
        LOG.info('Szenario: Gruppe {} mit Einladung; T1 widerruft und hält offen, T2 Cleo {} tritt bei', groupId, cleo.id)

        when:
        def (r1, r2) = ueberlappend(wg.owner, { groupInvitationService.revokeInvitation(groupId); 'ok' }, cleo,
                { groupInvitationService.join(code, cleo.id).id })
        def mitglieder = mitglieder(groupId)
        LOG.info('T1 -> {}, T2 -> {}; Mitglieder {}', r1, name(r2), mitglieder)

        then:
        r1 == 'ok'
        r2 instanceof GroupInvitationExpiredException
        mitglieder == []
    }

    def "Beitritt zuerst, dann Widerruf: Mitglied, Einladung danach widerrufen"() {
        given:
        def wg = fixtures.group()
        def cleo = fixtures.user()
        def groupId = wg.group.id
        def code = erstellen(wg.owner, groupId)
        LOG.info('Szenario: Gruppe {} mit Einladung; T1 Cleo {} tritt bei und hält offen, T2 widerruft', groupId, cleo.id)

        when:
        def (r1, r2) = ueberlappend(cleo, { groupInvitationService.join(code, cleo.id).id }, wg.owner,
                { groupInvitationService.revokeInvitation(groupId); 'ok' })
        def mitglieder = mitglieder(groupId)
        def (offen, gesamt) = einladungen(groupId)
        LOG.info('T1 -> {}, T2 -> {}; Mitglieder {}, offene Einladungen {}', r1, r2, mitglieder, offen)

        then:
        r1 == groupId
        r2 == 'ok'
        mitglieder == [cleo.id]
        offen == 0
        gesamt == 1
    }

    // ----- replaceExisting gegen Beitritt (DIV-134, T18) -----

    def "replaceExisting zuerst, dann Beitritt mit dem alten Code: 410, kein Beitritt, ein neuer offener Code"() {
        given:
        def wg = fixtures.group()
        def cleo = fixtures.user()
        def groupId = wg.group.id
        def code = erstellen(wg.owner, groupId)
        LOG.info('Szenario: Gruppe {} mit Einladung; T1 ersetzt per replaceExisting und hält offen, T2 Cleo {} tritt mit altem Code bei',
                groupId, cleo.id)

        when:
        def (r1, r2) = ueberlappend(wg.owner, { ersetzen(groupId) }, cleo, { groupInvitationService.join(code, cleo.id).id })
        def mitglieder = mitglieder(groupId)
        def (offen, gesamt) = einladungen(groupId)
        LOG.info('T1 -> {}, T2 -> {}; Mitglieder {}, offene Einladungen {} von {}', r1, name(r2), mitglieder, offen, gesamt)

        then:
        r1 == 'ok'
        r2 instanceof GroupInvitationExpiredException
        mitglieder == []
        offen == 1
        gesamt == 2
    }

    def "Beitritt zuerst, dann replaceExisting: Mitglied, alter Code REPLACED, ein neuer offener Code"() {
        given:
        def wg = fixtures.group()
        def cleo = fixtures.user()
        def groupId = wg.group.id
        def code = erstellen(wg.owner, groupId)
        LOG.info('Szenario: Gruppe {} mit Einladung; T1 Cleo {} tritt bei und hält offen, T2 ersetzt per replaceExisting',
                groupId, cleo.id)

        when:
        def (r1, r2) = ueberlappend(cleo, { groupInvitationService.join(code, cleo.id).id }, wg.owner, { ersetzen(groupId) })
        def mitglieder = mitglieder(groupId)
        def (offen, gesamt) = einladungen(groupId)
        def ersetzt = jdbcTemplate.queryForObject(
                "select count(*) from group_invitation where group_id = ? and revoke_reason = 'REPLACED'", Integer, groupId)
        LOG.info('T1 -> {}, T2 -> {}; Mitglieder {}, offene Einladungen {} von {}, REPLACED {}', r1, r2, mitglieder,
                offen, gesamt, ersetzt)

        then:
        r1 == groupId
        r2 == 'ok'
        mitglieder == [cleo.id]
        offen == 1
        gesamt == 2
        ersetzt == 1
    }

    /** Ersetzt die aktive Einladung ausdrücklich (replaceExisting, ab Beitritt); Ergebnis 'ok' für den Vergleich. */
    private String ersetzen(Long groupId) {
        groupInvitationService.createInvitation(groupId, new CreateGroupInvitationDto(CostShareMode.JOIN_DATE, null, true))
        'ok'
    }

    /** Erstellt als Owner eine Einladung (eigene Transaktion) und liefert den normalisierten Code. */
    private String erstellen(User owner, Long groupId) {
        inTransaction(owner) { groupInvitationService.createInvitation(groupId).invitation().code.replace('-', '') }
    }

    /**
     * Führt {@code erster} als T1 aus und hält dessen Transaktion offen, bis {@code zweiter} (T2) nachweislich auf eine
     * Sperre wartet; dann committet T1. Liefert beide Ergebnisse (Rückgabewert oder geworfene Exception). Gleiches Muster
     * wie in GroupLifecycleConcurrencyIntegrationSpec.
     */
    private List ueberlappend(User nutzer1, Closure erster, User nutzer2, Closure zweiter) {
        def ersterAusgefuehrt = new CountDownLatch(1)
        def commitFreigabe = new CountDownLatch(1)
        def pool = Executors.newFixedThreadPool(2)
        try {
            def t1 = pool.submit({
                ergebnis {
                    inTransaction(nutzer1) {
                        def result = erster.call()
                        ersterAusgefuehrt.countDown()
                        assert commitFreigabe.await(TIMEOUT, TimeUnit.SECONDS)
                        result
                    }
                }
            } as Callable)
            assert ersterAusgefuehrt.await(TIMEOUT, TimeUnit.SECONDS): "T1 nicht ausgeführt: ${t1.isDone() ? t1.get() : 'läuft'}"
            def t2 = pool.submit({ ergebnis { inTransaction(nutzer2, zweiter) } } as Callable)
            wartetAufSperre()
            commitFreigabe.countDown()
            [t1.get(TIMEOUT, TimeUnit.SECONDS), t2.get(TIMEOUT, TimeUnit.SECONDS)]
        } finally {
            schliessen(pool, commitFreigabe)
        }
    }

    /** Rückgabewert oder Exception; eine geprüfte Exception packt TransactionTemplate in UndeclaredThrowableException. */
    private static Object ergebnis(Closure aufruf) {
        try {
            aufruf.call()
        } catch (UndeclaredThrowableException e) {
            e.undeclaredThrowable
        } catch (Exception e) {
            e
        }
    }

    private static String name(Object ergebnis) {
        ergebnis instanceof Throwable ? ergebnis.class.simpleName : String.valueOf(ergebnis)
    }

    private List<Long> mitglieder(Long groupId) {
        jdbcTemplate.queryForList('select user_id from group_members where group_id = ? order by user_id', Long, groupId)
    }

    private int offeneHistorie(Long groupId, Long userId) {
        jdbcTemplate.queryForObject('''
                select count(*) from group_membership_history
                where group_id = ? and user_id = ? and membership_end is null''', Integer, groupId, userId)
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
