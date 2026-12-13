package com.github.svenfran.budgetapp.budgetappbackend.service

import com.github.svenfran.budgetapp.budgetappbackend.constants.CostShareMode
import com.github.svenfran.budgetapp.budgetappbackend.constants.InvitationRevokeReason
import com.github.svenfran.budgetapp.budgetappbackend.dto.CreateGroupInvitationDto
import com.github.svenfran.budgetapp.budgetappbackend.dto.RemoveGroupMemberDto
import com.github.svenfran.budgetapp.budgetappbackend.dto.UserDto
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.GroupInvitationExpiredException
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.GroupNotFoundException
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.InvalidGroupInvitationException
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.InvalidInvitationCostShareStartException
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.InvitationSettingsConflictException
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.InvitationStartConfirmationRequiredException
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.MemberAlreadyExistsException
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.NotOwnerOfGroupException
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.UserNotFoundException
import com.github.svenfran.budgetapp.budgetappbackend.helper.DateUtils
import com.github.svenfran.budgetapp.budgetappbackend.helper.GroupInvitationCodes
import com.github.svenfran.budgetapp.budgetappbackend.repository.CartRepository
import com.github.svenfran.budgetapp.budgetappbackend.repository.GroupInvitationRepository
import com.github.svenfran.budgetapp.budgetappbackend.repository.GroupMembershipHistoryRepository
import com.github.svenfran.budgetapp.budgetappbackend.repository.GroupRepository
import com.github.svenfran.budgetapp.budgetappbackend.repository.UserRepository
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.IntegrationSpec
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.TestData
import org.slf4j.Logger
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.jdbc.core.JdbcTemplate

import java.time.Duration
import java.time.LocalDate
import java.time.ZoneOffset

import static com.github.svenfran.budgetapp.budgetappbackend.constants.InvitationStartResult.*

/**
 * Einladungen verwalten (DIV-125, Phase 2): Status, Erstellen, Widerruf, nur für den Owner; F4 (nicht entschlüsselbare
 * Einladung wird ersetzt). Zeit über testClock (Start: REFERENCE_DATE 00:00 UTC). Codes werden nicht geloggt.
 */
class GroupInvitationServiceIntegrationSpec extends IntegrationSpec {

    private static final Logger LOG = LoggerFactory.getLogger(GroupInvitationServiceIntegrationSpec)

    private static final def START = TestData.REFERENCE_DATE.atStartOfDay()

    @Autowired GroupInvitationService groupInvitationService
    @Autowired GroupInvitationRepository groupInvitationRepository
    @Autowired GroupInvitationCodes codes
    @Autowired JdbcTemplate jdbcTemplate
    @Autowired GroupService groupService
    @Autowired GroupRepository groupRepository
    @Autowired GroupMembershipHistoryRepository membershipRepository
    @Autowired CartRepository cartRepository
    @Autowired UserRepository userRepository

    def "Owner erstellt eine Einladung, 7 Tage gültig, Code als zwei Viererblöcke und entschlüsselbar"() {
        given:
        def wg = fixtures.group()
        def groupId = wg.group.id
        loginAs(wg.owner)
        LOG.info('Szenario: Gruppe {}, Owner {}, keine Einladung; Uhr {}', groupId, wg.owner.id, testClock.instant())

        when:
        def result = groupInvitationService.createInvitation(groupId)
        flushAndClear()
        def gespeichert = groupInvitationRepository.findFirstByGroupIdAndRevokedAtIsNull(groupId).get()
        LOG.info('createInvitation(Gruppe {}) -> created {}, erstellt {}, läuft ab {}; gespeichert Einladung {} von User {}',
                groupId, result.created(), result.invitation().createdAt, result.invitation().expiresAt,
                gespeichert.id, gespeichert.createdByUserId)

        then:
        result.created()
        result.invitation().code ==~ /[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}/
        result.invitation().createdAt == START.toInstant(ZoneOffset.UTC)
        result.invitation().expiresAt == START.plusDays(7).toInstant(ZoneOffset.UTC)
        gespeichert.createdByUserId == wg.owner.id
        gespeichert.expiresAt == START.plusDays(7)
        gespeichert.codeHash == codes.hash(result.invitation().code.replace('-', ''))
        codes.decrypt(groupId, gespeichert.codeEncrypted) == result.invitation().code.replace('-', '')
    }

    def "Zweites Erstellen gibt die aktive Einladung zurück, statt eine neue anzulegen"() {
        given:
        def wg = fixtures.group()
        def groupId = wg.group.id
        loginAs(wg.owner)
        def erste = groupInvitationService.createInvitation(groupId)
        flushAndClear()
        testClock.advance(Duration.ofDays(1))
        LOG.info('Szenario: Gruppe {} mit aktiver Einladung (erstellt {}); Uhr +1 Tag', groupId, erste.invitation().createdAt)

        when:
        def zweite = groupInvitationService.createInvitation(groupId)
        def status = groupInvitationService.getActiveInvitation(groupId)
        LOG.info('createInvitation erneut -> created {}, gleicher Code {}; Status gleicher Code {}', zweite.created(),
                zweite.invitation().code == erste.invitation().code, status.get().code == erste.invitation().code)

        then:
        !zweite.created()
        zweite.invitation().code == erste.invitation().code
        zweite.invitation().expiresAt == erste.invitation().expiresAt
        status.get().code == erste.invitation().code
    }

