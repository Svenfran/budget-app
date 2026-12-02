package com.github.svenfran.budgetapp.budgetappbackend.service

import com.github.svenfran.budgetapp.budgetappbackend.dto.ChangeGroupOwnerDto
import com.github.svenfran.budgetapp.budgetappbackend.dto.GroupDto
import com.github.svenfran.budgetapp.budgetappbackend.dto.UserDto
import com.github.svenfran.budgetapp.budgetappbackend.entity.User
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.GroupNotFoundException
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.NotOwnerOfGroupException
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.DatabaseCleaner
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.IntegrationSpec
import org.slf4j.Logger
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.dao.DataAccessException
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
 * Gruppenlebenszyklus unter Gleichzeitigkeit (DIV-125, Phase 3): Owner-Wechsel, Währungswechsel, Einladung erstellen,
 * Gruppen- und Kontolöschung folgen dem Sperrprotokoll Nutzer → Gruppen → Settlements → Carts. Jeder Fall erzwingt die
 * Überlappung: T1 führt seinen Aufruf aus und hält die Transaktion offen, bis T2 nachweislich auf eine Sperre wartet
 * (pg_stat_activity); dann committet T1. Erfolgskriterium jeweils: kein Abbruch durch Deadlock (keine
 * DataAccessException), und das Ergebnis passt zur Reihenfolge.
 *
 * Commit-abhängig: keine Test-Transaktion, Aufräumen vor jedem Feature; jeder Thread meldet sich selbst an.
 * Muster: GroupCurrencyTransactionIntegrationSpec.
 */
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class GroupLifecycleConcurrencyIntegrationSpec extends IntegrationSpec {

    private static final Logger LOG = LoggerFactory.getLogger(GroupLifecycleConcurrencyIntegrationSpec)

    /** Sicherheitstimeout in Sekunden für Latches, das Warten auf die Sperre und die Threads. */
    private static final long TIMEOUT = 20

    /** Ergebnis eines Aufrufs ohne Rückgabewert. */
    private static final String OK = 'ok'

    @Autowired GroupService groupService
    @Autowired GroupInvitationService groupInvitationService
    @Autowired UserProfileService userProfileService
    @Autowired PlatformTransactionManager transactionManager
    @Autowired JdbcTemplate jdbcTemplate
    @Autowired DatabaseCleaner databaseCleaner

    TransactionTemplate transaction

    def setup() {
        databaseCleaner.truncateAll()
        transaction = new TransactionTemplate(transactionManager)
    }

    // ----- Owner-Wechsel vs. Kontolöschung des bisherigen Owners -----

    def "Owner-Wechsel zuerst, dann Kontolöschung des bisherigen Owners: Gruppe bleibt, der Gelöschte tritt nur aus"() {
        given:
        def anna = fixtures.user()
        def ben = fixtures.user()
        def groupId = fixtures.group(owner: anna, members: [ben]).group.id
        LOG.info('Szenario: Gruppe {}, Owner Anna {}, Mitglied Ben {}; T1 Owner-Wechsel an Ben, T2 löscht Annas Konto', groupId, anna.id, ben.id)

        when:
        def (r1, r2) = ueberlappend(anna, { ownerWechsel(groupId, ben.id) }, anna, { kontoLoeschen(anna.id) })
        def z = zustand(groupId)
        LOG.info('T1 -> {}, T2 -> {}; danach {}', r1, r2, z)

        then:
        keinDeadlock(r1, r2)
        r1 == OK
        r2 == OK
        z.vorhanden
        z.owner == ben.id
        z.mitglieder == []
        z.offeneHistorie == [[ben.id, 'OWNER']]
    }

    def "Kontolöschung zuerst, dann Owner-Wechsel des gelöschten Owners: Gruppe ist gelöscht, der Wechsel findet sie nicht"() {
        given:
        def anna = fixtures.user()
        def ben = fixtures.user()
        def groupId = fixtures.group(owner: anna, members: [ben]).group.id
        LOG.info('Szenario: Gruppe {}, Owner Anna {}, Mitglied Ben {}; T1 löscht Annas Konto, T2 Owner-Wechsel an Ben', groupId, anna.id, ben.id)

        when:
        def (r1, r2) = ueberlappend(anna, { kontoLoeschen(anna.id) }, anna, { ownerWechsel(groupId, ben.id) })
        def z = zustand(groupId)
        LOG.info('T1 -> {}, T2 -> {}; danach {}', r1, name(r2), z)

        then:
        keinDeadlock(r1, r2)
        r1 == OK
        r2 instanceof GroupNotFoundException
        !z.vorhanden
    }

    // ----- Owner-Wechsel vs. Kontolöschung des neuen Owners -----

    def "Owner-Wechsel zuerst, dann Kontolöschung des neuen Owners: dessen jetzt eigene Gruppe wird gelöscht"() {
        given:
        def anna = fixtures.user()
        def ben = fixtures.user()
        def groupId = fixtures.group(owner: anna, members: [ben]).group.id
        LOG.info('Szenario: Gruppe {}, Owner Anna {}, Mitglied Ben {}; T1 Owner-Wechsel an Ben, T2 löscht Bens Konto', groupId, anna.id, ben.id)

        when:
        def (r1, r2) = ueberlappend(anna, { ownerWechsel(groupId, ben.id) }, ben, { kontoLoeschen(ben.id) })
        def z = zustand(groupId)
        LOG.info('T1 -> {}, T2 -> {}; danach {}', r1, r2, z)

        then:
        keinDeadlock(r1, r2)
        r1 == OK
        r2 == OK
        !z.vorhanden
    }

    def "Kontolöschung des Mitglieds zuerst, dann Owner-Wechsel an dieses Mitglied: kein Deadlock, Wechsel scheitert, Austritt ist vollständig"() {
        given: '''Bestehende Lücke (DIV-52): changeGroupOwner prüft nicht, ob der neue Owner Mitglied ist, und scheitert an der
                  fehlenden offenen Historie (heute NullPointerException, Rollback). Geprüft werden nur Sperrverhalten und
                  konsistenter Endzustand, nicht die Art des Fehlers.'''
        def anna = fixtures.user()
        def ben = fixtures.user()
        def groupId = fixtures.group(owner: anna, members: [ben]).group.id
        LOG.info('Szenario: Gruppe {}, Owner Anna {}, Mitglied Ben {}; T1 löscht Bens Konto, T2 Owner-Wechsel an Ben', groupId, anna.id, ben.id)

        when:
        def (r1, r2) = ueberlappend(ben, { kontoLoeschen(ben.id) }, anna, { ownerWechsel(groupId, ben.id) })
        def z = zustand(groupId)
        LOG.info('T1 -> {}, T2 -> {}; danach {}', r1, name(r2), z)

        then:
        keinDeadlock(r1, r2)
        r1 == OK
        r2 instanceof Exception
        z.owner == anna.id
        z.mitglieder == []
        z.offeneHistorie == [[anna.id, 'OWNER']]
    }

    // ----- Einladung erstellen vs. Kontolöschung des Owners -----

    def "Einladung erstellen zuerst, dann Kontolöschung des Owners: Gruppe und Einladung sind gelöscht"() {
        given:
        def anna = fixtures.user()
        def groupId = fixtures.group(owner: anna).group.id
        LOG.info('Szenario: Gruppe {}, Owner Anna {}; T1 erstellt Einladung, T2 löscht Annas Konto', groupId, anna.id)

        when:
        def (r1, r2) = ueberlappend(anna, { groupInvitationService.createInvitation(groupId).created() }, anna, { kontoLoeschen(anna.id) })
        def z = zustand(groupId)
        LOG.info('T1 -> created {}, T2 -> {}; danach {}', r1, r2, z)

        then:
        keinDeadlock(r1, r2)
        r1 == true
        r2 == OK
        !z.vorhanden
        z.einladungen == 0
    }

    def "Kontolöschung des Owners zuerst, dann Einladung erstellen: Gruppe nicht gefunden, keine Einladung"() {
        given:
        def anna = fixtures.user()
        def groupId = fixtures.group(owner: anna).group.id
        LOG.info('Szenario: Gruppe {}, Owner Anna {}; T1 löscht Annas Konto, T2 erstellt Einladung', groupId, anna.id)

        when:
        def (r1, r2) = ueberlappend(anna, { kontoLoeschen(anna.id) }, anna, { groupInvitationService.createInvitation(groupId).created() })
        def z = zustand(groupId)
        LOG.info('T1 -> {}, T2 -> {}; danach {}', r1, name(r2), z)

        then:
        keinDeadlock(r1, r2)
        r1 == OK
        r2 instanceof GroupNotFoundException
        !z.vorhanden
        z.einladungen == 0
    }

    // ----- Währungswechsel vs. Kontolöschung des Owners -----

    def "Währungswechsel zuerst, dann Kontolöschung des Owners: Gruppe ist gelöscht"() {
        given:
        def anna = fixtures.user()
        def wg = fixtures.group(owner: anna)
        def groupId = wg.group.id
        LOG.info('Szenario: Gruppe {}, Owner Anna {}; T1 wechselt auf USD, T2 löscht Annas Konto', groupId, anna.id)

        when:
        def (r1, r2) = ueberlappend(anna, { waehrungWechseln(groupId, wg.group.name) }, anna, { kontoLoeschen(anna.id) })
        def z = zustand(groupId)
        LOG.info('T1 -> {}, T2 -> {}; danach {}', r1, r2, z)

        then:
        keinDeadlock(r1, r2)
        r1 == 'USD'
        r2 == OK
        !z.vorhanden
    }

    def "Kontolöschung des Owners zuerst, dann Währungswechsel: der Wechsel findet die Gruppe nicht"() {
        given:
        def anna = fixtures.user()
        def wg = fixtures.group(owner: anna)
        def groupId = wg.group.id
        LOG.info('Szenario: Gruppe {}, Owner Anna {}; T1 löscht Annas Konto, T2 wechselt auf USD', groupId, anna.id)

        when:
        def (r1, r2) = ueberlappend(anna, { kontoLoeschen(anna.id) }, anna, { waehrungWechseln(groupId, wg.group.name) })
        def z = zustand(groupId)
        LOG.info('T1 -> {}, T2 -> {}; danach {}', r1, name(r2), z)

        then:
        keinDeadlock(r1, r2)
        r1 == OK
        r2 instanceof GroupNotFoundException
        !z.vorhanden
    }

    // ----- Owner-Wechsel vs. Gruppenlöschung -----

    def "Owner-Wechsel zuerst, dann Gruppenlöschung durch den bisherigen Owner: nicht mehr Owner, Gruppe bleibt"() {
        given:
        def anna = fixtures.user()
        def ben = fixtures.user()
        def groupId = fixtures.group(owner: anna, members: [ben]).group.id
        LOG.info('Szenario: Gruppe {}, Owner Anna {}, Mitglied Ben {}; T1 Owner-Wechsel an Ben, T2 Anna löscht die Gruppe', groupId, anna.id, ben.id)

        when:
        def (r1, r2) = ueberlappend(anna, { ownerWechsel(groupId, ben.id) }, anna, { gruppeLoeschen(groupId) })
        def z = zustand(groupId)
        LOG.info('T1 -> {}, T2 -> {}; danach {}', r1, name(r2), z)

        then:
        keinDeadlock(r1, r2)
        r1 == OK
        r2 instanceof NotOwnerOfGroupException
        z.vorhanden
        z.owner == ben.id
    }

    def "Gruppenlöschung zuerst, dann Owner-Wechsel: der Wechsel findet die Gruppe nicht"() {
        given:
        def anna = fixtures.user()
        def ben = fixtures.user()
        def groupId = fixtures.group(owner: anna, members: [ben]).group.id
        LOG.info('Szenario: Gruppe {}, Owner Anna {}, Mitglied Ben {}; T1 Anna löscht die Gruppe, T2 Owner-Wechsel an Ben', groupId, anna.id, ben.id)

        when:
        def (r1, r2) = ueberlappend(anna, { gruppeLoeschen(groupId) }, anna, { ownerWechsel(groupId, ben.id) })
        def z = zustand(groupId)
        LOG.info('T1 -> {}, T2 -> {}; danach {}', r1, name(r2), z)

        then:
        keinDeadlock(r1, r2)
        r1 == OK
        r2 instanceof GroupNotFoundException
        !z.vorhanden
    }

    // ----- Mehrgruppenfall der Kontolöschung (Review 2, F-002) -----

    def "Kontolöschung mit mehreren Gruppen wartet auf einen laufenden Owner-Wechsel in der zweiten Gruppe und sieht danach deren Stand"() {
        given: 'Ulla ist Owner von G1 (Mitglied Max) und Mitglied von G2 (Owner Olaf, Mitglieder Ulla und Max); G1 hat die kleinere ID'
        def ulla = fixtures.user()
        def max = fixtures.user()
        def olaf = fixtures.user()
        def g1Id = fixtures.group(owner: ulla, members: [max]).group.id
        def g2Id = fixtures.group(owner: olaf, members: [ulla, max]).group.id
        LOG.info('Szenario: G1 {} (Owner Ulla {}, Mitglied Max {}), G2 {} (Owner Olaf {}, Mitglieder Ulla, Max); T1 Owner-Wechsel in G2 an Max, T2 löscht Ullas Konto',
                g1Id, ulla.id, max.id, g2Id, olaf.id)

        when:
        def (r1, r2) = ueberlappend(olaf, { ownerWechsel(g2Id, max.id) }, ulla, { kontoLoeschen(ulla.id) })
        def g1 = zustand(g1Id)
        def g2 = zustand(g2Id)
        LOG.info('T1 -> {}, T2 -> {}; danach G1 {}, G2 {}', r1, r2, g1, g2)

        then:
        keinDeadlock(r1, r2)
        r1 == OK
        r2 == OK
        g1Id < g2Id
        !g1.vorhanden
        g2.owner == max.id
        g2.mitglieder == [olaf.id]
        g2.offeneHistorie == [[max.id, 'OWNER'], [olaf.id, 'MEMBER']].sort { it[0] }
    }

    // ----- Aufrufe -----

    private Object ownerWechsel(Long groupId, Long newOwnerId) {
        groupService.changeGroupOwner(new ChangeGroupOwnerDto(new UserDto(id: newOwnerId), groupId))
        OK
    }

    private Object kontoLoeschen(Long userId) {
        userProfileService.deleteUserProfile(userId)
        OK
    }

    private Object gruppeLoeschen(Long groupId) {
        groupService.deleteGroup(groupId)
        OK
    }

    private Object waehrungWechseln(Long groupId, String name) {
        groupService.updateGroup(new GroupDto(id: groupId, name: name, currencyCode: 'USD')).currencyCode
    }

    // ----- Überlappung -----

    /**
     * Führt {@code erster} als T1 aus und hält dessen Transaktion offen, bis {@code zweiter} (T2) nachweislich auf eine
     * Sperre wartet; dann committet T1. Liefert beide Ergebnisse (Rückgabewert oder geworfene Exception). Gibt im
     * finally wartende Threads frei und schließt den Pool, auch nach einem Fehler.
     */
    private List ueberlappend(User nutzer1, Closure erster, User nutzer2, Closure zweiter) {
        def ersterAusgefuehrt = new CountDownLatch(1)
        def commitFreigabe = new CountDownLatch(1)
        ExecutorService pool = Executors.newFixedThreadPool(2)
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
            new PollingConditions(timeout: TIMEOUT).eventually {
                assert wartendAufSperre() == 1
            }
            commitFreigabe.countDown()
            [t1.get(TIMEOUT, TimeUnit.SECONDS), t2.get(TIMEOUT, TimeUnit.SECONDS)]
        } finally {
            commitFreigabe.countDown()
            pool.shutdownNow()
            if (!pool.awaitTermination(TIMEOUT, TimeUnit.SECONDS)) {
                LOG.warn('Test-Threads nach {} s nicht beendet', TIMEOUT)
            }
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

    private Object inTransaction(User user, Closure aufruf) {
        loginAs(user)
        try {
            transaction.execute { aufruf.call() }
        } finally {
            SecurityContextHolder.clearContext()
        }
    }

    /** Keines der Ergebnisse ist ein Datenbankfehler (Deadlock-Abbruch, Sperr-Timeout o. ä.). */
    private static boolean keinDeadlock(Object r1, Object r2) {
        !(r1 instanceof DataAccessException) && !(r2 instanceof DataAccessException)
    }

    private static String name(Object ergebnis) {
        ergebnis instanceof Throwable ? ergebnis.class.simpleName : String.valueOf(ergebnis)
    }

    // ----- Abfragen (eigene Verbindung, alles committet) -----

    private int wartendAufSperre() {
        jdbcTemplate.queryForObject(
                "select count(*) from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
                Integer)
    }

    /** Stand der Gruppe in der Datenbank: vorhanden, Owner, Mitglieder, offene Historie [userId, Typ], Einladungen. */
    private Map zustand(Long groupId) {
        [vorhanden     : jdbcTemplate.queryForObject('select count(*) from group_details where id = ?', Integer, groupId) == 1,
         owner         : jdbcTemplate.queryForList('select owner_id from group_details where id = ?', Long, groupId).find(),
         mitglieder    : jdbcTemplate.queryForList('select user_id from group_members where group_id = ? order by user_id', Long, groupId),
         offeneHistorie: jdbcTemplate.queryForList('''
                 select user_id, type from group_membership_history
                 where group_id = ? and membership_end is null order by user_id''', groupId)
                 .collect { [it.user_id as Long, it.type as String] },
         einladungen   : jdbcTemplate.queryForObject('select count(*) from group_invitation where group_id = ?', Integer, groupId)]
    }
}
