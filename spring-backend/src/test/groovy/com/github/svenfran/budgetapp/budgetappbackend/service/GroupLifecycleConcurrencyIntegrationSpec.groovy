package com.github.svenfran.budgetapp.budgetappbackend.service

import com.github.svenfran.budgetapp.budgetappbackend.dto.ChangeGroupOwnerDto
import com.github.svenfran.budgetapp.budgetappbackend.dto.GroupDto
import com.github.svenfran.budgetapp.budgetappbackend.dto.RemoveGroupMemberDto
import com.github.svenfran.budgetapp.budgetappbackend.dto.SettlementPaymentDto
import com.github.svenfran.budgetapp.budgetappbackend.dto.UserDto
import com.github.svenfran.budgetapp.budgetappbackend.entity.User
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.GroupInvitationExpiredException
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.GroupNotFoundException
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.InvalidGroupInvitationException
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.NotOwnerOfGroupException
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.UserNotFoundException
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
import java.util.concurrent.Callable
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * Gruppenlebenszyklus unter Gleichzeitigkeit (DIV-125, Phasen 3 und 5): Owner-Wechsel, Währungswechsel, Einladung
 * erstellen, Beitritt per Code, Settlement-Empfängerwechsel, Gruppen- und Kontolöschung folgen dem Sperrprotokoll
 * Nutzer → Gruppen → Settlements → Carts (neue Nutzersperren FOR NO KEY UPDATE). Jeder Fall erzwingt die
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
    @Autowired SettlementService settlementService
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

    // ----- Beitritt per Code (Phase 5) -----

    def "Beitritt zuerst, dann Owner-Wechsel: Mitglied bleibt, Einladung danach widerrufen"() {
        given:
        def anna = fixtures.user()
        def ben = fixtures.user()
        def cleo = fixtures.user()
        def groupId = fixtures.group(owner: anna, members: [ben]).group.id
        def code = einladung(anna, groupId)
        LOG.info('Szenario: Gruppe {}, Owner Anna {}, Mitglied Ben {}; T1 Cleo {} tritt bei, T2 Owner-Wechsel an Ben', groupId, anna.id, ben.id, cleo.id)

        when:
        def (r1, r2) = ueberlappend(cleo, { beitreten(code, cleo.id) }, anna, { ownerWechsel(groupId, ben.id) })
        def z = zustand(groupId)
        LOG.info('T1 -> {}, T2 -> {}; danach {}', name(r1), name(r2), z)

        then:
        keinDeadlock(r1, r2)
        r1 == groupId
        r2 == OK
        z.owner == ben.id
        z.mitglieder.contains(cleo.id)
        z.offeneEinladungen == 0
    }

    def "Owner-Wechsel zuerst, dann Beitritt: Einladung widerrufen (410), kein Beitritt"() {
        given:
        def anna = fixtures.user()
        def ben = fixtures.user()
        def cleo = fixtures.user()
        def groupId = fixtures.group(owner: anna, members: [ben]).group.id
        def code = einladung(anna, groupId)
        LOG.info('Szenario: Gruppe {}, Owner Anna {}, Mitglied Ben {}; T1 Owner-Wechsel an Ben, T2 Cleo {} tritt bei', groupId, anna.id, ben.id, cleo.id)

        when:
        def (r1, r2) = ueberlappend(anna, { ownerWechsel(groupId, ben.id) }, cleo, { beitreten(code, cleo.id) })
        def z = zustand(groupId)
        LOG.info('T1 -> {}, T2 -> {}; danach {}', r1, name(r2), z)

        then:
        keinDeadlock(r1, r2)
        r1 == OK
        r2 instanceof GroupInvitationExpiredException
        !z.mitglieder.contains(cleo.id)
    }

    def "Beitritt zuerst, dann Gruppenlöschung: Gruppe vollständig gelöscht, keine Rest-Mitgliedschaft"() {
        given:
        def anna = fixtures.user()
        def cleo = fixtures.user()
        def groupId = fixtures.group(owner: anna).group.id
        def code = einladung(anna, groupId)
        LOG.info('Szenario: Gruppe {}, Owner Anna {}; T1 Cleo {} tritt bei, T2 Anna löscht die Gruppe', groupId, anna.id, cleo.id)

        when:
        def (r1, r2) = ueberlappend(cleo, { beitreten(code, cleo.id) }, anna, { gruppeLoeschen(groupId) })
        def z = zustand(groupId)
        LOG.info('T1 -> {}, T2 -> {}; danach {}', name(r1), r2, z)

        then:
        keinDeadlock(r1, r2)
        r1 == groupId
        r2 == OK
        !z.vorhanden
        z.mitglieder == []
        z.historie == 0
        z.einladungen == 0
    }

    def "Gruppenlöschung zuerst, dann Beitritt: ungültiger Code"() {
        given:
        def anna = fixtures.user()
        def cleo = fixtures.user()
        def groupId = fixtures.group(owner: anna).group.id
        def code = einladung(anna, groupId)
        LOG.info('Szenario: Gruppe {}, Owner Anna {}; T1 Anna löscht die Gruppe, T2 Cleo {} tritt bei', groupId, anna.id, cleo.id)

        when:
        def (r1, r2) = ueberlappend(anna, { gruppeLoeschen(groupId) }, cleo, { beitreten(code, cleo.id) })
        def z = zustand(groupId)
        LOG.info('T1 -> {}, T2 -> {}; danach {}', r1, name(r2), z)

        then:
        keinDeadlock(r1, r2)
        r1 == OK
        r2 instanceof InvalidGroupInvitationException
        !z.vorhanden
        z.historie == 0
    }

    def "Beitritt zuerst, dann Kontolöschung des Owners: Gruppe vollständig gelöscht"() {
        given:
        def anna = fixtures.user()
        def cleo = fixtures.user()
        def groupId = fixtures.group(owner: anna).group.id
        def code = einladung(anna, groupId)
        LOG.info('Szenario: Gruppe {}, Owner Anna {}; T1 Cleo {} tritt bei, T2 löscht Annas Konto', groupId, anna.id, cleo.id)

        when:
        def (r1, r2) = ueberlappend(cleo, { beitreten(code, cleo.id) }, anna, { kontoLoeschen(anna.id) })
        def z = zustand(groupId)
        LOG.info('T1 -> {}, T2 -> {}; danach {}', name(r1), r2, z)

        then:
        keinDeadlock(r1, r2)
        r1 == groupId
        r2 == OK
        !z.vorhanden
        z.mitglieder == []
        z.historie == 0
    }

    def "Kontolöschung des Owners zuerst, dann Beitritt: ungültiger Code"() {
        given:
        def anna = fixtures.user()
        def cleo = fixtures.user()
        def groupId = fixtures.group(owner: anna).group.id
        def code = einladung(anna, groupId)
        LOG.info('Szenario: Gruppe {}, Owner Anna {}; T1 löscht Annas Konto, T2 Cleo {} tritt bei', groupId, anna.id, cleo.id)

        when:
        def (r1, r2) = ueberlappend(anna, { kontoLoeschen(anna.id) }, cleo, { beitreten(code, cleo.id) })
        def z = zustand(groupId)
        LOG.info('T1 -> {}, T2 -> {}; danach {}', r1, name(r2), z)

        then:
        keinDeadlock(r1, r2)
        r1 == OK
        r2 instanceof InvalidGroupInvitationException
        !z.vorhanden
    }

    def "Beitritt zuerst, dann Kontolöschung des Beitretenden: die neue Mitgliedschaft wird regulär beendet"() {
        given:
        def anna = fixtures.user()
        def cleo = fixtures.user()
        def groupId = fixtures.group(owner: anna).group.id
        def code = einladung(anna, groupId)
        LOG.info('Szenario: Gruppe {}, Owner Anna {}; T1 Cleo {} tritt bei, T2 löscht Cleos Konto', groupId, anna.id, cleo.id)

        when:
        def (r1, r2) = ueberlappend(cleo, { beitreten(code, cleo.id) }, cleo, { kontoLoeschen(cleo.id) })
        def z = zustand(groupId)
        LOG.info('T1 -> {}, T2 -> {}; danach {}', name(r1), r2, z)

        then:
        keinDeadlock(r1, r2)
        r1 == groupId
        r2 == OK
        z.vorhanden
        z.mitglieder == []
        z.offeneHistorie == [[anna.id, 'OWNER']]
    }

    def "Kontolöschung des Beitretenden zuerst, dann Beitritt: UserNotFoundException, keine Mitgliedschaft, keine Notification"() {
        given:
        def anna = fixtures.user()
        def cleo = fixtures.user()
        def groupId = fixtures.group(owner: anna).group.id
        def code = einladung(anna, groupId)
        LOG.info('Szenario: Gruppe {}, Owner Anna {}; T1 löscht Cleos {} Konto, T2 Cleo tritt bei', groupId, anna.id, cleo.id)

        when:
        def (r1, r2) = ueberlappend(cleo, { kontoLoeschen(cleo.id) }, cleo, { beitreten(code, cleo.id) })
        def z = zustand(groupId)
        LOG.info('T1 -> {}, T2 -> {}; danach {}', r1, name(r2), z)

        then:
        keinDeadlock(r1, r2)
        r1 == OK
        r2 instanceof UserNotFoundException
        z.mitglieder == []
        z.offeneHistorie == [[anna.id, 'OWNER']]
        0 * notificationService.sendGroupMemberAddedNotification(*_)
    }

    // ----- Wiedereintritt vs. Settlement-Empfängerwechsel (Review 3, F-001) -----

    def "Empfängerwechsel auf ein Ex-Mitglied zuerst, dann dessen Wiedereintritt: kein Deadlock, Einkauf wieder sichtbar"() {
        given:
        def s = wiedereintrittsSzenario()
        LOG.info('Szenario: Gruppe {}, Owner Anna {} zahlte an Ben {} (Settlement {}); Cleo {} ehemalig; T1 Empfänger -> Cleo, T2 Cleo tritt bei',
                s.groupId, s.anna.id, s.ben.id, s.settlementId, s.cleo.id)

        when:
        def (r1, r2) = ueberlappend(s.anna, { empfaengerWechseln(s.settlementId, s.cleo.id) }, s.cleo, { beitreten(s.code, s.cleo.id) })
        def z = zustand(s.groupId)
        def empfaenger = settlementEmpfaenger(s.settlementId)
        def geloescht = cleosSettlementCartGeloescht(s.settlementId, s.cleo.id)
        LOG.info('T1 -> {}, T2 -> {}; Empfänger {}, Cleos Settlement-Einkauf gelöscht {}, Mitglieder {}', r1, name(r2),
                empfaenger, geloescht, z.mitglieder)

        then:
        keinDeadlock(r1, r2)
        r1 == OK
        r2 == s.groupId
        empfaenger == s.cleo.id
        z.mitglieder.contains(s.cleo.id)
        geloescht == false
    }

    def "Wiedereintritt zuerst, dann Empfängerwechsel auf das wieder eingetretene Mitglied: kein Deadlock"() {
        given:
        def s = wiedereintrittsSzenario()
        LOG.info('Szenario: Gruppe {}, Owner Anna {} zahlte an Ben {} (Settlement {}); Cleo {} ehemalig; T1 Cleo tritt bei, T2 Empfänger -> Cleo',
                s.groupId, s.anna.id, s.ben.id, s.settlementId, s.cleo.id)

        when:
        def (r1, r2) = ueberlappend(s.cleo, { beitreten(s.code, s.cleo.id) }, s.anna, { empfaengerWechseln(s.settlementId, s.cleo.id) })
        def z = zustand(s.groupId)
        def empfaenger = settlementEmpfaenger(s.settlementId)
        LOG.info('T1 -> {}, T2 -> {}; Empfänger {}, Mitglieder {}', name(r1), name(r2), empfaenger, z.mitglieder)

        then:
        keinDeadlock(r1, r2)
        r1 == s.groupId
        r2 == OK
        empfaenger == s.cleo.id
        z.mitglieder.contains(s.cleo.id)
    }

    def "Die Nutzersperre des Beitritts ist FOR NO KEY UPDATE: FOR KEY SHARE wartet nicht, FOR UPDATE schon"() {
        given:
        def anna = fixtures.user()
        def cleo = fixtures.user()
        def groupId = fixtures.group(owner: anna).group.id
        def code = einladung(anna, groupId)
        LOG.info('Szenario: Gruppe {}; T1 Cleo {} tritt bei und hält die Transaktion offen; parallel Sperrversuche auf Cleos Zeile', groupId, cleo.id)
        def gesperrt = new CountDownLatch(1)
        def freigabe = new CountDownLatch(1)
        def pool = Executors.newSingleThreadExecutor()

        when:
        def t1 = pool.submit({
            ergebnis {
                inTransaction(cleo) {
                    def result = beitreten(code, cleo.id)
                    gesperrt.countDown()
                    assert freigabe.await(TIMEOUT, TimeUnit.SECONDS)
                    result
                }
            }
        } as Callable)
        assert gesperrt.await(TIMEOUT, TimeUnit.SECONDS)
        def keyShare = sperrversuch(cleo.id, 'for key share')
        def forUpdate = sperrversuch(cleo.id, 'for update')
        freigabe.countDown()
        def r1 = t1.get(TIMEOUT, TimeUnit.SECONDS)
        LOG.info('während T1: FOR KEY SHARE -> {}, FOR UPDATE -> {}; T1 -> {}', keyShare, forUpdate, name(r1))

        then:
        keyShare == 'ok'
        forUpdate == 'wartet'
        r1 == groupId

        cleanup:
        freigabe.countDown()
        pool.shutdownNow()
        pool.awaitTermination(TIMEOUT, TimeUnit.SECONDS)
    }

    // ----- Aufrufe -----

    private Object beitreten(String code, Long userId) {
        groupInvitationService.join(code, userId).id
    }

    private Object empfaengerWechseln(Long settlementId, Long empfaengerId) {
        def dto = new SettlementPaymentDto(30d, null, new UserDto(id: empfaengerId), TestData.REFERENCE_DATE)
        dto.id = settlementId
        settlementService.updateSettlementPayment(dto)
        OK
    }

    /** Erstellt als Owner eine Einladung (eigene Transaktion) und liefert den normalisierten Code. */
    private String einladung(User owner, Long groupId) {
        inTransaction(owner) { groupInvitationService.createInvitation(groupId).invitation().code.replace('-', '') }
    }

    /**
     * Gruppe mit Owner Anna und Mitglied Ben, Anna zahlte 30.00 an Ben; Cleo war Mitglied und wurde entfernt; Einladung
     * offen. Alles committet.
     */
    private Map wiedereintrittsSzenario() {
        def anna = fixtures.user()
        def ben = fixtures.user()
        def cleo = fixtures.user()
        def groupId = fixtures.group(owner: anna, members: [ben, cleo]).group.id
        def settlementId = inTransaction(anna) {
            settlementService.addSettlementPayment(
                    new SettlementPaymentDto(30d, groupId, new UserDto(id: ben.id), TestData.REFERENCE_DATE))[0].settlementId
        }
        inTransaction(anna) {
            groupService.removeMemberFromGroup(new RemoveGroupMemberDto(id: groupId, member: new UserDto(id: cleo.id)))
        }
        [anna: anna, ben: ben, cleo: cleo, groupId: groupId, settlementId: settlementId, code: einladung(anna, groupId)]
    }

    /** "ok", wenn die Sperre sofort zu bekommen ist, "wartet" bei Lock-Timeout (eigene Transaktion, 500 ms). */
    private String sperrversuch(Long userId, String modus) {
        try {
            transaction.execute {
                jdbcTemplate.execute("set local lock_timeout = '500ms'")
                jdbcTemplate.queryForList("select id from user_details where id = ? ${modus}".toString(), Long, userId)
            }
            'ok'
        } catch (DataAccessException e) {
            'wartet'
        }
    }

    // ----- Aufrufe (Phase 3) -----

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
         einladungen   : jdbcTemplate.queryForObject('select count(*) from group_invitation where group_id = ?', Integer, groupId),
         offeneEinladungen: jdbcTemplate.queryForObject(
                 'select count(*) from group_invitation where group_id = ? and revoked_at is null', Integer, groupId),
         historie      : jdbcTemplate.queryForObject('select count(*) from group_membership_history where group_id = ?', Integer, groupId)]
    }

    private Long settlementEmpfaenger(Long settlementId) {
        jdbcTemplate.queryForObject('select receiver_id from settlement where id = ?', Long, settlementId)
    }

    private Boolean cleosSettlementCartGeloescht(Long settlementId, Long cleoId) {
        // nicht find(): das liefert das erste "wahre" Element und machte aus false null
        def werte = jdbcTemplate.queryForList('select is_deleted from cart where settlement_id = ? and user_id = ?',
                Boolean, settlementId, cleoId)
        werte ? werte[0] : null
    }
}
