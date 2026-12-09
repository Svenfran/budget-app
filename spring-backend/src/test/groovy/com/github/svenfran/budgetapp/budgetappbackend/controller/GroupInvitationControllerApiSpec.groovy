package com.github.svenfran.budgetapp.budgetappbackend.controller

import com.fasterxml.jackson.databind.ObjectMapper
import com.github.svenfran.budgetapp.budgetappbackend.entity.User
import com.github.svenfran.budgetapp.budgetappbackend.repository.GroupInvitationRepository
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.ApiRequests
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.IntegrationSpec
import org.slf4j.Logger
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.mock.web.MockHttpServletResponse

import java.time.Duration
import java.time.LocalDate

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post

/**
 * Admin-Endpunkte der Gruppeneinladungen (DIV-125, Phase 2) unter /api/groups/{groupId}/invitation: Status 200/204,
 * Erstellen 201/200 (idempotent), Widerruf 204; nur der Owner (403 NOT_GROUP_OWNER), 404 GROUP_NOT_FOUND, 401 ohne
 * Anmeldung. JSON-Form: code als XXXX-XXXX, createdAt/expiresAt als ISO-8601 in UTC. Codes werden nicht geloggt.
 */
class GroupInvitationControllerApiSpec extends IntegrationSpec implements ApiRequests {

    private static final Logger LOG = LoggerFactory.getLogger(GroupInvitationControllerApiSpec)

    private static final String CODE_FORMAT = /[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}/

    @Autowired ObjectMapper objectMapper
    @Autowired GroupInvitationRepository groupInvitationRepository
    @Autowired JdbcTemplate jdbcTemplate

    def "Owner erstellt eine Einladung: 201 mit Code und Zeitpunkten in UTC"() {
        given:
        def wg = fixtures.group()
        LOG.info('Szenario: Gruppe {}, Owner {}, keine Einladung; Uhr {}', wg.group.id, wg.owner.id, testClock.instant())

        when:
        def response = erstellen(wg.group.id, wg.owner)
        def body = json(response)
        LOG.info('Antwort: Felder {}, createdAt {}, expiresAt {}', body.keySet().sort(), body.createdAt, body.expiresAt)

        then:
        response.status == 201
        body.keySet() == ['code', 'createdAt', 'expiresAt'] as Set
        body.code ==~ CODE_FORMAT
        body.createdAt == '2025-06-15T00:00:00Z'
        body.expiresAt == '2025-06-22T00:00:00Z'
    }

    def "Erneutes Erstellen liefert 200 mit derselben Einladung"() {
        given:
        def wg = fixtures.group()
        def ersterCode = json(erstellen(wg.group.id, wg.owner)).code
        LOG.info('Szenario: Gruppe {} mit aktiver Einladung', wg.group.id)

        when:
        def response = erstellen(wg.group.id, wg.owner)
        def gleich = json(response).code == ersterCode
        LOG.info('Antwort: gleicher Code {}', gleich)

        then:
        response.status == 200
        gleich
    }

    def "Status: 200 mit der aktiven Einladung, nach Ablauf 204"() {
        given:
        def wg = fixtures.group()
        def code = json(erstellen(wg.group.id, wg.owner)).code
        LOG.info('Szenario: Gruppe {} mit aktiver Einladung', wg.group.id)

        when:
        def aktiv = status(wg.group.id, wg.owner)
        def gleich = json(aktiv).code == code
        testClock.advance(Duration.ofDays(7))
        def abgelaufen = status(wg.group.id, wg.owner)
        LOG.info('Antwort: aktiv {} (gleicher Code {}), nach 7 Tagen {}', aktiv.status, gleich, abgelaufen.status)

        then:
        aktiv.status == 200
        gleich
        abgelaufen.status == 204
        abgelaufen.contentAsString == ''
    }

    def "Widerruf: 204, danach Status 204; Widerruf ohne Einladung ebenfalls 204"() {
        given:
        def wg = fixtures.group()
        erstellen(wg.group.id, wg.owner)
        LOG.info('Szenario: Gruppe {} mit aktiver Einladung', wg.group.id)

        when:
        def widerruf = widerrufen(wg.group.id, wg.owner)
        def danach = status(wg.group.id, wg.owner)
        def nochmal = widerrufen(wg.group.id, wg.owner)
        LOG.info('Antwort: Widerruf {}, Status danach {}, erneuter Widerruf {}', widerruf.status, danach.status, nochmal.status)

        then:
        widerruf.status == 204
        danach.status == 204
        nochmal.status == 204
    }