    def "DIV-134: Ab Gruppenbeginn speichert den Gruppenbeginn als festes Datum, ab Beitritt NULL"() {
        given:
        def wg = fixtures.group(startDate: LocalDate.of(2025, 1, 1))
        def groupId = wg.group.id
        loginAs(wg.owner)
        LOG.info('Szenario: Gruppe {} (Beginn 2025-01-01), Owner {}, keine Einladung', groupId, wg.owner.id)

        when:
        def ersteDto = groupInvitationService.createInvitation(groupId,
                new CreateGroupInvitationDto(CostShareMode.GROUP_START, null, null)).invitation()
        flushAndClear()
        def erste = groupInvitationRepository.findFirstByGroupIdAndRevokedAtIsNull(groupId).get()
        def zweiteDto = groupInvitationService.createInvitation(groupId,
                new CreateGroupInvitationDto(CostShareMode.JOIN_DATE, null, true)).invitation()
        flushAndClear()
        def zweite = groupInvitationRepository.findFirstByGroupIdAndRevokedAtIsNull(groupId).get()
        def alt = groupInvitationRepository.findById(erste.id).get()
        LOG.info('createInvitation GROUP_START -> {} (gespeichert {}); JOIN_DATE mit replaceExisting -> {} (gespeichert {}); '
                + 'alte Einladung {} beendet {}', ersteDto.costShareStart, erste.costShareStart, zweiteDto.costShareStart,
                zweite.costShareStart, alt.id, alt.revokeReason)

        then:
        ersteDto.costShareStart == LocalDate.of(2025, 1, 1)
        erste.costShareStart == LocalDate.of(2025, 1, 1)
        zweiteDto.costShareStart == null
        zweite.costShareStart == null
        zweite.id != erste.id
        alt.revokeReason == InvitationRevokeReason.REPLACED
    }

    def "DIV-134: Konflikt und ungültiger Body werfen, ohne die aktive Einladung zu ändern"() {
        given:
        def wg = fixtures.group(startDate: LocalDate.of(2025, 1, 1))
        def groupId = wg.group.id
        loginAs(wg.owner)
        groupInvitationService.createInvitation(groupId,
                new CreateGroupInvitationDto(CostShareMode.CUSTOM, LocalDate.of(2025, 3, 10), null))
        flushAndClear()
        def aktivId = groupInvitationRepository.findFirstByGroupIdAndRevokedAtIsNull(groupId).get().id
        LOG.info('Szenario: Gruppe {} mit aktiver Einladung {} ab 2025-03-10; Owner sendet {}', groupId, aktivId, body)

        when:
        LOG.info('createInvitation(Gruppe {}, {}), erwartet {}', groupId, body, erwartet.simpleName)
        groupInvitationService.createInvitation(groupId, body)

        then:
        thrown(erwartet)
        def offen = groupInvitationRepository.findFirstByGroupIdAndRevokedAtIsNull(groupId).get()
        offen.id == aktivId
        offen.costShareStart == LocalDate.of(2025, 3, 10)

        where:
        body                                                                                  || erwartet
        new CreateGroupInvitationDto(CostShareMode.JOIN_DATE, null, null)                     || InvitationSettingsConflictException
        new CreateGroupInvitationDto(CostShareMode.CUSTOM, LocalDate.of(2025, 6, 16), true)   || InvalidInvitationCostShareStartException
        new CreateGroupInvitationDto(null, null, true)                                        || InvalidInvitationCostShareStartException
    }

    def "Status ohne Einladung ist leer"() {
        given:
        def wg = fixtures.group()
        loginAs(wg.owner)
        LOG.info('Szenario: Gruppe {} ohne Einladung, Owner {}', wg.group.id, wg.owner.id)

        when:
        def status = groupInvitationService.getActiveInvitation(wg.group.id)
        LOG.info('getActiveInvitation(Gruppe {}) -> vorhanden {}', wg.group.id, status.isPresent())

        then:
        status.isEmpty()
    }

    def "Status #stunden Stunden nach Erstellung: aktiv #aktiv (Grenzfall genau 7 Tage = abgelaufen)"() {
        given:
        def wg = fixtures.group()
        loginAs(wg.owner)
        groupInvitationService.createInvitation(wg.group.id)
        flushAndClear()
        testClock.advance(Duration.ofHours(stunden))
        LOG.info('Szenario: Gruppe {} mit Einladung von {}; Uhr jetzt {}', wg.group.id, START, testClock.instant())

        when:
        def status = groupInvitationService.getActiveInvitation(wg.group.id)
        LOG.info('getActiveInvitation(Gruppe {}) -> vorhanden {}', wg.group.id, status.isPresent())

        then:
        status.isPresent() == aktiv

        where:
        stunden || aktiv
        167     || true
        168     || false
        169     || false
    }

    def "Abgelaufene Einladung wird beim Erstellen mit REPLACED beendet und durch einen neuen Code ersetzt"() {
        given:
        def wg = fixtures.group()
        def groupId = wg.group.id
        loginAs(wg.owner)
        def alt = groupInvitationService.createInvitation(groupId)
        flushAndClear()
        def altId = groupInvitationRepository.findFirstByGroupIdAndRevokedAtIsNull(groupId).get().id
        testClock.advance(Duration.ofDays(7))
        LOG.info('Szenario: Gruppe {} mit Einladung {}, Uhr +7 Tage (abgelaufen)', groupId, altId)

        when:
        def neu = groupInvitationService.createInvitation(groupId)
        flushAndClear()
        def alte = groupInvitationRepository.findById(altId).get()
        def offen = groupInvitationRepository.findFirstByGroupIdAndRevokedAtIsNull(groupId).get()
        LOG.info('createInvitation -> created {}, neuer Code {}; alte Einladung {} beendet {} ({}), offene Einladung {}',
                neu.created(), neu.invitation().code != alt.invitation().code, altId, alte.revokedAt, alte.revokeReason, offen.id)

        then:
        neu.created()
        neu.invitation().code != alt.invitation().code
        neu.invitation().expiresAt == START.plusDays(14).toInstant(ZoneOffset.UTC)
        alte.revokedAt == START.plusDays(7)
        alte.revokeReason == InvitationRevokeReason.REPLACED
        offen.id != altId
    }

    def "Widerruf beendet die Einladung mit REVOKED, danach ist der Status leer"() {
        given:
        def wg = fixtures.group()
        def groupId = wg.group.id
        loginAs(wg.owner)
        groupInvitationService.createInvitation(groupId)
        flushAndClear()
        def einladungId = groupInvitationRepository.findFirstByGroupIdAndRevokedAtIsNull(groupId).get().id
        testClock.advance(Duration.ofHours(2))
        LOG.info('Szenario: Gruppe {} mit aktiver Einladung {}, Uhr +2 h', groupId, einladungId)

        when:
        groupInvitationService.revokeInvitation(groupId)
        flushAndClear()
        def status = groupInvitationService.getActiveInvitation(groupId)
        def einladung = groupInvitationRepository.findById(einladungId).get()
        LOG.info('revokeInvitation(Gruppe {}) -> Einladung {} beendet {} ({}), Status vorhanden {}',
                groupId, einladungId, einladung.revokedAt, einladung.revokeReason, status.isPresent())

        then:
        status.isEmpty()
        einladung.revokedAt == START.plusHours(2)
        einladung.revokeReason == InvitationRevokeReason.REVOKED
    }

