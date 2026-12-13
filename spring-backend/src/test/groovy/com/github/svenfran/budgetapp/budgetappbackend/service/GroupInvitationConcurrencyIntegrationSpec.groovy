package com.github.svenfran.budgetapp.budgetappbackend.service

import com.github.svenfran.budgetapp.budgetappbackend.constants.CostShareMode
import com.github.svenfran.budgetapp.budgetappbackend.constants.InvitationStartResult
import com.github.svenfran.budgetapp.budgetappbackend.dto.CreateGroupInvitationDto
import com.github.svenfran.budgetapp.budgetappbackend.dto.RemoveGroupMemberDto
import com.github.svenfran.budgetapp.budgetappbackend.dto.SettlementPaymentDto
import com.github.svenfran.budgetapp.budgetappbackend.dto.UserDto
import com.github.svenfran.budgetapp.budgetappbackend.entity.User
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.GroupInvitationExpiredException
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.MemberAlreadyExistsException
import com.github.svenfran.budgetapp.budgetappbackend.helper.DateUtils
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.DatabaseCleaner
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.IntegrationSpec
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.TestData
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
import java.sql.SQLException
import java.time.LocalDate
import java.util.concurrent.Callable
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

/**
 * Gleichzeitige Einladungsänderungen derselben Gruppe (DIV-125, AK5): Alle sperren zuerst die Gruppenzeile und laufen
 * deshalb nacheinander. Überlappung erzwungen: T1 hält seine Transaktion offen, bis T2 nachweislich auf eine Sperre
 * wartet (pg_stat_activity), dann committet T1.
 *
 * Commit-abhängig: keine Test-Transaktion, Aufräumen vor jedem Feature; jeder Thread meldet sich selbst an.
 * <p>
 * DIV-134 (AK11, Plan Kap. 7.3): Beitritt gegen Entfernen. Sperrsonden ({@code FOR UPDATE NOWAIT} aus einer dritten
 * Transaktion) prüfen, welche Zeilen eine offen gehaltene Transaktion sperrt; {@link #t2OhneWarten} prüft Abläufe, in
 * denen T2 gar nicht warten darf; bei {@link #ueberlappend} wird festgehalten, worauf T2 wartet.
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
    @Autowired GroupService groupService
    @Autowired SettlementService settlementService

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

    def "T18-Rest: zwei gleichzeitige Beitritte desselben Nutzers mit festem Code und Bestätigung: eine Mitgliedschaft ab dem festen Tag"() {
        given:
        def wg = fixtures.group()
        def cleo = fixtures.user()
        def groupId = wg.group.id
        def code = erstellenAb(wg.owner, groupId, FEST)
        LOG.info('Szenario: Gruppe {} mit Code ab {}; T1 und T2 lassen Cleo {} mit Bestätigung beitreten', groupId, FEST, cleo.id)

        when:
        def (r1, r2) = ueberlappend(cleo, { groupInvitationService.join(code, cleo.id, FEST).id }, cleo,
                { groupInvitationService.join(code, cleo.id, FEST).id })
        def mitglieder = mitglieder(groupId)
        def offen = offeneZeilen(groupId, cleo.id)
        LOG.info('T1 -> {}, T2 -> {}; Mitglieder {}, offene Zeilen Cleo {}', r1, name(r2), mitglieder, offen)

        then:
        r1 == groupId
        r2 instanceof MemberAlreadyExistsException
        mitglieder == [cleo.id]
        offen == [FEST]
    }

    // ----- Beitritt gegen Entfernen (DIV-134, AK11, Plan Kap. 7.3) -----

    def "Sperrsonde: offen gehaltenes Entfernen sperrt weder Gruppenzeile noch Nutzerzeile eines Beitretenden"() {
        given:
        def ben = fixtures.user()
        def cleo = fixtures.user()
        def wg = fixtures.group(members: [ben])
        def groupId = wg.group.id
        zahlung(wg.owner, ben, groupId)
        LOG.info('Szenario: Gruppe {} mit Settlement, Owner {}, Mitglied Ben {}; T1 entfernt Ben und hält offen; Sonden auf ' +
                'Gruppe {} und Cleo {}', groupId, wg.owner.id, ben.id, groupId, cleo.id)

        when:
        def (r1, r2, sonden) = t2OhneWarten(wg.owner, { entfernen(groupId, ben.id) }, cleo, { 'keine Aktion' },
                { [gruppe: zeileFrei('group_details', groupId), cleo: zeileFrei('user_details', cleo.id),
                   ben: zeileFrei('user_details', ben.id)] })
        LOG.info('T1 -> {}; Sonden während T1 (frei?) {}', name(r1), sonden)

        then:
        r1 == 'ok'
        sonden == [gruppe: true, cleo: true, ben: true]
    }

    def "Sperrsonde (Gegenprobe): offen gehaltener Beitritt sperrt Gruppenzeile und Nutzerzeile des Beitretenden"() {
        given:
        def cleo = fixtures.user()
        def wg = fixtures.group()
        def groupId = wg.group.id
        def code = erstellenAb(wg.owner, groupId, FEST)
        LOG.info('Szenario: Gruppe {} mit Code ab {}; T1 Cleo {} tritt bei und hält offen; Sonden auf Gruppe und Cleo', groupId,
                FEST, cleo.id)

        when:
        def (r1, r2, sonden) = t2OhneWarten(cleo, { def id = groupInvitationService.join(code, cleo.id, FEST).id; entityManager.flush(); id },
                wg.owner, { 'keine Aktion' },
                { [gruppe: zeileFrei('group_details', groupId), cleo: zeileFrei('user_details', cleo.id)] })
        LOG.info('T1 -> {}; Sonden während T1 (frei?) {}', name(r1), sonden)

        then:
        r1 == groupId
        sonden == [gruppe: false, cleo: false]
    }

    def "T37a: Beitritt Cleo (fester Code) zuerst offen, Entfernen Ben wartet nur an den Settlements: beide erfolgreich"() {
        given:
        def ben = fixtures.user()
        def cleo = fixtures.user()
        def wg = fixtures.group(members: [ben])
        def groupId = wg.group.id
        zahlung(wg.owner, ben, groupId)
        def code = erstellenAb(wg.owner, groupId, FEST)
        LOG.info('Szenario: Gruppe {} mit Settlement und Code ab {}; T1 Cleo {} tritt bei und hält offen, T2 Owner entfernt Ben {}',
                groupId, FEST, cleo.id, ben.id)

        when:
        def (r1, r2) = ueberlappend(cleo, { groupInvitationService.join(code, cleo.id, FEST).id }, wg.owner,
                { entfernen(groupId, ben.id) })
        def mitglieder = mitglieder(groupId)
        def (cleoOffen, benOffen) = [offeneZeilen(groupId, cleo.id), offeneZeilen(groupId, ben.id)]
        LOG.info('T1 -> {}, T2 -> {}; T2 wartete auf: {}; Mitglieder {}, offene Zeilen Cleo {}, Ben {}', r1, name(r2), letzteWartende,
                mitglieder, cleoOffen, benOffen)

        then:
        r1 == groupId
        r2 == 'ok'
        letzteWartende.contains('settlement')
        mitglieder == [cleo.id]
        cleoOffen == [FEST]
        benOffen == []
    }

    def "T37b: Entfernen Ben zuerst offen, Beitritt Cleo (fester Code) wartet nur an den Settlements: beide erfolgreich"() {
        given:
        def ben = fixtures.user()
        def cleo = fixtures.user()
        def wg = fixtures.group(members: [ben])
        def groupId = wg.group.id
        zahlung(wg.owner, ben, groupId)
        def code = erstellenAb(wg.owner, groupId, FEST)
        LOG.info('Szenario: Gruppe {} mit Settlement und Code ab {}; T1 Owner entfernt Ben {} und hält offen, T2 Cleo {} tritt bei',
                groupId, FEST, ben.id, cleo.id)

        when:
        def (r1, r2) = ueberlappend(wg.owner, { entfernen(groupId, ben.id) }, cleo,
                { groupInvitationService.join(code, cleo.id, FEST).id })
        def mitglieder = mitglieder(groupId)
        def (cleoOffen, benOffen) = [offeneZeilen(groupId, cleo.id), offeneZeilen(groupId, ben.id)]
        LOG.info('T1 -> {}, T2 -> {}; T2 wartete auf: {}; Mitglieder {}, offene Zeilen Cleo {}, Ben {}', r1, name(r2), letzteWartende,
                mitglieder, cleoOffen, benOffen)

        then:
        r1 == 'ok'
        r2 == groupId
        letzteWartende.contains('settlement')
        mitglieder == [cleo.id]
        cleoOffen == [FEST]
        benOffen == []
    }

    def "T36a: Austritt Anna zuerst offen, Beitritt Anna (fester Code) läuft ohne Warten: 403; danach (T36c) Wiedereintritt nur ab heute"() {
        given:
        def anna = fixtures.user()
        def wg = fixtures.group(members: [anna])
        def groupId = wg.group.id
        def code = erstellenAb(wg.owner, groupId, FEST)
        LOG.info('Szenario: Gruppe {}, Mitglied Anna {}, Code ab {}; T1 Anna tritt aus und hält offen, T2 Anna tritt bei; heute {}',
                groupId, anna.id, FEST, testClock.today)

        when:
        def (r1, r2) = t2OhneWarten(anna, { entfernen(groupId, anna.id) }, anna,
                { groupInvitationService.join(code, anna.id, FEST).id })
        def mitglieder = mitglieder(groupId)
        def zeilen = zeilenAnna(groupId, anna.id)
        LOG.info('T1 -> {}, T2 -> {}; Mitglieder {}, Zeilen Anna {}', name(r1), name(r2), mitglieder, zeilen)

        then:
        r1 == 'ok'
        r2 instanceof MemberAlreadyExistsException
        mitglieder == []
        zeilen == [[START_ALT, testClock.today]]

        when: 'T36c: Beitritt mit Code ab FEST nach dem Austritt heute'
        def (vorschau, beginn) = wiedereintritt(anna, groupId, code)

        then:
        vorschau.startResult == InvitationStartResult.CONFLICT_EARLIER_MEMBERSHIP
        vorschau.costShareStart == testClock.today
        vorschau.previousMembershipEnd == testClock.today
        beginn == [testClock.today]
        zeilenAnna(groupId, anna.id) == [[START_ALT, testClock.today], [testClock.today, null]]
    }

    def "T36b: Beitritt Anna (fester Code) zuerst: 403 in T1 abgefangen, T1 hält Sperren; Austritt Anna läuft ohne Warten; T36c danach"() {
        given:
        def anna = fixtures.user()
        def wg = fixtures.group(members: [anna])
        def groupId = wg.group.id
        def code = erstellenAb(wg.owner, groupId, FEST)
        LOG.info('Szenario: Gruppe {}, Mitglied Anna {}, Code ab {}; T1 Anna tritt bei (403, Transaktion bleibt offen), T2 Anna ' +
                'tritt aus; heute {}', groupId, anna.id, FEST, testClock.today)

        when:
        def (r1, r2, sonden) = t2OhneWarten(anna, { groupInvitationService.join(code, anna.id, FEST).id }, anna,
                { entfernen(groupId, anna.id) },
                { [gruppe: zeileFrei('group_details', groupId), anna: zeileFrei('user_details', anna.id)] })
        def mitglieder = mitglieder(groupId)
        def zeilen = zeilenAnna(groupId, anna.id)
        LOG.info('T1 -> {} (zurückgerollt), T2 -> {}; Sonden während T1 (frei?) {}; Mitglieder {}, Zeilen Anna {}', name(r1),
                name(r2), sonden, mitglieder, zeilen)

        then:
        r1 instanceof MemberAlreadyExistsException
        sonden == [gruppe: false, anna: false]
        r2 == 'ok'
        mitglieder == []
        zeilen == [[START_ALT, testClock.today]]
        0 * notificationService.sendGroupMemberAddedNotification(*_)

        when: 'T36c: Beitritt mit Code ab FEST nach dem Austritt heute'
        def (vorschau, beginn) = wiedereintritt(anna, groupId, code)

        then:
        vorschau.startResult == InvitationStartResult.CONFLICT_EARLIER_MEMBERSHIP
        beginn == [testClock.today]
        zeilenAnna(groupId, anna.id) == [[START_ALT, testClock.today], [testClock.today, null]]
    }

    /** Fester Beteiligungsbeginn der Codes in diesen Features (vor heute = REFERENCE_DATE, nach Gruppenbeginn). */
    private static final LocalDate FEST = TestData.REFERENCE_DATE.minusDays(14)

    /** Beginn der Fixture-Mitgliedschaften (Fixtures.group, memberSince-Standard). */
    private static final LocalDate START_ALT = TestData.REFERENCE_DATE.minusYears(1)

    /** Anfrage der Verbindung, die zuletzt in wartetAufSperre() wartete (pg_stat_activity.query), fürs Log und den Nachweis. */
    String letzteWartende

    /** Code mit festem Beteiligungsbeginn (eigene Transaktion), normalisiert. */
    private String erstellenAb(User owner, Long groupId, LocalDate fest) {
        inTransaction(owner) {
            groupInvitationService.createInvitation(groupId, new CreateGroupInvitationDto(CostShareMode.CUSTOM, fest, null))
                    .invitation().code.replace('-', '')
        }
    }

    /** Entfernen bzw. Austritt wie die App (GroupService) und alle Schreibvorgänge sofort ausführen; Ergebnis 'ok'. */
    private String entfernen(Long groupId, Long memberId) {
        groupService.removeMemberFromGroup(new RemoveGroupMemberDto(id: groupId, member: new UserDto(id: memberId)))
        entityManager.flush()
        'ok'
    }

    /** Ausgleichszahlung Owner an Mitglied (eigene Transaktion), damit Beitritt und Entfernen die Settlements sperren. */
    private void zahlung(User owner, User an, Long groupId) {
        inTransaction(owner) {
            settlementService.addSettlementPayment(new SettlementPaymentDto(10d, groupId, new UserDto(id: an.id),
                    TestData.REFERENCE_DATE.minusDays(5)))
        }
    }

    /** T36c: Vorschau und Beitritt mit der Alternative heute, nacheinander; liefert Vorschau und die offenen Beginne. */
    private List wiedereintritt(User nutzer, Long groupId, String code) {
        def vorschau = inTransaction(nutzer) { groupInvitationService.preview(code, nutzer.id) }
        inTransaction(nutzer) { groupInvitationService.join(code, nutzer.id, vorschau.costShareStart) }
        def beginn = offeneZeilen(groupId, nutzer.id)
        LOG.info('T36c: preview -> {} ab {}, letzter Austritt {}; join mit Bestätigung -> offene Zeilen {}', vorschau.startResult,
                vorschau.costShareStart, vorschau.previousMembershipEnd, beginn)
        [vorschau, beginn]
    }

    /** Beginne (UTC-Tage) der offenen Zeilen des Nutzers in der Gruppe. */
    private List<LocalDate> offeneZeilen(Long groupId, Long userId) {
        jdbcTemplate.queryForList('''select membership_start from group_membership_history
                where group_id = ? and user_id = ? and membership_end is null order by id''', java.sql.Timestamp, groupId, userId)
                .collect { DateUtils.toLocalDate(it) }
    }

    /** Alle Zeilen des Nutzers als [Beginn, Ende] (UTC-Tage), nach Beginn sortiert. */
    private List<List<LocalDate>> zeilenAnna(Long groupId, Long userId) {
        jdbcTemplate.queryForList('''select membership_start, membership_end from group_membership_history
                where group_id = ? and user_id = ? order by membership_start, id''', groupId, userId)
                .collect { [DateUtils.toLocalDate(it.membership_start as Date),
                            it.membership_end == null ? null : DateUtils.toLocalDate(it.membership_end as Date)] }
    }

    /**
     * Sperrsonde: versucht die Zeile aus einer eigenen Transaktion mit {@code FOR UPDATE NOWAIT} zu sperren. {@code false},
     * wenn eine andere Transaktion eine kollidierende Sperre hält ({@code FOR KEY SHARE} und stärker, SQLState 55P03).
     */
    private boolean zeileFrei(String tabelle, Long id) {
        try {
            transaction.execute { jdbcTemplate.queryForList("select id from ${tabelle} where id = ? for update nowait".toString(), id) }
            true
        } catch (DataAccessException e) {
            def ursache = e.mostSpecificCause
            assert ursache instanceof SQLException && ursache.SQLState == '55P03': "Sonde unerwartet fehlgeschlagen: $e"
            false
        }
    }

    /**
     * T1 führt {@code erster} aus und hält seine Transaktion offen (bei einer Exception wird sie in T1 abgefangen und T1 am
     * Ende zurückgerollt). Währenddessen laufen optional {@code sonden} und dann T2 vollständig: T2 darf nicht warten, sonst
     * scheitert der Test am Zeitlimit. Danach endet T1. Liefert [T1, T2, Sonden].
     */
    private List t2OhneWarten(User nutzer1, Closure erster, User nutzer2, Closure zweiter, Closure sonden = null) {
        def ersterAusgefuehrt = new CountDownLatch(1)
        def endeFreigabe = new CountDownLatch(1)
        def pool = Executors.newFixedThreadPool(2)
        try {
            def t1 = pool.submit({
                loginAs(nutzer1)
                try {
                    transaction.execute { status ->
                        def result = ergebnis(erster)
                        ersterAusgefuehrt.countDown()
                        assert endeFreigabe.await(TIMEOUT, TimeUnit.SECONDS)
                        if (result instanceof Throwable) {
                            status.setRollbackOnly()
                        }
                        result
                    }
                } finally {
                    SecurityContextHolder.clearContext()
                }
            } as Callable)
            assert ersterAusgefuehrt.await(TIMEOUT, TimeUnit.SECONDS): "T1 nicht ausgeführt: ${t1.isDone() ? t1.get() : 'läuft'}"
            def sondenErgebnis = sonden?.call()
            def t2 = pool.submit({ ergebnis { inTransaction(nutzer2, zweiter) } } as Callable)
            def r2
            try {
                r2 = t2.get(TIMEOUT_OHNE_WARTEN, TimeUnit.SECONDS)
            } catch (TimeoutException e) {
                throw new AssertionError("T2 wartet, solange T1 offen ist (Wartende: ${wartendeAnfragen()})", e)
            }
            endeFreigabe.countDown()
            [t1.get(TIMEOUT, TimeUnit.SECONDS), r2, sondenErgebnis]
        } finally {
            schliessen(pool, endeFreigabe)
        }
    }

    /** Zeitlimit für T2 in t2OhneWarten: ohne Sperrkonflikt läuft T2 in Millisekunden. */
    private static final long TIMEOUT_OHNE_WARTEN = 10

    private List<String> wartendeAnfragen() {
        jdbcTemplate.queryForList(
                "select query from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'", String)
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

    /**
     * Wartet, bis genau eine Verbindung auf eine Sperre wartet (T2 hängt an einer Sperre von T1), und merkt sich deren
     * Anfrage in {@link #letzteWartende} (DIV-134: Nachweis, worauf T2 wartet).
     */
    private void wartetAufSperre() {
        new PollingConditions(timeout: TIMEOUT).eventually {
            assert wartendeAnfragen().size() == 1
        }
        letzteWartende = wartendeAnfragen().join(' | ')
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