    def "F4: nicht entschlüsselbare Einladung ergibt beim Status 204 statt 500"() {
        given:
        def wg = fixtures.group()
        erstellen(wg.group.id, wg.owner)
        def id = groupInvitationRepository.findFirstByGroupIdAndRevokedAtIsNull(wg.group.id).get().id
        jdbcTemplate.update("update group_invitation set code_encrypted = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' where id = ?", id)
        flushAndClear()
        LOG.info('Szenario: Gruppe {}, Einladung {} mit unbrauchbarem Ciphertext', wg.group.id, id)

        when:
        def response = status(wg.group.id, wg.owner)
        def neu = erstellen(wg.group.id, wg.owner)
        LOG.info('Antwort: Status {}, Erstellen danach {}', response.status, neu.status)

        then:
        response.status == 204
        neu.status == 201
        json(neu).code ==~ CODE_FORMAT
    }

    def "Mitglied erhält 403 NOT_GROUP_OWNER (#aktion)"() {
        given:
        def ben = fixtures.user()
        def wg = fixtures.group(members: [ben])
        LOG.info('Szenario: Gruppe {}, Owner {}, Mitglied {} ruft {} auf', wg.group.id, wg.owner.id, ben.id, aktion)

        when:
        def response = send(request(wg.group.id).header('X-Error-Format', 'json'), user: ben)
        def code = json(response).code
        LOG.info('Antwort: {} {}', response.status, code)

        then:
        response.status == 403
        code == 'NOT_GROUP_OWNER'
        0 * notificationService._

        where:
        aktion       | request
        'Status'     | { Long id -> get('/api/groups/{groupId}/invitation', id) }
        'Erstellen'  | { Long id -> post('/api/groups/{groupId}/invitation', id) }
        'Widerrufen' | { Long id -> delete('/api/groups/{groupId}/invitation', id) }
    }

    def "Fremder erhält 403 ohne X-Error-Format mit dem bisherigen Text"() {
        given:
        def fremd = fixtures.user()
        def wg = fixtures.group()
        LOG.info('Szenario: Gruppe {}, Owner {}, Fremder {} erstellt', wg.group.id, wg.owner.id, fremd.id)

        when:
        def response = erstellen(wg.group.id, fremd)
        LOG.info('Antwort: {} {}', response.status, response.contentAsString)

        then:
        response.status == 403
        response.contentAsString == "User with Id ${fremd.id} is not the owner of the Group".toString()
    }

    def "Unbekannte Gruppe: 404 GROUP_NOT_FOUND"() {
        given:
        def anna = fixtures.user()
        LOG.info('Szenario: User {}, Gruppe -1 existiert nicht', anna.id)

        when:
        def response = send(post('/api/groups/{groupId}/invitation', -1L).header('X-Error-Format', 'json'), user: anna)
        def code = json(response).code
        LOG.info('Antwort: {} {}', response.status, code)

        then:
        response.status == 404
        code == 'GROUP_NOT_FOUND'
    }

    def "Ohne Anmeldung: 401 (#aktion)"() {
        given:
        def wg = fixtures.group()
        LOG.info('Szenario: Gruppe {}, Aufruf {} ohne Anmeldung', wg.group.id, aktion)

        expect:
        send(request(wg.group.id)).status == 401

        where:
        aktion       | request
        'Status'     | { Long id -> get('/api/groups/{groupId}/invitation', id) }
        'Erstellen'  | { Long id -> post('/api/groups/{groupId}/invitation', id) }
        'Widerrufen' | { Long id -> delete('/api/groups/{groupId}/invitation', id) }
    }

    // ----- Vorschau POST /api/invitations/preview (Phase 4) -----