    def "Widerruf ohne offene Einladung ändert nichts und wirft nicht"() {
        given:
        def wg = fixtures.group()
        loginAs(wg.owner)
        LOG.info('Szenario: Gruppe {} ohne Einladung', wg.group.id)

        when:
        groupInvitationService.revokeInvitation(wg.group.id)
        flushAndClear()
        def offen = groupInvitationRepository.findFirstByGroupIdAndRevokedAtIsNull(wg.group.id)
        LOG.info('revokeInvitation(Gruppe {}) -> offene Einladung vorhanden {}', wg.group.id, offen.isPresent())

        then:
        noExceptionThrown()
        offen.isEmpty()
    }

    def "#rolle darf die Einladung nicht #aktion (NotOwnerOfGroupException)"() {
        given:
        def ben = fixtures.user()
        def fremd = fixtures.user()
        def wg = fixtures.group(members: [ben])
        def nutzer = rolle == 'Mitglied' ? ben : fremd
        loginAs(nutzer)
        LOG.info('Szenario: Gruppe {}, Owner {}, Mitglied {}, Fremder {}; angemeldet als {}', wg.group.id, wg.owner.id,
                ben.id, fremd.id, rolle)

        when:
        LOG.info('{} als {}, erwartet NotOwnerOfGroupException', aktion, rolle)
        aufruf(groupInvitationService, wg.group.id)

        then:
        thrown(NotOwnerOfGroupException)

        where:
        rolle      | aktion       | aufruf
        'Mitglied' | 'lesen'      | LESEN
        'Mitglied' | 'erstellen'  | ERSTELLEN
        'Mitglied' | 'widerrufen' | WIDERRUFEN
        'Fremder'  | 'lesen'      | LESEN
        'Fremder'  | 'erstellen'  | ERSTELLEN
        'Fremder'  | 'widerrufen' | WIDERRUFEN
    }

    private static final Closure LESEN = { GroupInvitationService s, Long id -> s.getActiveInvitation(id) }
    private static final Closure ERSTELLEN = { GroupInvitationService s, Long id -> s.createInvitation(id) }
    private static final Closure WIDERRUFEN = { GroupInvitationService s, Long id -> s.revokeInvitation(id) }

    def "Unbekannte Gruppe ergibt GroupNotFoundException"() {
        given:
        def anna = fixtures.user()
        loginAs(anna)
        LOG.info('Szenario: User {}, Gruppe -1 existiert nicht', anna.id)

        when:
        LOG.info('createInvitation(Gruppe -1), erwartet GroupNotFoundException')
        groupInvitationService.createInvitation(-1L)

        then:
        thrown(GroupNotFoundException)
    }

    def "F4: nicht entschlüsselbare Einladung – Status leer und REPLACED, Erstellen liefert danach eine neue"() {
        given:
        def wg = fixtures.group()
        def groupId = wg.group.id
        loginAs(wg.owner)
        groupInvitationService.createInvitation(groupId)
        flushAndClear()
        def kaputtId = unbrauchbar(groupId)
        LOG.info('Szenario: Gruppe {}, Einladung {} mit unbrauchbarem Ciphertext', groupId, kaputtId)

        when:
        def status = groupInvitationService.getActiveInvitation(groupId)
        flushAndClear()
        def kaputt = groupInvitationRepository.findById(kaputtId).get()
        def neu = groupInvitationService.createInvitation(groupId)
        flushAndClear()
        def statusDanach = groupInvitationService.getActiveInvitation(groupId)
        LOG.info('Status -> vorhanden {}; Einladung {} beendet ({}); Erstellen -> created {}; Status danach gleicher Code {}',
                status.isPresent(), kaputtId, kaputt.revokeReason, neu.created(), statusDanach.get().code == neu.invitation().code)

        then:
        status.isEmpty()
        kaputt.revokedAt == START
        kaputt.revokeReason == InvitationRevokeReason.REPLACED
        neu.created()
        statusDanach.get().code == neu.invitation().code
    }

    def "F4: direktes Erstellen bei nicht entschlüsselbarer aktiver Einladung ersetzt sie"() {
        given:
        def wg = fixtures.group()
        def groupId = wg.group.id
        loginAs(wg.owner)
        groupInvitationService.createInvitation(groupId)
        flushAndClear()
        def kaputtId = unbrauchbar(groupId)
        LOG.info('Szenario: Gruppe {}, aktive Einladung {} mit unbrauchbarem Ciphertext, kein Status-Aufruf vorher', groupId, kaputtId)

        when:
        def neu = groupInvitationService.createInvitation(groupId)
        flushAndClear()
        def kaputt = groupInvitationRepository.findById(kaputtId).get()
        def offen = groupInvitationRepository.findFirstByGroupIdAndRevokedAtIsNull(groupId).get()
        LOG.info('createInvitation -> created {}; Einladung {} beendet ({}); offene Einladung {}',
                neu.created(), kaputtId, kaputt.revokeReason, offen.id)

        then:
        neu.created()
        kaputt.revokeReason == InvitationRevokeReason.REPLACED
        offen.id != kaputtId
        codes.decrypt(groupId, offen.codeEncrypted) == neu.invitation().code.replace('-', '')
    }

    // ----- Vorschau (Phase 4) -----

