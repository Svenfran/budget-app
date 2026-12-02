package com.github.svenfran.budgetapp.budgetappbackend.service

import com.github.svenfran.budgetapp.budgetappbackend.constants.InvitationRevokeReason
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.GroupInvitationExpiredException
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.GroupNotFoundException
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.InvalidGroupInvitationException
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.NotOwnerOfGroupException
import com.github.svenfran.budgetapp.budgetappbackend.helper.GroupInvitationCodes
import com.github.svenfran.budgetapp.budgetappbackend.repository.GroupInvitationRepository
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.IntegrationSpec
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.TestData
import org.slf4j.Logger
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.jdbc.core.JdbcTemplate

import java.time.Duration
import java.time.ZoneOffset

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

    def "Owner erstellt eine Einladung, 7 Tage gültig, Code im Format XXXX-XXXX und entschlüsselbar"() {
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

    /** Macht den Ciphertext der offenen Einladung unbrauchbar (wie nach einer Secret-Rotation) und liefert ihre ID. */
    private Long unbrauchbar(Long groupId) {
        def id = groupInvitationRepository.findFirstByGroupIdAndRevokedAtIsNull(groupId).get().id
        jdbcTemplate.update("update group_invitation set code_encrypted = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' where id = ?", id)
        flushAndClear()
        id
    }
}