    def "Vorschau mit beliebiger Schreibweise des Codes: 200 mit genau den vorgesehenen Feldern"() {
        given:
        def anna = fixtures.user(name: 'Montse')
        def ben = fixtures.user()
        def fremd = fixtures.user()
        def wg = fixtures.group(owner: anna, members: [ben])
        def code = json(erstellen(wg.group.id, anna)).code as String
        def eingabe = ' ' + code.toLowerCase().replace('-', ' ') + ' '
        LOG.info('Szenario: Gruppe {}, Owner {} "Montse", Mitglied {}; Fremder {} prüft den Code in Kleinschreibung mit Leerzeichen',
                wg.group.id, anna.id, ben.id, fremd.id)

        when:
        def response = vorschau(fremd, eingabe)
        def body = json(response)
        LOG.info('Antwort: {} Felder {}, Owner {}, {} Mitglieder, alreadyMember {}', response.status, body.keySet().sort(),
                body.ownerName, body.memberCount, body.alreadyMember)

        then:
        response.status == 200
        body.keySet() == ['groupName', 'ownerName', 'currencyCode', 'memberCount', 'expiresAt', 'alreadyMember'] as Set
        body.groupName == wg.group.name
        body.ownerName == 'Montse'
        body.currencyCode == 'EUR'
        body.memberCount == 2
        body.expiresAt == '2025-06-22T00:00:00Z'
        body.alreadyMember == false
    }

    def "Vorschau mit #fall und X-Error-Format json: #status mit Code #fehlercode"() {
        given:
        def wg = fixtures.group()
        def fremd = fixtures.user()
        def code = json(erstellen(wg.group.id, wg.owner)).code as String
        vorbereitung.call(this, wg.group.id, wg.owner)
        LOG.info('Szenario: Gruppe {} mit Einladung; Fall {}', wg.group.id, fall)

        when:
        def response = send(post('/api/invitations/preview').header('X-Error-Format', 'json'), user: fremd,
                body: [code: fall == 'unbekanntem Code' ? 'ZZZZ-ZZZZ' : code])
        def body = json(response)
        LOG.info('Antwort: {} {}', response.status, body.code)

        then:
        response.status == status
        body.code == fehlercode

        where:
        fall                     | vorbereitung                                                                        || status | fehlercode
        'unbekanntem Code'       | { spec, id, owner -> }                                                              || 404    | 'INVITATION_INVALID'
        'abgelaufener Einladung' | { spec, id, owner -> spec.testClock.advance(Duration.ofDays(7)) }                   || 410    | 'INVITATION_EXPIRED'
        // flushAndClear: Alle Requests eines Features teilen die Test-Transaktion und damit den Persistence Context; der
        // Widerruf per Update-Query ändert die beim Erstellen geladene Entity dort nicht. In Produktion hat jeder
        // Request einen eigenen Persistence Context.
        'widerrufener Einladung' | { spec, id, owner -> spec.widerrufen(id, owner); spec.flushAndClear() }            || 410    | 'INVITATION_EXPIRED'
    }

    def "Vorschau ohne X-Error-Format: #status mit dem Legacy-Text '#text'"() {
        given:
        def wg = fixtures.group()
        def fremd = fixtures.user()
        def code = json(erstellen(wg.group.id, wg.owner)).code as String
        if (abgelaufen) {
            testClock.advance(Duration.ofDays(7))
        }
        LOG.info('Szenario: Gruppe {} mit Einladung, abgelaufen {}', wg.group.id, abgelaufen)

        when:
        def response = vorschau(fremd, abgelaufen ? code : 'ZZZZ-ZZZZ')
        LOG.info('Antwort: {} {}', response.status, response.contentAsString)

        then:
        response.status == status
        response.contentAsString == text

        where:
        abgelaufen || status | text
        false      || 404    | 'Invalid invitation code'
        true       || 410    | 'Invitation expired or revoked'
    }

    def "Vorschau ohne Body oder mit formal ungültigem Code: 404 INVITATION_INVALID (#fall)"() {
        given:
        def fremd = fixtures.user()
        LOG.info('Szenario: Nutzer {}, Fall {}', fremd.id, fall)

        when:
        def request = post('/api/invitations/preview').header('X-Error-Format', 'json')
        def response = mitBody ? send(request, user: fremd, body: [code: 'O0IL-1234']) : send(request, user: fremd)
        def body = json(response)
        LOG.info('Antwort: {} {}', response.status, body.code)

        then:
        response.status == 404
        body.code == 'INVITATION_INVALID'

        where:
        fall                  | mitBody
        'ohne Body'           | false
        'formal ungültig'     | true
    }