    def "Vorschau liefert Name, Owner-Name, Währung, Mitgliederzahl und Ablauf; alreadyMember für #rolle: #erwartet"() {
        given:
        def anna = fixtures.user(name: 'Montse')
        def ben = fixtures.user()
        def fremd = fixtures.user()
        def wg = fixtures.group(owner: anna, members: [ben])
        wg.group.name = 'Urlaub Norwegen'
        flushAndClear()
        loginAs(anna)
        def code = groupInvitationService.createInvitation(wg.group.id).invitation().code.replace('-', '')
        flushAndClear()
        def nutzer = [Owner: anna, Mitglied: ben, Fremder: fremd][rolle]
        LOG.info('Szenario: Gruppe {} "Urlaub Norwegen" (EUR), Owner {} "Montse", Mitglied {}, Fremder {}; Vorschau als {}',
                wg.group.id, anna.id, ben.id, fremd.id, rolle)

        when:
        def vorschau = groupInvitationService.preview(code, nutzer.id)
        LOG.info('preview als {} -> Gruppe {}, Owner {}, {}, {} Mitglieder, läuft ab {}, alreadyMember {}', rolle,
                vorschau.groupName, vorschau.ownerName, vorschau.currencyCode, vorschau.memberCount, vorschau.expiresAt,
                vorschau.alreadyMember)

        then:
        vorschau.groupName == 'Urlaub Norwegen'
        vorschau.ownerName == 'Montse'
        vorschau.currencyCode == 'EUR'
        vorschau.memberCount == 2
        vorschau.expiresAt == START.plusDays(7).toInstant(ZoneOffset.UTC)
        vorschau.alreadyMember == erwartet

        where:
        rolle      || erwartet
        'Owner'    || true
        'Mitglied' || true
        'Fremder'  || false
    }

    def "Vorschau mit #fall ergibt #exception.simpleName"() {
        given:
        def wg = fixtures.group()
        def fremd = fixtures.user()
        loginAs(wg.owner)
        def code = groupInvitationService.createInvitation(wg.group.id).invitation().code.replace('-', '')
        flushAndClear()
        vorbereitung(groupInvitationService, testClock, wg.group.id)
        flushAndClear()
        LOG.info('Szenario: Gruppe {} mit Einladung, Fall: {}', wg.group.id, fall)

        when:
        LOG.info('preview als Fremder {}, erwartet {}', fremd.id, exception.simpleName)
        groupInvitationService.preview(fall == 'unbekanntem Code' ? 'ZZZZZZZZ' : code, fremd.id)

        then:
        thrown(exception)

        where:
        fall                      | vorbereitung                                                            || exception
        'unbekanntem Code'        | { s, c, id -> }                                                         || InvalidGroupInvitationException
        'abgelaufener Einladung'  | { s, c, id -> c.advance(Duration.ofDays(7)) }                           || GroupInvitationExpiredException
        'widerrufener Einladung'  | { s, c, id -> s.revokeInvitation(id) }                                  || GroupInvitationExpiredException
    }

    // ----- Beitritt (Phase 5) -----

    def "Beitritt: Mitglied mit offener MEMBER-Historie ab heute (created_at = jetzt), add-group-member an die Gruppe, Antwort ist die Gruppe mit startDate"() {
        given:
        def ben = fixtures.user()
        def cleo = fixtures.user()
        def wg = fixtures.group(members: [ben], startDate: TestData.REFERENCE_DATE.minusYears(2))
        def groupId = wg.group.id
        def code = einladung(wg)
        testClock.today = TestData.REFERENCE_DATE.plusDays(2)
        testClock.advance(Duration.ofHours(9))
        def jetzt = testClock.instant().toEpochMilli()
        loginAs(cleo)
        LOG.info('Szenario: Gruppe {}, Owner {}, Mitglied {}; Cleo {} tritt am {} bei (Uhr {})', groupId, wg.owner.id, ben.id,
                cleo.id, testClock.today, testClock.instant())

        when:
        def gruppe = groupInvitationService.join(code, cleo.id)
        flushAndClear()
        def mitglieder = groupRepository.findById(groupId).get().members*.id.sort()
        def historie = membershipRepository.findByGroupIdAndUserId(groupId, cleo.id).collect {
            [it.type.name(), DateUtils.toLocalDate(it.membershipStart), it.membershipEnd, it.createdAt.time] }
        LOG.info('join -> Gruppe {} ({}, startDate {}), Mitglieder {}, Cleos Historie {}', gruppe.id, gruppe.name,
                gruppe.startDate, mitglieder, historie)

        then:
        gruppe.id == groupId
        gruppe.userDto.id == wg.owner.id
        gruppe.currencyCode == 'EUR'
        gruppe.startDate == TestData.REFERENCE_DATE.minusYears(2)
        mitglieder == [ben.id, cleo.id].sort()
        historie == [['MEMBER', TestData.REFERENCE_DATE.plusDays(2), null, jetzt]]
        1 * notificationService.sendGroupMemberAddedNotification(groupId, {
            it.updatedMember.id == cleo.id && it.startDate == TestData.REFERENCE_DATE.minusYears(2) })
    }

    def "Wiedereintritt per Code: neue MEMBER-Historie, die alte bleibt beendet, die Einkäufe sind wieder sichtbar, fremde gelöschte bleiben gelöscht"() {
        given: "neben Bens Einkauf ein bereits gelöschter Einkauf des Owners als Gegenprobe"
        def ben = fixtures.user()
        def wg = fixtures.group(members: [ben])
        def groupId = wg.group.id
        def bensEinkaufId = fixtures.cart(wg, user: ben).id
        def ownerEinkaufId = fixtures.cart(wg, deleted: true).id
        flushAndClear()
        loginAs(userRepository.findById(wg.owner.id).get())
        groupService.removeMemberFromGroup(new RemoveGroupMemberDto(id: groupId, member: new UserDto(id: ben.id)))
        def code = einladung(wg)
        testClock.today = TestData.REFERENCE_DATE.plusDays(3)
        loginAs(userRepository.findById(ben.id).get())
        LOG.info('Szenario: Gruppe {}, Ben {} am {} entfernt (Einkauf {} gelöscht markiert), tritt am {} per Code wieder bei; gelöschter Owner-Einkauf {}',
                groupId, ben.id, TestData.REFERENCE_DATE, bensEinkaufId, testClock.today, ownerEinkaufId)

        when:
        groupInvitationService.join(code, ben.id)
        flushAndClear()
        def geloescht = cartRepository.findById(bensEinkaufId).get().deleted
        def ownerEinkaufGeloescht = cartRepository.findById(ownerEinkaufId).get().deleted
        def historie = membershipRepository.findByGroupIdAndUserId(groupId, ben.id).sort { it.id }.collect {
            [DateUtils.toLocalDate(it.membershipStart), it.membershipEnd == null ? null : DateUtils.toLocalDate(it.membershipEnd)] }
        LOG.info('join -> Einkauf gelöscht {}, Owner-Einkauf gelöscht {}, Bens Historie {}', geloescht, ownerEinkaufGeloescht, historie)

        then:
        !geloescht
        ownerEinkaufGeloescht
        historie == [[TestData.REFERENCE_DATE.minusYears(1), TestData.REFERENCE_DATE],
                     [TestData.REFERENCE_DATE.plusDays(3), null]]
    }

