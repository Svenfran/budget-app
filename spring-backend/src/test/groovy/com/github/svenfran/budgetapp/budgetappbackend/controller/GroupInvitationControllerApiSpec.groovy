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