    def "Nach 20 Versuchen: 429 mit Retry-After, ohne Header als Legacy-Text, mit Header als Code"() {
        given:
        def fremd = fixtures.user()
        20.times { vorschau(fremd, 'ZZZZ-ZZZZ') }
        LOG.info('Szenario: Nutzer {} hat 20 Vorschau-Versuche verbraucht', fremd.id)

        when:
        def legacy = vorschau(fremd, 'ZZZZ-ZZZZ')
        def mitCode = send(post('/api/invitations/preview').header('X-Error-Format', 'json'), user: fremd, body: [code: 'ZZZZ-ZZZZ'])
        def code = json(mitCode).code
        LOG.info('Antwort: {} "{}" Retry-After {}; mit Header {} {}', legacy.status, legacy.contentAsString,
                legacy.getHeader('Retry-After'), mitCode.status, code)

        then:
        legacy.status == 429
        legacy.contentAsString == 'Too many invitation attempts'
        legacy.getHeader('Retry-After') == '3600'
        mitCode.status == 429
        code == 'TOO_MANY_INVITATION_ATTEMPTS'
    }

    def "Vorschau ohne Anmeldung: 401"() {
        given:
        LOG.info('Szenario: Vorschau ohne Anmeldung')

        expect:
        send(post('/api/invitations/preview'), body: [code: 'ZZZZ-ZZZZ']).status == 401
    }

    // ----- Beitritt POST /api/invitations/accept (Phase 5) -----

    def "Beitritt: 200 mit der Gruppe wie in der Seitenleiste (inkl. startDate, DIV-132), Owner ohne E-Mail"() {
        given:
        def anna = fixtures.user(name: 'Montse')
        def cleo = fixtures.user()
        def wg = fixtures.group(owner: anna, startDate: LocalDate.of(2024, 3, 1))
        def code = json(erstellen(wg.group.id, anna)).code as String
        LOG.info('Szenario: Gruppe {} (Beginn 2024-03-01), Owner {} "Montse"; Cleo {} tritt mit dem Code in Kleinschreibung bei',
                wg.group.id, anna.id, cleo.id)

        when:
        def response = beitreten(cleo, code.toLowerCase())
        def body = json(response)
        LOG.info('Antwort: {} Felder {}, id {}, Owner {}', response.status, body.keySet().sort(), body.id, body.userDto)

        then:
        response.status == 200
        body.keySet() == ['id', 'name', 'dateCreated', 'userDto', 'currencyCode', 'startDate'] as Set
        body.id == wg.group.id
        body.name == wg.group.name
        body.currencyCode == 'EUR'
        body.startDate == '2024-03-01'
        body.userDto.id == anna.id
        body.userDto.userName == 'Montse'
        body.userDto.userEmail == null
        1 * notificationService.sendGroupMemberAddedNotification(wg.group.id, _)
    }

    def "#rolle tritt bei: 403 MEMBER_ALREADY_EXISTS mit Header, ohne Header der bisherige Text"() {
        given:
        def ben = fixtures.user()
        def wg = fixtures.group(members: [ben])
        def code = json(erstellen(wg.group.id, wg.owner)).code as String
        def nutzer = rolle == 'Owner' ? wg.owner : ben
        LOG.info('Szenario: Gruppe {}, Owner {}, Mitglied {}; {} tritt bei', wg.group.id, wg.owner.id, ben.id, rolle)

        when:
        def mitCode = send(post('/api/invitations/accept').header('X-Error-Format', 'json'), user: nutzer, body: [code: code])
        def fehlercode = json(mitCode).code
        def legacy = beitreten(nutzer, code)
        LOG.info('Antwort: {} {}; ohne Header {} "{}"', mitCode.status, fehlercode, legacy.status, legacy.contentAsString)

        then:
        mitCode.status == 403
        fehlercode == 'MEMBER_ALREADY_EXISTS'
        legacy.status == 403
        legacy.contentAsString == 'Member already exists'
        0 * notificationService._

        where:
        rolle << ['Owner', 'Mitglied']
    }