    def "#rolle tritt per Code bei: MemberAlreadyExistsException, nichts geändert, keine Notification"() {
        given:
        def ben = fixtures.user()
        def wg = fixtures.group(members: [ben])
        def code = einladung(wg)
        def nutzer = rolle == 'Owner' ? wg.owner : ben
        loginAs(userRepository.findById(nutzer.id).get())
        LOG.info('Szenario: Gruppe {}, Owner {}, Mitglied {}; {} tritt bei', wg.group.id, wg.owner.id, ben.id, rolle)

        when:
        LOG.info('join als {}, erwartet MemberAlreadyExistsException', rolle)
        groupInvitationService.join(code, nutzer.id)

        then:
        thrown(MemberAlreadyExistsException)
        0 * notificationService._

        where:
        rolle << ['Owner', 'Mitglied']
    }

    def "Derselbe Code ist mehrfach nutzbar: zwei Nutzer treten nacheinander bei"() {
        given:
        def wg = fixtures.group()
        def cleo = fixtures.user()
        def dora = fixtures.user()
        def code = einladung(wg)
        LOG.info('Szenario: Gruppe {} mit Einladung; Cleo {} und Dora {} treten nacheinander bei', wg.group.id, cleo.id, dora.id)

        when:
        loginAs(cleo)
        groupInvitationService.join(code, cleo.id)
        loginAs(dora)
        groupInvitationService.join(code, dora.id)
        flushAndClear()
        def mitglieder = groupRepository.findById(wg.group.id).get().members*.id.sort()
        LOG.info('zwei Beitritte -> Mitglieder {}', mitglieder)

        then:
        mitglieder == [cleo.id, dora.id].sort()
    }

    def "Beitritt mit #fall ergibt #exception.simpleName, keine Notification"() {
        given:
        def wg = fixtures.group()
        def cleo = fixtures.user()
        def code = einladung(wg)
        if (fall == 'genau abgelaufener Einladung') {
            testClock.advance(Duration.ofDays(7))
        } else if (fall == 'widerrufener Einladung') {
            groupInvitationService.revokeInvitation(wg.group.id)
            flushAndClear()
        }
        loginAs(cleo)
        LOG.info('Szenario: Gruppe {} mit Einladung, Fall {}; Cleo {} tritt bei', wg.group.id, fall, cleo.id)

        when:
        LOG.info('join als Cleo, erwartet {}', exception.simpleName)
        groupInvitationService.join(fall == 'unbekanntem Code' ? 'ZZZZZZZZ' : code, cleo.id)

        then:
        thrown(exception)
        0 * notificationService._

        where:
        fall                           || exception
        'unbekanntem Code'             || InvalidGroupInvitationException
        'genau abgelaufener Einladung' || GroupInvitationExpiredException
        'widerrufener Einladung'       || GroupInvitationExpiredException
    }

    def "Beitritt eine Sekunde vor Ablauf ist noch möglich"() {
        given:
        def wg = fixtures.group()
        def cleo = fixtures.user()
        def code = einladung(wg)
        testClock.advance(Duration.ofDays(7).minusSeconds(1))
        loginAs(cleo)
        LOG.info('Szenario: Gruppe {} mit Einladung bis {}, Uhr {}; Cleo {} tritt bei', wg.group.id,
                START.plusDays(7), testClock.instant(), cleo.id)

        when:
        def gruppe = groupInvitationService.join(code, cleo.id)
        LOG.info('join -> Gruppe {}', gruppe.id)

        then:
        gruppe.id == wg.group.id
    }

    def "Beitritt eines inzwischen gelöschten Kontos (E-Mail weicht vom Principal ab): UserNotFoundException, nichts geändert"() {
        given:
        def wg = fixtures.group()
        def cleo = fixtures.user()
        def code = einladung(wg)
        loginAs(cleo)
        jdbcTemplate.update('update user_details set email = ? where id = ?', "deleted_${cleo.id}@example.com".toString(), cleo.id)
        flushAndClear()
        LOG.info('Szenario: Gruppe {} mit Einladung; Cleo {} angemeldet, ihr Konto ist inzwischen anonymisiert', wg.group.id, cleo.id)

        when:
        LOG.info('join als Cleo, erwartet UserNotFoundException')
        groupInvitationService.join(code, cleo.id)

        then:
        thrown(UserNotFoundException)
        0 * notificationService._
    }

    /** Erstellt als Owner eine Einladung und liefert den normalisierten Code. */
    // ----- Beteiligungsbeginn bei Vorschau und Beitritt (DIV-134, Phase 3); Gruppe ab 01.01.2026, heute 07.12.2026 -----

