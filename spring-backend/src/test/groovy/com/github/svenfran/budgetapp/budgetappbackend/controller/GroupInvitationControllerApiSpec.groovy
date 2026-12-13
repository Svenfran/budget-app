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

    /** Genau diese Felder hat die Vorschau (DIV-125 + DIV-134, AK8: keine Finanzdaten). */
    private static final Set<String> VORSCHAU_FELDER = ['groupName', 'ownerName', 'currencyCode', 'memberCount', 'expiresAt',
            'alreadyMember', 'costShareStart', 'confirmationRequired', 'startResult', 'requestedCostShareStart',
            'previousMembershipEnd'] as Set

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
        body.keySet() == ['code', 'createdAt', 'expiresAt', 'costShareStart'] as Set
        body.code ==~ CODE_FORMAT
        body.createdAt == '2025-06-15T00:00:00Z'
        body.expiresAt == '2025-06-22T00:00:00Z'
        body.costShareStart == null
    }

    // ----- Beteiligungsbeginn beim Erstellen (DIV-134, R2 Kap. 7.3) -----

    def "Erstellen mit Modus #modus: 201 mit costShareStart #erwartet, Status zeigt dieselbe Einstellung"() {
        given:
        def wg = fixtures.group(startDate: LocalDate.of(2025, 1, 1))
        LOG.info('Szenario: Gruppe {} (Beginn 2025-01-01), Owner {}, keine Einladung; heute {}; Body {} {}', wg.group.id,
                wg.owner.id, testClock.today, modus, datum)

        when:
        def response = erstellenMit(wg.group.id, wg.owner, [costShareMode: modus, costShareStart: datum])
        def body = json(response)
        def status = json(status(wg.group.id, wg.owner))
        LOG.info('Antwort: {} costShareStart {}; Status costShareStart {}', response.status, body.costShareStart,
                status.costShareStart)

        then:
        response.status == 201
        body.code ==~ CODE_FORMAT
        body.costShareStart == erwartet
        status.code == body.code
        status.costShareStart == erwartet

        where:
        modus         | datum        || erwartet
        'JOIN_DATE'   | null         || null
        'GROUP_START' | null         || '2025-01-01'
        'CUSTOM'      | '2025-01-01' || '2025-01-01'
        'CUSTOM'      | '2025-03-10' || '2025-03-10'
        'CUSTOM'      | '2025-06-15' || '2025-06-15'
    }

    def "Legacy-POST ohne Body bei aktivem rückwirkenden Code: 200, Code und costShareStart unverändert"() {
        given:
        def wg = fixtures.group(startDate: LocalDate.of(2025, 1, 1))
        def aktiv = json(erstellenMit(wg.group.id, wg.owner, [costShareMode: 'CUSTOM', costShareStart: '2025-03-10']))
        LOG.info('Szenario: Gruppe {} mit aktivem Code ab 2025-03-10; Owner sendet POST ohne Body (alte App)', wg.group.id)

        when:
        def response = erstellen(wg.group.id, wg.owner)
        def body = json(response)
        def offen = offeneEinladungen(wg.group.id)
        LOG.info('Antwort: {} gleicher Code {}, costShareStart {}; offene Einladungen {}', response.status,
                body.code == aktiv.code, body.costShareStart, offen)

        then:
        response.status == 200
        body.code == aktiv.code
        body.costShareStart == '2025-03-10'
        body.expiresAt == aktiv.expiresAt
        offen == 1
    }

    def "Mit Body und gleicher Einstellung (#fall): 200 mit dem aktiven Code"() {
        given:
        def wg = fixtures.group(startDate: LocalDate.of(2025, 1, 1))
        def aktiv = json(erstellenMit(wg.group.id, wg.owner, erster))
        LOG.info('Szenario: Gruppe {} mit aktivem Code {}; erneut {}', wg.group.id, erster, zweiter)

        when:
        def response = erstellenMit(wg.group.id, wg.owner, zweiter)
        def body = json(response)
        LOG.info('Antwort: {} gleicher Code {}, costShareStart {}', response.status, body.code == aktiv.code, body.costShareStart)

        then:
        response.status == 200
        body.code == aktiv.code
        body.costShareStart == aktiv.costShareStart

        where:
        fall                                    | erster                                                     | zweiter
        'beide ab Beitritt'                     | [costShareMode: 'JOIN_DATE']                               | [costShareMode: 'JOIN_DATE', replaceExisting: false]
        'Legacy-Code, Body ab Beitritt'         | null                                                       | [costShareMode: 'JOIN_DATE']
        'Gruppenbeginn gleich individuellem Tag' | [costShareMode: 'GROUP_START']                            | [costShareMode: 'CUSTOM', costShareStart: '2025-01-01']
        'gleiches Datum'                        | [costShareMode: 'CUSTOM', costShareStart: '2025-03-10']   | [costShareMode: 'CUSTOM', costShareStart: '2025-03-10']
    }

    def "Abweichende Einstellung ohne replaceExisting: 409 INVITATION_SETTINGS_CONFLICT mit details.costShareStart #aktivStart, nichts geändert"() {
        given:
        def wg = fixtures.group(startDate: LocalDate.of(2025, 1, 1))
        def aktiv = json(erstellenMit(wg.group.id, wg.owner, erster))
        LOG.info('Szenario: Gruppe {} mit aktivem Code (costShareStart {}); Owner fordert {} an', wg.group.id,
                aktiv.costShareStart, zweiter)

        when:
        def response = send(post('/api/groups/{groupId}/invitation', wg.group.id).header('X-Error-Format', 'json'),
                user: wg.owner, body: zweiter)
        def body = json(response)
        def legacy = erstellenMit(wg.group.id, wg.owner, zweiter)
        def status = json(status(wg.group.id, wg.owner))
        def offen = offeneEinladungen(wg.group.id)
        LOG.info('Antwort: {} {} details {}; ohne Header {} "{}"; Status gleicher Code {}, offene Einladungen {}',
                response.status, body.code, body.details, legacy.status, legacy.contentAsString, status.code == aktiv.code, offen)

        then:
        response.status == 409
        body.code == 'INVITATION_SETTINGS_CONFLICT'
        body.details.containsKey('costShareStart')
        body.details.costShareStart == aktivStart
        legacy.status == 409
        legacy.contentAsString == 'Active invitation has different settings'
        status.code == aktiv.code
        status.costShareStart == aktivStart
        offen == 1
        0 * notificationService._

        where:
        erster                                                   | zweiter                                                   || aktivStart
        [costShareMode: 'JOIN_DATE']                             | [costShareMode: 'CUSTOM', costShareStart: '2025-03-10']  || null
        [costShareMode: 'CUSTOM', costShareStart: '2025-03-10'] | [costShareMode: 'JOIN_DATE']                              || '2025-03-10'
        [costShareMode: 'CUSTOM', costShareStart: '2025-03-10'] | [costShareMode: 'GROUP_START']                            || '2025-03-10'
    }

    def "replaceExisting ersetzt den aktiven Code (#fall): 201 mit neuem Code, alter Code ist für die Vorschau 410"() {
        given:
        def wg = fixtures.group(startDate: LocalDate.of(2025, 1, 1))
        def fremd = fixtures.user()
        def alt = json(erstellenMit(wg.group.id, wg.owner, [costShareMode: 'CUSTOM', costShareStart: '2025-03-10']))
        LOG.info('Szenario: Gruppe {} mit aktivem Code ab 2025-03-10; Owner ersetzt mit {}', wg.group.id, neu)

        when:
        def response = erstellenMit(wg.group.id, wg.owner, neu + [replaceExisting: true])
        def body = json(response)
        flushAndClear() // Beenden per Update-Query, siehe Vorschau-Features
        def alteVorschau = send(post('/api/invitations/preview').header('X-Error-Format', 'json'), user: fremd, body: [code: alt.code])
        def (offen, ersetzt) = einladungenNachStatus(wg.group.id)
        LOG.info('Antwort: {} neuer Code {}, costShareStart {}; Vorschau alter Code {} {}; offen {}, REPLACED {}',
                response.status, body.code != alt.code, body.costShareStart, alteVorschau.status, json(alteVorschau).code, offen, ersetzt)

        then:
        response.status == 201
        body.code ==~ CODE_FORMAT
        body.code != alt.code
        body.costShareStart == erwartet
        alteVorschau.status == 410
        json(alteVorschau).code == 'INVITATION_EXPIRED'
        offen == 1
        ersetzt == 1

        where:
        fall                  | neu                                                      || erwartet
        'andere Einstellung'  | [costShareMode: 'JOIN_DATE']                             || null
        'gleiche Einstellung' | [costShareMode: 'CUSTOM', costShareStart: '2025-03-10'] || '2025-03-10'
    }

    def "replaceExisting ohne aktiven Code erstellt einfach einen neuen: 201"() {
        given:
        def wg = fixtures.group(startDate: LocalDate.of(2025, 1, 1))
        LOG.info('Szenario: Gruppe {} ohne Einladung; Owner sendet replaceExisting', wg.group.id)

        when:
        def response = erstellenMit(wg.group.id, wg.owner, [costShareMode: 'GROUP_START', replaceExisting: true])
        def body = json(response)
        LOG.info('Antwort: {} costShareStart {}', response.status, body.costShareStart)

        then:
        response.status == 201
        body.costShareStart == '2025-01-01'
    }

    def "Abgelaufener Code und Body mit festem Datum: wie bisher ersetzt, 201 mit der neuen Einstellung"() {
        given:
        def wg = fixtures.group(startDate: LocalDate.of(2025, 1, 1))
        def alt = json(erstellen(wg.group.id, wg.owner))
        testClock.advance(Duration.ofDays(7))
        LOG.info('Szenario: Gruppe {} mit abgelaufenem Code; heute {}', wg.group.id, testClock.today)

        when:
        def response = erstellenMit(wg.group.id, wg.owner, [costShareMode: 'CUSTOM', costShareStart: '2025-02-01'])
        def body = json(response)
        LOG.info('Antwort: {} neuer Code {}, costShareStart {}', response.status, body.code != alt.code, body.costShareStart)

        then:
        response.status == 201
        body.code != alt.code
        body.costShareStart == '2025-02-01'
    }

    def "Ungültiger Body (#fall): 400 INVITATION_COST_SHARE_START_INVALID, keine Einladung"() {
        given:
        def wg = fixtures.group(startDate: LocalDate.of(2025, 1, 1))
        LOG.info('Szenario: Gruppe {} (Beginn 2025-01-01), heute {}; Body {}', wg.group.id, testClock.today, requestBody)

        when:
        def response = send(post('/api/groups/{groupId}/invitation', wg.group.id).header('X-Error-Format', 'json'),
                user: wg.owner, body: requestBody)
        def body = json(response)
        def offen = offeneEinladungen(wg.group.id)
        LOG.info('Antwort: {} {}; offene Einladungen {}', response.status, body.code, offen)

        then:
        response.status == 400
        body.code == 'INVITATION_COST_SHARE_START_INVALID'
        offen == 0

        where:
        fall                          | requestBody
        'leerer Body'                 | [:]
        'Datum ohne Modus'            | [costShareStart: '2025-03-10']
        'CUSTOM ohne Datum'           | [costShareMode: 'CUSTOM']
        'CUSTOM vor Gruppenbeginn'    | [costShareMode: 'CUSTOM', costShareStart: '2024-12-31']
        'CUSTOM morgen'               | [costShareMode: 'CUSTOM', costShareStart: '2025-06-16']
        'JOIN_DATE mit Datum'         | [costShareMode: 'JOIN_DATE', costShareStart: '2025-03-10']
        'GROUP_START mit Datum'       | [costShareMode: 'GROUP_START', costShareStart: '2025-01-01']
    }

    def "Ungültiger Body bei aktivem Code: 400 vor der Konfliktprüfung, aktiver Code unverändert; ohne Header der Legacy-Text"() {
        given:
        def wg = fixtures.group(startDate: LocalDate.of(2025, 1, 1))
        def aktiv = json(erstellen(wg.group.id, wg.owner))
        LOG.info('Szenario: Gruppe {} mit aktivem Code ab Beitritt; Owner sendet CUSTOM morgen mit replaceExisting', wg.group.id)

        when:
        def response = erstellenMit(wg.group.id, wg.owner,
                [costShareMode: 'CUSTOM', costShareStart: '2025-06-16', replaceExisting: true])
        def status = json(status(wg.group.id, wg.owner))
        LOG.info('Antwort: {} "{}"; Status gleicher Code {}', response.status, response.contentAsString, status.code == aktiv.code)

        then:
        response.status == 400
        response.contentAsString == 'Invalid invitation cost share start'
        status.code == aktiv.code
    }

    def "Nicht-Owner mit ungültigem Body: 403 NOT_GROUP_OWNER statt 400"() {
        given:
        def ben = fixtures.user()
        def wg = fixtures.group(members: [ben])
        LOG.info('Szenario: Gruppe {}, Mitglied {} sendet einen ungültigen Body', wg.group.id, ben.id)

        when:
        def response = send(post('/api/groups/{groupId}/invitation', wg.group.id).header('X-Error-Format', 'json'),
                user: ben, body: [costShareMode: 'CUSTOM'])
        def code = json(response).code
        LOG.info('Antwort: {} {}', response.status, code)

        then:
        response.status == 403
        code == 'NOT_GROUP_OWNER'
    }

    def "UTC-Tagesgrenze (T35): um #uhrzeit UTC ist #datum #ergebnis"() {
        given:
        def wg = fixtures.group(startDate: LocalDate.of(2025, 1, 1))
        testClock.today = LocalDate.of(2025, 6, 15)
        testClock.advance(Duration.ofSeconds(sekunden))
        LOG.info('Szenario: Gruppe {}, Uhr {}; CUSTOM {}', wg.group.id, testClock.instant(), datum)

        when:
        def response = erstellenMit(wg.group.id, wg.owner, [costShareMode: 'CUSTOM', costShareStart: datum])
        LOG.info('Antwort: {}', response.status)

        then:
        response.status == status

        where:
        uhrzeit    | sekunden | datum        || status | ergebnis
        '23:59:59' | 86399    | '2025-06-15' || 201    | 'zulässig'
        '23:59:59' | 86399    | '2025-06-16' || 400    | 'abgelehnt'
        '00:00:00' | 86400    | '2025-06-16' || 201    | 'zulässig'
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
        body.keySet() == VORSCHAU_FELDER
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

    // ----- Beteiligungsbeginn in Vorschau und Beitritt (DIV-134, Phase 3); Gruppe ab 01.01.2026, heute 07.12.2026 -----

    def "T21 (AK8): Vorschau für #fall: genau die vorgesehenen Felder, Beginn #beginn, Ergebnis #ergebnis"() {
        given:
        def ben = fixtures.user()
        def nutzer = fixtures.user()
        def wg = gruppe2026(members: [ben])
        if (fall == 'Konflikt') {
            fixtures.membership(wg, nutzer, membershipStart: tagDate('01.03.'), membershipEnd: tagDate('15.11.'),
                    createdAt: tagDate('01.03.'))
        }
        def code = json(erstellenMit(wg.group.id, wg.owner, fest == null ? [costShareMode: 'JOIN_DATE']
                : [costShareMode: 'CUSTOM', costShareStart: fest])).code as String
        def leser = fall == 'Mitglied' ? ben : nutzer
        LOG.info('Szenario: Gruppe {} (ab 2026-01-01), Code {}; Vorschau durch {} {}; heute {}', wg.group.id,
                fest ?: 'ab Beitritt', fall, leser.id, testClock.today)

        when:
        def response = vorschau(leser, code)
        def body = json(response)
        LOG.info('Antwort: {} Felder {}; costShareStart {}, startResult {}, Bestätigung {}, angefordert {}, letzter Austritt {}',
                response.status, body.keySet().sort(), body.costShareStart, body.startResult, body.confirmationRequired,
                body.requestedCostShareStart, body.previousMembershipEnd)

        then:
        response.status == 200
        body.keySet() == VORSCHAU_FELDER
        body.alreadyMember == (fall == 'Mitglied')
        body.costShareStart == beginn
        body.startResult == ergebnis
        body.confirmationRequired == bestaetigung
        body.requestedCostShareStart == angefordert
        body.previousMembershipEnd == letzterAustritt

        where:
        fall           | fest         || beginn       | ergebnis                      | bestaetigung | angefordert  | letzterAustritt
        'ab Beitritt'  | null         || '2026-12-07' | 'JOIN_DATE'                   | false        | null         | null
        'festes Datum' | '2026-10-01' || '2026-10-01' | 'FIXED_DATE'                  | true         | null         | null
        'Konflikt'     | '2026-11-01' || '2026-12-07' | 'CONFLICT_EARLIER_MEMBERSHIP' | true         | '2026-11-01' | '2026-11-15'
        'Mitglied'     | '2026-10-01' || null         | null                          | false        | null         | null
    }

    def "T7/T8-API: Erstbeitritt mit #fall: 200, die neue Zeile beginnt #beginnText"() {
        given:
        def cleo = fixtures.user()
        def wg = gruppe2026()
        def code = json(erstellenMit(wg.group.id, wg.owner, codeBody)).code as String
        def jetzt = testClock.instant()
        LOG.info('Szenario: Gruppe {}, Code {}; Cleo {} tritt am {} bei, Bestätigung {}', wg.group.id, codeBody, cleo.id,
                jetzt, bestaetigt)

        when:
        def response = send(post('/api/invitations/accept'), user: cleo, body: [code: code, confirmedCostShareStart: bestaetigt])
        def beginn = jdbcTemplate.queryForObject('''select membership_start from group_membership_history
                where group_id = ? and user_id = ? and membership_end is null''', java.sql.Timestamp, wg.group.id, cleo.id)
        LOG.info('Antwort: {}; neue Zeile beginnt {}', response.status, beginn)

        then:
        response.status == 200
        beginn.toInstant() == (erwartet == null ? jetzt : LocalDate.parse(erwartet).atStartOfDay().toInstant(java.time.ZoneOffset.UTC))
        1 * notificationService.sendGroupMemberAddedNotification(wg.group.id, _)

        where:
        fall                                     | codeBody                                                 | bestaetigt   || erwartet     | beginnText
        'Code ab Beitritt ohne Bestätigung'      | [costShareMode: 'JOIN_DATE']                             | null         || null         | 'mit dem Beitritt'
        'Code ab Beitritt, Bestätigung ignoriert' | [costShareMode: 'JOIN_DATE']                            | '2026-01-01' || null         | 'mit dem Beitritt'
        'festem Datum und passender Bestätigung' | [costShareMode: 'CUSTOM', costShareStart: '2026-10-01'] | '2026-10-01' || '2026-10-01' | 'am 01.10. 00:00 UTC'
        'Gruppenbeginn und passender Bestätigung' | [costShareMode: 'GROUP_START']                          | '2026-01-01' || '2026-01-01' | 'am Gruppenbeginn'
    }

    def "T29/T13-API (AK5): Beitritt bei festem Datum #fall: 409 INVITATION_START_CONFIRMATION_REQUIRED mit Details, ohne Header der Legacy-Text, nichts geändert"() {
        given:
        def cleo = fixtures.user()
        def wg = gruppe2026()
        def code = json(erstellenMit(wg.group.id, wg.owner, [costShareMode: 'CUSTOM', costShareStart: '2026-10-01'])).code as String
        LOG.info('Szenario: Gruppe {}, Code ab 2026-10-01; Cleo {} tritt bei mit Bestätigung {}', wg.group.id, cleo.id, bestaetigt)

        when:
        def response = send(post('/api/invitations/accept').header('X-Error-Format', 'json'), user: cleo,
                body: [code: code, confirmedCostShareStart: bestaetigt])
        def body = json(response)
        def legacy = send(post('/api/invitations/accept'), user: cleo, body: [code: code, confirmedCostShareStart: bestaetigt])
        def zeilen = jdbcTemplate.queryForObject('select count(*) from group_membership_history where group_id = ? and user_id = ?',
                Integer, wg.group.id, cleo.id)
        LOG.info('Antwort: {} {} details {}; ohne Header {} "{}"; Historienzeilen Cleo {}', response.status, body.code,
                body.details, legacy.status, legacy.contentAsString, zeilen)

        then:
        response.status == 409
        body.code == 'INVITATION_START_CONFIRMATION_REQUIRED'
        body.details == [costShareStart: '2026-10-01', startResult: 'FIXED_DATE']
        legacy.status == 409
        legacy.contentAsString == 'Invitation start confirmation required'
        zeilen == 0
        0 * notificationService.sendGroupMemberAddedNotification(*_)

        where:
        fall                      | bestaetigt
        'ohne Bestätigung (T29)'  | null
        'mit anderer Bestätigung' | '2026-10-02'
    }

    def "T22 (AK6): Beginn nicht ermittelbar: #endpunkt 409 INVITATION_START_INVALID, ohne Header 'Invitation cannot be used'"() {
        given:
        def cleo = fixtures.user()
        def wg = gruppe2026()
        def code = json(erstellenMit(wg.group.id, wg.owner, [costShareMode: 'CUSTOM', costShareStart: '2026-10-01'])).code as String
        fixtures.membership(wg, cleo, membershipStart: tagDate('01.03.'), membershipEnd: tagDate('20.12.'),
                createdAt: tagDate('01.03.'))
        LOG.info('Szenario: Gruppe {}, Code ab 2026-10-01; Cleo {} hat eine Zeile bis 2026-12-20 (nach heute {})', wg.group.id,
                cleo.id, testClock.today)

        when:
        def response = send(post("/api/invitations/$endpunkt").header('X-Error-Format', 'json'), user: cleo,
                body: [code: code, confirmedCostShareStart: '2026-10-01'])
        def body = json(response)
        def legacy = send(post("/api/invitations/$endpunkt"), user: cleo, body: [code: code, confirmedCostShareStart: '2026-10-01'])
        LOG.info('Antwort: {} {} details {}; ohne Header {} "{}"', response.status, body.code, body.details, legacy.status,
                legacy.contentAsString)

        then:
        response.status == 409
        body.code == 'INVITATION_START_INVALID'
        body.details == null
        legacy.status == 409
        legacy.contentAsString == 'Invitation cannot be used'
        0 * notificationService.sendGroupMemberAddedNotification(*_)

        where:
        endpunkt << ['preview', 'accept']
    }

    /** Gruppe mit Owner ab 2026-01-01 (= Gruppenbeginn); Uhr auf 2026-12-07 10:00 UTC. */
    private def gruppe2026(Map args = [:]) {
        def wg = fixtures.group([memberSince: LocalDate.of(2026, 1, 1)] + args)
        testClock.today = LocalDate.of(2026, 12, 7)
        testClock.advance(Duration.ofHours(10))
        wg
    }

    /** Tag 'dd.MM.' im Jahr 2026, 14:00 UTC (Tage zählen, nicht Uhrzeiten). */
    private static Date tagDate(String tagMonat) {
        def (t, m) = tagMonat.tokenize('.')*.toInteger()
        Date.from(LocalDate.of(2026, m, t).atTime(14, 0).toInstant(java.time.ZoneOffset.UTC))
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

    /** Erstellen mit Body (DIV-134); {@code null} = ohne Body wie eine alte App. */
    private MockHttpServletResponse erstellenMit(Long groupId, User user, Map body) {
        body == null ? erstellen(groupId, user) : send(post('/api/groups/{groupId}/invitation', groupId), user: user, body: body)
    }

    private int offeneEinladungen(Long groupId) {
        jdbcTemplate.queryForObject('select count(*) from group_invitation where group_id = ? and revoked_at is null',
                Integer, groupId)
    }

    /** Anzahl offener und mit REPLACED beendeter Einladungen der Gruppe. */
    private List einladungenNachStatus(Long groupId) {
        jdbcTemplate.queryForMap('''
                select count(*) filter (where revoked_at is null) as offen,
                       count(*) filter (where revoke_reason = 'REPLACED') as ersetzt
                from group_invitation where group_id = ?''', groupId)
                .with { [it.offen as int, it.ersetzt as int] }
    }

    private MockHttpServletResponse status(Long groupId, User user) {
        send(get('/api/groups/{groupId}/invitation', groupId), user: user)
    }

    private MockHttpServletResponse widerrufen(Long groupId, User user) {
        send(delete('/api/groups/{groupId}/invitation', groupId), user: user)
    }
}