    def "Beitritt mit #fall: #status mit Code #fehlercode"() {
        given:
        def wg = fixtures.group()
        def cleo = fixtures.user()
        def code = json(erstellen(wg.group.id, wg.owner)).code as String
        if (fall == 'widerrufener Einladung') {
            widerrufen(wg.group.id, wg.owner)
            flushAndClear() // siehe Vorschau-Feature: gemeinsamer Persistence Context der Requests eines Features
        } else if (fall == 'abgelaufener Einladung') {
            testClock.advance(Duration.ofDays(7))
        }
        LOG.info('Szenario: Gruppe {} mit Einladung, Fall {}; Cleo {} tritt bei', wg.group.id, fall, cleo.id)

        when:
        def response = send(post('/api/invitations/accept').header('X-Error-Format', 'json'), user: cleo,
                body: [code: fall == 'unbekanntem Code' ? 'ZZZZ-ZZZZ' : code])
        def body = json(response)
        LOG.info('Antwort: {} {}', response.status, body.code)

        then:
        response.status == status
        body.code == fehlercode
        0 * notificationService._

        where:
        fall                     || status | fehlercode
        'unbekanntem Code'       || 404    | 'INVITATION_INVALID'
        'abgelaufener Einladung' || 410    | 'INVITATION_EXPIRED'
        'widerrufener Einladung' || 410    | 'INVITATION_EXPIRED'
    }

    // DIV-127: Legacy-Pins zu I1/I2 (Groovydoc CartControllerApiSpec) auch für den Beitritt
    def "Beitritt ohne X-Error-Format mit #fall: #status mit dem Legacy-Text '#text'"() {
        given:
        def wg = fixtures.group()
        def cleo = fixtures.user()
        def code = json(erstellen(wg.group.id, wg.owner)).code as String
        if (fall == 'widerrufener Einladung') {
            widerrufen(wg.group.id, wg.owner)
            flushAndClear() // siehe Vorschau-Feature: gemeinsamer Persistence Context der Requests eines Features
        } else if (fall == 'abgelaufener Einladung') {
            testClock.advance(Duration.ofDays(7))
        }
        LOG.info('Szenario: Gruppe {} mit Einladung, Fall {}; Cleo {} tritt ohne X-Error-Format bei', wg.group.id, fall,
                cleo.id)

        when:
        def response = beitreten(cleo, fall == 'unbekanntem Code' ? 'ZZZZ-ZZZZ' : code)
        LOG.info('Antwort: {} {}', response.status, response.contentAsString)

        then:
        response.status == status
        response.contentAsString == text
        0 * notificationService._

        where:
        fall                     || status | text
        'unbekanntem Code'       || 404    | 'Invalid invitation code'
        'abgelaufener Einladung' || 410    | 'Invitation expired or revoked'
        'widerrufener Einladung' || 410    | 'Invitation expired or revoked'
    }

    def "Beitritt nach 20 Vorschauen: 429 mit Retry-After (gemeinsames Budget)"() {
        given:
        def wg = fixtures.group()
        def cleo = fixtures.user()
        def code = json(erstellen(wg.group.id, wg.owner)).code as String
        20.times { vorschau(cleo, code) }
        LOG.info('Szenario: Cleo {} hat 20 Vorschauen für Gruppe {} abgerufen', cleo.id, wg.group.id)

        when:
        def response = beitreten(cleo, code)
        LOG.info('Antwort: {} Retry-After {}', response.status, response.getHeader('Retry-After'))

        then:
        response.status == 429
        response.getHeader('Retry-After') == '3600'
        0 * notificationService.sendGroupMemberAddedNotification(*_)
    }

    def "Beitritt ohne Anmeldung: 401"() {
        given:
        LOG.info('Szenario: Beitritt ohne Anmeldung')

        expect:
        send(post('/api/invitations/accept'), body: [code: 'ZZZZ-ZZZZ']).status == 401
    }

    private MockHttpServletResponse beitreten(User user, String code) {
        send(post('/api/invitations/accept'), user: user, body: [code: code])
    }

    private MockHttpServletResponse vorschau(User user, String code) {
        send(post('/api/invitations/preview'), user: user, body: [code: code])
    }

    private MockHttpServletResponse erstellen(Long groupId, User user) {
        send(post('/api/groups/{groupId}/invitation', groupId), user: user)
    }

    private MockHttpServletResponse status(Long groupId, User user) {
        send(get('/api/groups/{groupId}/invitation', groupId), user: user)
    }

    private MockHttpServletResponse widerrufen(Long groupId, User user) {
        send(delete('/api/groups/{groupId}/invitation', groupId), user: user)
    }
}