    def "AK2 (T10/T11): Anna mit #fall: Beginn #ergebnis am #beginn, alte Zeiträume unverändert, created_at = jetzt"() {
        given:
        def anna = fixtures.user()
        def wg = gruppe2026()
        annasZeitraeume(wg, anna)
        def code = einladungAb(wg, fest == null ? null : tag(fest))
        def vorher = historie(wg.group.id, anna.id)
        def jetzt = testClock.instant()
        loginAs(anna)
        LOG.info('Szenario: Gruppe {} (ab 01.01.), Anna {} mit 4 Zeiträumen bis 15.11.; Code {}; Uhr {}; Bestätigung {}',
                wg.group.id, anna.id, fest ?: 'ab Beitritt', jetzt, bestaetigt)

        when:
        def vorschau = groupInvitationService.preview(code, anna.id)
        groupInvitationService.join(code, anna.id, bestaetigt == null ? null : tag(bestaetigt))
        flushAndClear()
        def nachher = historie(wg.group.id, anna.id)
        def neu = nachher.find { !(it.id in vorher*.id) }
        LOG.info('preview -> {} ab {} (Bestätigung {}); join -> neue Zeile {} ab {} (created_at {}), {} alte Zeilen',
                vorschau.startResult, vorschau.costShareStart, vorschau.confirmationRequired, neu?.id, neu?.membership_start,
                neu?.created_at, nachher.size() - 1)

        then:
        vorschau.startResult == ergebnis
        vorschau.costShareStart == tag(beginn)
        vorschau.confirmationRequired == (fest != null)
        nachher.size() == vorher.size() + 1
        nachher.findAll { it.id in vorher*.id } == vorher
        neu.type == 'MEMBER'
        neu.membership_end == null
        neu.membership_start.toInstant() == (ergebnis == FIXED_DATE ? tag(beginn).atStartOfDay().toInstant(ZoneOffset.UTC) : jetzt)
        neu.created_at.toInstant() == jetzt
        1 * notificationService.sendGroupMemberAddedNotification(wg.group.id, { it.updatedMember.id == anna.id })

        where:
        fall                                  | fest     | bestaetigt || ergebnis                    | beginn
        'ab Beitritt'                         | null     | null       || JOIN_DATE                   | '07.12.'
        'ab Beitritt, Bestätigung ignoriert'  | null     | '01.01.'   || JOIN_DATE                   | '07.12.'
        'fest 01.12.'                         | '01.12.' | '01.12.'   || FIXED_DATE                  | '01.12.'
        'fest 20.11.'                         | '20.11.' | '20.11.'   || FIXED_DATE                  | '20.11.'
        'fest 15.11. (= letzter Austritt)'    | '15.11.' | '15.11.'   || FIXED_DATE                  | '15.11.'
        'fest 01.11., Alternative bestätigt'  | '01.11.' | '07.12.'   || CONFLICT_EARLIER_MEMBERSHIP | '07.12.'
        'fest 01.01., Alternative bestätigt'  | '01.01.' | '07.12.'   || CONFLICT_EARLIER_MEMBERSHIP | '07.12.'
    }

    def "T12: Konflikt meldet angefordertes Datum und letzten Austritt; der Beginn ist heute, nie der letzte Austritt"() {
        given:
        def anna = fixtures.user()
        def wg = gruppe2026()
        annasZeitraeume(wg, anna)
        def code = einladungAb(wg, tag('01.11.'))
        loginAs(anna)
        LOG.info('Szenario: Gruppe {}, Anna {} (letzter Austritt 15.11.), Code ab 01.11., heute {}', wg.group.id, anna.id,
                testClock.today)

        when:
        def vorschau = groupInvitationService.preview(code, anna.id)
        groupInvitationService.join(code, anna.id, vorschau.costShareStart)
        flushAndClear()
        def beginn = DateUtils.toLocalDate(membershipRepository.findByUserIdAndGroupIdAndMembershipEndIsNull(anna.id, wg.group.id)
                .membershipStart)
        LOG.info('preview -> {} ab {}, angefordert {}, letzter Austritt {}; join -> Beginn {}', vorschau.startResult,
                vorschau.costShareStart, vorschau.requestedCostShareStart, vorschau.previousMembershipEnd, beginn)

        then:
        vorschau.startResult == CONFLICT_EARLIER_MEMBERSHIP
        vorschau.costShareStart == tag('07.12.')
        vorschau.requestedCostShareStart == tag('01.11.')
        vorschau.previousMembershipEnd == tag('15.11.')
        beginn == tag('07.12.')
    }

    def "AK3 (T14): Code ab 01.10. für #person: Beginn am #beginn"() {
        given:
        def nutzer = fixtures.user()
        def wg = gruppe2026()
        zeitraeume.each { von, bis -> zeitraum(wg, nutzer, von, bis) }
        def code = einladungAb(wg, tag('01.10.'))
        loginAs(nutzer)
        LOG.info('Szenario: Gruppe {}, {} = User {} mit Zeiträumen {}; Code ab 01.10., heute {}', wg.group.id, person, nutzer.id,
                zeitraeume, testClock.today)

        when:
        groupInvitationService.join(code, nutzer.id, tag(beginn))
        flushAndClear()
        def offen = membershipRepository.findByUserIdAndGroupIdAndMembershipEndIsNull(nutzer.id, wg.group.id)
        LOG.info('join mit Bestätigung {} -> Beginn {}', beginn, offen.membershipStart)

        then:
        DateUtils.toLocalDate(offen.membershipStart) == tag(beginn)

        where:
        person                    | zeitraeume                                                         || beginn
        'Anna (Austritt 15.11.)'  | [['01.01.', '15.02.'], ['01.03.', '30.04.'], ['01.06.', '31.07.'], ['01.09.', '15.11.']] || '07.12.'
        'Ben (nie Mitglied)'      | []                                                                 || '01.10.'
        'Clara (Austritt 15.08.)' | [['01.03.', '15.08.']]                                             || '01.10.'
        'David (Austritt 01.10.)' | [['01.03.', '01.10.']]                                             || '01.10.'
        'Erik (Austritt 20.10.)'  | [['01.03.', '20.10.']]                                             || '07.12.'
    }

    def "T13 (AK5): Code #fest mit Bestätigung #bestaetigt: 409 mit Beginn #beginn, keine Mitgliedschaft, keine Zeile, keine Notification"() {
        given:
        def anna = fixtures.user()
        def wg = gruppe2026()
        annasZeitraeume(wg, anna)
        def code = einladungAb(wg, tag(fest))
        def vorher = historie(wg.group.id, anna.id)
        loginAs(anna)
        LOG.info('Szenario: Gruppe {}, Anna {} (letzter Austritt 15.11.), Code ab {}, heute {}', wg.group.id, anna.id, fest,
                testClock.today)

        when:
        LOG.info('join(Anna, Bestätigung {}), erwartet InvitationStartConfirmationRequiredException', bestaetigt)
        groupInvitationService.join(code, anna.id, bestaetigt == null ? null : tag(bestaetigt))

        then:
        def e = thrown(InvitationStartConfirmationRequiredException)
        e.errorDetails == [costShareStart: tag(beginn), startResult: ergebnis.name()]
        groupRepository.findById(wg.group.id).get().members*.id.every { it != anna.id }
        historie(wg.group.id, anna.id) == vorher
        0 * notificationService.sendGroupMemberAddedNotification(*_)

        where:
        fest     | bestaetigt || ergebnis                    | beginn
        '20.11.' | null       || FIXED_DATE                  | '20.11.'
        '20.11.' | '21.11.'   || FIXED_DATE                  | '20.11.'
        '20.11.' | '07.12.'   || FIXED_DATE                  | '20.11.'
        '01.11.' | null       || CONFLICT_EARLIER_MEMBERSHIP | '07.12.'
        '01.11.' | '01.11.'   || CONFLICT_EARLIER_MEMBERSHIP | '07.12.'
        '01.11.' | '15.11.'   || CONFLICT_EARLIER_MEMBERSHIP | '07.12.'
    }

    def "T20 (AK5): Tageswechsel zwischen Vorschau und Beitritt bei #fall: #erwartet"() {
        given:
        def anna = fixtures.user()
        def wg = gruppe2026()
        annasZeitraeume(wg, anna)
        def code = einladungAb(wg, tag(fest))
        loginAs(anna)
        def vorschau = groupInvitationService.preview(code, anna.id)
        testClock.advance(Duration.ofDays(1))
        LOG.info('Szenario: Gruppe {}, Anna {}, Code ab {}; Vorschau am 07.12. zeigte {} ab {}; Beitritt am {}', wg.group.id,
                anna.id, fest, vorschau.startResult, vorschau.costShareStart, testClock.today)

        when:
        def fehler = null
        try {
            groupInvitationService.join(code, anna.id, vorschau.costShareStart)
        } catch (InvitationStartConfirmationRequiredException e) {
            fehler = e
        }
        flushAndClear()
        def offen = membershipRepository.findByUserIdAndGroupIdAndMembershipEndIsNull(anna.id, wg.group.id)
        LOG.info('join mit Bestätigung {} -> {}, offene Zeile ab {}', vorschau.costShareStart,
                fehler ? fehler.errorDetails : 'ok', offen?.membershipStart)

        then:
        (fehler == null) == (erwartet == 'Erfolg')
        fehler == null || fehler.errorDetails == [costShareStart: tag('08.12.'), startResult: 'CONFLICT_EARLIER_MEMBERSHIP']
        (offen == null ? null : DateUtils.toLocalDate(offen.membershipStart)) == (beginn == null ? null : tag(beginn))

        where:
        fall                | fest     || erwartet | beginn
        'Konfliktalternative' | '01.11.' || '409'    | null
        'festem Datum'      | '20.11.' || 'Erfolg' | '20.11.'
    }

    def "T38/AK6: #fall: Vorschau und Beitritt 409 INVITATION_START_INVALID, keine Mitgliedschaft, Historie unverändert"() {
        given:
        def cleo = fixtures.user()
        def wg = gruppe2026()
        def code = einladungAb(wg, tag('01.10.'))
        vorbereitung.call(this, wg, cleo)
        flushAndClear()
        def vorher = historie(wg.group.id, cleo.id)
        loginAs(cleo)
        LOG.info('Szenario: Gruppe {} (ab 01.01.), Cleo {}, Code ab 01.10.; Fall {}; Historie {}', wg.group.id, cleo.id,
                fall, vorher.collect { [it.membership_start, it.membership_end] })

        when:
        def vorschau = fehlerVon { groupInvitationService.preview(code, cleo.id) }
        def beitritt = fehlerVon { groupInvitationService.join(code, cleo.id, tag('01.10.')) }
        LOG.info('preview -> {}, join -> {}', vorschau, beitritt)

        then:
        vorschau == 'InvitationStartInvalidException'
        beitritt == 'InvitationStartInvalidException'
        groupRepository.findById(wg.group.id).get().members*.id.every { it != cleo.id }
        historie(wg.group.id, cleo.id) == vorher
        0 * notificationService.sendGroupMemberAddedNotification(*_)

        where:
        fall                                  | vorbereitung
        'festes Datum vor dem Gruppenbeginn'  | { spec, g, u -> spec.jdbcTemplate.update("update group_invitation set cost_share_start = '2025-12-01' where group_id = ?", g.group.id) }
        'Ende vor Beginn'                     | { spec, g, u -> spec.zeitraum(g, u, '10.11.', '01.11.') }
        'echte Überlappung'                   | { spec, g, u -> spec.zeitraum(g, u, '01.03.', '30.04.'); spec.zeitraum(g, u, '15.04.', '31.05.') }
        'Ende nach heute'                     | { spec, g, u -> spec.zeitraum(g, u, '01.03.', '20.12.') }
    }

    def "T38: Austritt und Wiedereintritt am selben Tag gelten nicht als Überlappung"() {
        given:
        def cleo = fixtures.user()
        def wg = gruppe2026()
        zeitraum(wg, cleo, '01.03.', '15.11.')
        zeitraum(wg, cleo, '15.11.', '20.11.')
        def code = einladungAb(wg, null)
        loginAs(cleo)
        LOG.info('Szenario: Gruppe {}, Cleo {} mit 01.03.–15.11. und 15.11.–20.11., Code ab Beitritt', wg.group.id, cleo.id)

        when:
        groupInvitationService.join(code, cleo.id)
        flushAndClear()
        def mitglieder = groupRepository.findById(wg.group.id).get().members*.id
        LOG.info('join -> Mitglieder {}', mitglieder)

        then:
        cleo.id in mitglieder
    }

    def "AK7: #rolle mit Code mit festem Datum: Vorschau alreadyMember ohne Beginn, Beitritt 403"() {
        given:
        def ben = fixtures.user()
        def wg = gruppe2026(members: [ben])
        def code = einladungAb(wg, tag('01.10.'))
        def nutzer = rolle == 'Owner' ? wg.owner : ben
        loginAs(userRepository.findById(nutzer.id).get())
        LOG.info('Szenario: Gruppe {}, {} {}, Code ab 01.10.', wg.group.id, rolle, nutzer.id)

        when:
        def vorschau = groupInvitationService.preview(code, nutzer.id)
        def beitritt = fehlerVon { groupInvitationService.join(code, nutzer.id, tag('01.10.')) }
        LOG.info('preview -> alreadyMember {}, startResult {}, Beginn {}; join -> {}', vorschau.alreadyMember,
                vorschau.startResult, vorschau.costShareStart, beitritt)

        then:
        vorschau.alreadyMember
        vorschau.startResult == null
        vorschau.costShareStart == null
        !vorschau.confirmationRequired
        vorschau.requestedCostShareStart == null
        vorschau.previousMembershipEnd == null
        beitritt == 'MemberAlreadyExistsException'

        where:
        rolle << ['Owner', 'Mitglied']
    }

    def "T17 (AK10): rückwirkender Beitritt erzeugt keine Termine wiederkehrender Ausgaben"() {
        given:
        def cleo = fixtures.user()
        def wg = gruppe2026()
        def einkauf = fixtures.cart(wg, datePurchased: DateUtils.toDate(tag('15.09.')))
        def templateId = fixtures.template(einkauf, nextExecutionDate: tag('15.12.')).id
        def code = einladungAb(wg, tag('01.02.'))
        def einkaeufeVorher = einkaeufe(wg.group.id)
        loginAs(cleo)
        LOG.info('Szenario: Gruppe {}, Template {} (nächster Termin 15.12.), {} Einkäufe; Cleo {} tritt ab 01.02. bei',
                wg.group.id, templateId, einkaeufeVorher, cleo.id)

        when:
        groupInvitationService.join(code, cleo.id, tag('01.02.'))
        flushAndClear()
        def naechsterTermin = jdbcTemplate.queryForObject('select next_execution_date from cart_template where id = ?',
                java.sql.Date, templateId).toLocalDate()
        def einkaeufeNachher = einkaeufe(wg.group.id)
        LOG.info('join -> nächster Termin {}, {} Einkäufe', naechsterTermin, einkaeufeNachher)

        then:
        naechsterTermin == tag('15.12.')
        einkaeufeNachher == einkaeufeVorher
    }

    def "T23 (AK9): add-group-member-Payload trägt den Mitgliedschaftsbeginn des Neuen (rückwirkend) und den des Owners"() {
        given:
        def ben = fixtures.user()
        def cleo = fixtures.user()
        def wg = gruppe2026(members: [ben])
        def code = einladungAb(wg, tag('01.10.'))
        def (groupId, cleoId, benId) = [wg.group.id, cleo.id, ben.id]
        def payload = null // vor when: deklariert, weil Spock die Interaktion aus then: vorzieht
        loginAs(cleo)
        LOG.info('Szenario: Gruppe {} (Owner und Ben {} ab 01.01.), Code ab 01.10.; Cleo {} tritt am {} bei', groupId, benId,
                cleoId, testClock.today)

        when:
        groupInvitationService.join(code, cleoId, tag('01.10.'))
        LOG.info('join -> add-group-member gesendet (Inhalt siehe Interaktion)')

        then:
        1 * notificationService.sendGroupMemberAddedNotification(groupId, _) >> { args -> payload = args[1] }
        payload.ownerMembershipStart == tag('01.01.')
        payload.members.collectEntries { [(it.id): it.membershipStart] } == [(benId): tag('01.01.'), (cleoId): tag('01.10.')]
        payload.updatedMember.id == cleoId
    }

    /** Gruppe mit Owner ab 01.01.2026 (= Gruppenbeginn); Uhr auf 07.12.2026 10:00 UTC. */
    private def gruppe2026(Map args = [:]) {
        def wg = fixtures.group([memberSince: tag('01.01.')] + args)
        testClock.today = tag('07.12.')
        testClock.advance(Duration.ofHours(10))
        wg
    }

    /** Annas abgeschlossene Zeiträume aus AK2. */
    private void annasZeitraeume(def wg, def anna) {
        [['01.01.', '15.02.'], ['01.03.', '30.04.'], ['01.06.', '31.07.'], ['01.09.', '15.11.']].each { von, bis ->
            zeitraum(wg, anna, von, bis)
        }
    }

    /** Abgeschlossener Zeitraum: Beginn 09:00 UTC, Austritt 14:00 UTC (Tage zählen, nicht Uhrzeiten). */
    private void zeitraum(def wg, def nutzer, String von, String bis) {
        fixtures.membership(wg, nutzer, membershipStart: Date.from(tag(von).atTime(9, 0).toInstant(ZoneOffset.UTC)),
                membershipEnd: Date.from(tag(bis).atTime(14, 0).toInstant(ZoneOffset.UTC)),
                createdAt: Date.from(tag(von).atTime(9, 0).toInstant(ZoneOffset.UTC)))
    }

    /** Einladung des Owners mit festem Beteiligungsbeginn ({@code null} = ab Beitritt); normalisierter Code. */
    private String einladungAb(def wg, LocalDate fest) {
        loginAs(userRepository.findById(wg.owner.id).get())
        def body = fest == null ? new CreateGroupInvitationDto(CostShareMode.JOIN_DATE, null, null)
                : new CreateGroupInvitationDto(CostShareMode.CUSTOM, fest, null)
        def code = groupInvitationService.createInvitation(wg.group.id, body).invitation().code.replace('-', '')
        flushAndClear()
        code
    }

    private List<Map> historie(Long groupId, Long userId) {
        jdbcTemplate.queryForList('''select id, membership_start, membership_end, type, created_at
                from group_membership_history where group_id = ? and user_id = ? order by id''', groupId, userId)
    }

    private int einkaeufe(Long groupId) {
        jdbcTemplate.queryForObject('select count(*) from cart where group_id = ?', Integer, groupId)
    }

    /** Name der Exception des Aufrufs oder 'ok'. */
    private static String fehlerVon(Closure aufruf) {
        try {
            aufruf.call()
            'ok'
        } catch (Exception e) {
            e.class.simpleName
        }
    }

    private static LocalDate tag(String tagMonat) {
        def (t, m) = tagMonat.tokenize('.')*.toInteger()
        LocalDate.of(2026, m, t)
    }

    private String einladung(def wg) {
        loginAs(userRepository.findById(wg.owner.id).get())
        def code = groupInvitationService.createInvitation(wg.group.id).invitation().code.replace('-', '')
        flushAndClear()
        code
    }

    /** Macht den Ciphertext der offenen Einladung unbrauchbar (wie nach einer Secret-Rotation) und liefert ihre ID. */
    private Long unbrauchbar(Long groupId) {
        def id = groupInvitationRepository.findFirstByGroupIdAndRevokedAtIsNull(groupId).get().id
        jdbcTemplate.update("update group_invitation set code_encrypted = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' where id = ?", id)
        flushAndClear()
        id
    }
}
