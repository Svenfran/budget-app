package com.github.svenfran.budgetapp.budgetappbackend.controller

import com.fasterxml.jackson.databind.ObjectMapper
import com.github.svenfran.budgetapp.budgetappbackend.constants.SupportedCurrency
import com.github.svenfran.budgetapp.budgetappbackend.repository.CategoryRepository
import com.github.svenfran.budgetapp.budgetappbackend.repository.GroupMembershipHistoryRepository
import com.github.svenfran.budgetapp.budgetappbackend.repository.GroupRepository
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.ApiRequests
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.IntegrationSpec
import org.slf4j.Logger
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.http.MediaType

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put

/**
 * Stillgelegter Pfad add-new-member (DIV-129): antwortet für jede Rolle und jeden Body 410 ohne Body und ohne Wirkung,
 * ohne Anmeldung 401. Rechte-Mapping (NotOwnerOfGroupException -> 403) für remove/change-owner/delete und JSON-Felder
 * der Übersicht, die das Frontend liest (ownerId, DIV-80).
 * Gruppenwährung (DIV-77): currencyCode in allen Gruppen-Antworten, hasBookings in der Übersicht, 400 bei unbekanntem
 * Code, 409 mit Code CURRENCY_CHANGE_CONFIRMATION_REQUIRED bei unbestätigtem Wechsel (Liste in
 * {@link CartControllerApiSpec}, Eintrag S1). Legacy-Content-Type der Text-Fehlerantwort (DIV-108).
 */
class GroupControllerApiSpec extends IntegrationSpec implements ApiRequests {

    private static final Logger LOG = LoggerFactory.getLogger(GroupControllerApiSpec)

    /** Accept-Header, den der Angular-HttpClient der App standardmäßig sendet. */
    private static final String ANGULAR_ACCEPT = 'application/json, text/plain, */*'
    /**
     * Content-Type der Text-Fehlerantwort, wie ihn ältere App-Versionen bekommen (vor DIV-108 ermittelt): Spring wählt
     * bei diesem Accept application/json, der Body ist aber reiner Text. Angular scheitert am JSON-Parsen und liefert
     * den Text als String in err.error – genau darauf beruhen die Text-Auswertungen alter Apps.
     */
    private static final String LEGACY_CONTENT_TYPE = 'application/json'

    @Autowired ObjectMapper objectMapper
    @Autowired GroupRepository groupRepository
    @Autowired GroupMembershipHistoryRepository membershipRepository
    @Autowired CategoryRepository categoryRepository

    // ----- Stillgelegter Pfad add-new-member (DIV-129) -----

    def "Alter Pfad add-new-member (#fall, #format) antwortet 410 ohne Body und ändert nichts (DIV-129, Regression)"() {
        given: "Ben ist Mitglied, Cleo registriert, aber nicht in der Gruppe"
        def ben = fixtures.user()
        def cleo = fixtures.user()
        def fremd = fixtures.user()
        def wg = fixtures.group(members: [ben])
        def (groupId, benId, cleoId) = [wg.group.id, ben.id, cleo.id]
        def angemeldet = fall.startsWith('Owner') ? wg.owner : fall == 'Mitglied statt Owner' ? ben : fremd
        def email = fall == 'Owner mit unbekannter E-Mail' ? 'niemand@divvy.test' : cleo.email
        def request = format == 'json' ? post('/api/groups/add-new-member').header('X-Error-Format', 'json')
                : post('/api/groups/add-new-member').header('Accept', ANGULAR_ACCEPT)
        flushAndClear()
        LOG.info('Szenario: Gruppe {}, Owner {}, Mitglied Ben {}, Cleo {} (kein Mitglied), Außenstehender {}; angemeldet {} ({}), E-Mail {}',
                groupId, wg.owner.id, benId, cleoId, fremd.id, angemeldet.id, fall, email)

        when:
        def response = send(request, user: angemeldet, body: [id: groupId, newMemberEmail: email])
        flushAndClear()
        def mitglieder = memberIds(groupId)
        def cleoHistorie = membershipRepository.findByGroupIdAndUserId(groupId, cleoId)*.id
        LOG.info('Antwort: {} "{}"; Mitglieder {}, Cleos Historie {}', response.status, response.contentAsString,
                mitglieder, cleoHistorie)

        then:
        response.status == 410
        response.contentAsString == ''
        mitglieder == [benId]
        cleoHistorie.isEmpty()
        0 * notificationService._

        where:
        [fall, format] << [['Owner fügt registrierten Nutzer hinzu', 'Owner mit unbekannter E-Mail',
                            'Mitglied statt Owner', 'Außenstehender'],
                           ['json', 'ohne X-Error-Format']].combinations()
    }

    def "Alter Pfad add-new-member antwortet auch #fall mit 410 (DIV-129)"() {
        given:
        def ben = fixtures.user()
        def wg = fixtures.group(members: [ben])
        def (groupId, benId) = [wg.group.id, ben.id]
        def request = post('/api/groups/add-new-member').header('X-Error-Format', 'json')
        // ApiRequests.send serialisiert nur body:-Maps; ungültiges JSON daher direkt am Builder
        if (fall == 'mit ungültigem JSON') request.contentType(MediaType.APPLICATION_JSON).content('{"id": ')
        flushAndClear()
        LOG.info('Szenario: Gruppe {}, Owner {} (angemeldet), Mitglied Ben {}; Request {}', groupId, wg.owner.id, benId, fall)

        when:
        def response = send(request, user: wg.owner)
        flushAndClear()
        def mitglieder = memberIds(groupId)
        LOG.info('Antwort: {} "{}"; Mitglieder {}', response.status, response.contentAsString, mitglieder)

        then:
        response.status == 410
        response.contentAsString == ''
        mitglieder == [benId]
        0 * notificationService._

        where:
        fall << ['ohne Body', 'mit ungültigem JSON']
    }

    def "Alter Pfad add-new-member ohne Anmeldung: 401 (DIV-129)"() {
        given:
        def wg = fixtures.group()
        LOG.info('Szenario: Gruppe {}, Owner {}; Request ohne Anmeldung', wg.group.id, wg.owner.id)

        expect:
        send(post('/api/groups/add-new-member'), body: [id: wg.group.id, newMemberEmail: 'niemand@divvy.test']).status == 401
    }

    def "Mit X-Error-Format json: Währungswechsel ohne Bestätigung (S1) -> 409 mit Code und bisherigem Text"() {
        given:
        def wg = fixtures.group()
        fixtures.cart(wg)
        flushAndClear()
        LOG.info('Szenario: Gruppe {} mit Einkauf, Owner {} (angemeldet) wechselt ohne Bestätigung auf USD', wg.group.id,
                wg.owner.id)

        when:
        def response = send(put('/api/groups/update').header('X-Error-Format', 'json'), user: wg.owner,
                body: [id: wg.group.id, name: 'WG', currencyCode: 'USD'])
        def antwort = json(response)
        LOG.info('Antwort: {} {} ({})', response.status, antwort, response.contentType)

        then:
        response.status == 409
        response.contentType == 'application/json'
        antwort.code == 'CURRENCY_CHANGE_CONFIRMATION_REQUIRED'
        antwort.message == 'Changing the currency of a group with bookings requires confirmation'
        !antwort.containsKey('details')
        0 * notificationService._
    }

    def "Ohne X-Error-Format bleibt die Fehlerantwort Text wie für ältere App-Versionen (#status)"() {
        given: 'Accept wie der Angular-HttpClient der App'
        def wg = fixtures.group()
        if (status == 409) fixtures.cart(wg)
        def body = [id: wg.group.id, name: 'WG', currencyCode: status == 409 ? 'USD' : 'XXX']
        flushAndClear()
        LOG.info('Szenario: Gruppe {}, Owner {}; erwartet {} ohne X-Error-Format', wg.group.id, wg.owner.id, status)

        when:
        def response = send(put('/api/groups/update').header('Accept', ANGULAR_ACCEPT), user: wg.owner, body: body)
        LOG.info('Antwort: {} {} ({})', response.status, response.contentAsString, response.contentType)

        then:
        response.status == status
        response.contentAsString == text
        response.contentType == LEGACY_CONTENT_TYPE

        where:
        status || text
        400    || 'Currency XXX is not supported'
        409    || 'Changing the currency of a group with bookings requires confirmation'
    }

    def "Mitglied ohne Owner-Rechte bei #aktion: 403"() {
        given: "Ben und Cleo sind Mitglieder; Ben versucht eine Owner-Aktion"
        def ben = fixtures.user()
        def cleo = fixtures.user()
        def wg = fixtures.group(members: [ben, cleo])
        def groupId = wg.group.id
        def request = aktion == 'Cleo entfernen' ? post('/api/groups/remove-member-from-group')
                : aktion == 'Owner an Cleo übergeben' ? post('/api/groups/change-groupowner')
                : delete('/api/groups/delete/{id}', groupId)
        // Map-Literale nach '?' in Klammern: sonst liest der Parser '? [' als Safe-Index-Operator '?['
        def body = aktion == 'Cleo entfernen' ? ([id: groupId, member: [id: cleo.id]])
                : aktion == 'Owner an Cleo übergeben' ? ([groupId: groupId, newOwner: [id: cleo.id]])
                : null
        def options = [user: ben] + (body != null ? ([body: body]) : [:])
        LOG.info('Szenario: Gruppe {}, Owner {}, Mitglied Ben {} (angemeldet), Mitglied Cleo {}; Aktion: {}', groupId,
                wg.owner.id, ben.id, cleo.id, aktion)

        when:
        def response = send(options, request)
        LOG.info('Antwort: {}', response.contentAsString)

        then:
        response.status == 403
        0 * notificationService._

        where:
        aktion << ['Cleo entfernen', 'Owner an Cleo übergeben', 'Gruppe löschen']
    }

    def "Übergabe an einen Nicht-Mitglied-Nutzer: 403 NOT_GROUP_MEMBER statt 500 (DIV-52), ohne Header Text"() {
        given:
        def fremd = fixtures.user()
        def wg = fixtures.group()
        def body = [groupId: wg.group.id, newOwner: [id: fremd.id]]
        LOG.info('Szenario: Gruppe {}, Owner {} übergibt an Fremden {}', wg.group.id, wg.owner.id, fremd.id)

        when:
        def mitCode = send(post('/api/groups/change-groupowner').header('X-Error-Format', 'json'), user: wg.owner, body: body)
        def code = json(mitCode).code
        def legacy = send(post('/api/groups/change-groupowner'), user: wg.owner, body: body)
        LOG.info('Antwort: {} {}; ohne Header {} "{}"', mitCode.status, code, legacy.status, legacy.contentAsString)

        then:
        mitCode.status == 403
        code == 'NOT_GROUP_MEMBER'
        legacy.status == 403
        legacy.contentAsString == "User with Id ${fremd.id} is not a member of the Group".toString()
        0 * notificationService._
    }

    def "Übersicht liefert dem Mitglied ownerId und ownerName des Owners (Admin-Erkennung im Frontend, DIV-80)"() {
        given: "Anna ist Owner, Ben Mitglied und angemeldet"
        def ben = fixtures.user()
        def wg = fixtures.group(members: [ben])
        def groupId = wg.group.id
        def annaId = wg.owner.id
        def annaName = wg.owner.name
        def benId = ben.id
        LOG.info('Szenario: Gruppe {}, Owner {} ({}), Mitglied Ben {} (angemeldet)', groupId, annaId, annaName, benId)

        when:
        def response = send(get('/api/groups/overview'), user: ben)
        def eintrag = json(response).find { it.id == groupId }
        LOG.info('Antwort: Gruppe {} -> ownerId {}, ownerName {}, memberCount {}', eintrag?.id, eintrag?.ownerId,
                eintrag?.ownerName, eintrag?.memberCount)

        then:
        response.status == 200
        eintrag.ownerId == annaId
        eintrag.ownerId != benId
        eintrag.ownerName == annaName
        eintrag.memberCount == 1
    }

    // ----- Gruppenwährung (DIV-77) -----

    def "Sidenav, Übersicht und Mitgliederliste liefern currencyCode, die Übersicht hasBookings"() {
        given:
        def ben = fixtures.user()
        def wg = fixtures.group(members: [ben])
        def leer = fixtures.group(owner: wg.owner)
        def (groupId, leerId) = [wg.group.id, leer.group.id]
        fixtures.cart(wg)
        flushAndClear()
        entityManager.createQuery('update Group g set g.currencyCode = :c where g.id = :id')
                .setParameter('c', SupportedCurrency.USD)
                .setParameter('id', groupId).executeUpdate()
        LOG.info('Szenario: Gruppe {} (USD, ein Einkauf) und Gruppe {} (EUR, leer), Owner {} (angemeldet), Mitglied {}',
                groupId, leerId, wg.owner.id, ben.id)

        when:
        def sidenav = json(send(get('/api/groups/sidenav'), user: wg.owner))
        def overview = json(send(get('/api/groups/overview'), user: wg.owner))
        def members = json(send(get('/api/groups/members/{id}', groupId), user: wg.owner))
        def sidenavCodes = [groupId, leerId].collect { id -> sidenav.find { it.id == id }?.currencyCode }
        def overviewWerte = [groupId, leerId].collect { id -> overview.find { it.id == id }?.with { [it.currencyCode, it.hasBookings] } }
        LOG.info('Antwort: sidenav {}, overview {}, members {}', sidenavCodes, overviewWerte, members.currencyCode)

        then:
        sidenavCodes == ['USD', 'EUR']
        overviewWerte == [['USD', true], ['EUR', false]]
        members.currencyCode == 'USD'
    }

    def "Gruppe anlegen mit #gesendet: #status, currencyCode #erwartet"() {
        given:
        def anna = fixtures.user()
        LOG.info('Szenario: Nutzer {} (angemeldet) legt eine Gruppe an, currencyCode {}', anna.id, gesendet)

        when:
        def response = send(post('/api/groups/add'), user: anna, body: [name: 'Reise'] + (gesendet == 'ohne Code' ? [:] : [currencyCode: gesendet]))
        def antwort = response.status == 201 ? json(response).currencyCode : response.contentAsString
        LOG.info('Antwort: {}', antwort)

        then:
        response.status == status
        antwort == erwartet

        where:
        gesendet    || status | erwartet
        'USD'       || 201    | 'USD'
        'ohne Code' || 201    | 'EUR'
        'JPY'       || 400    | 'Currency JPY is not supported'
    }

    def "Gruppe anlegen mit der Id einer fremden Gruppe legt eine neue Gruppe an, die fremde bleibt unverändert (DIV-132, Regression)"() {
        given: 'Annas Gruppe, Ben gehört nicht dazu'
        def anna = fixtures.user(name: 'Anna')
        def ben = fixtures.user(name: 'Ben')
        def fremd = fixtures.group(owner: anna)
        def (fremdId, annaId, benId) = [fremd.group.id, anna.id, ben.id]
        def kategorienVorher = categoryRepository.findAllByGroup_IdOrderByName(fremdId).size()
        flushAndClear()
        LOG.info('Szenario: fremde Gruppe {} (Owner Anna {}, {} Kategorien); Ben {} (angemeldet) sendet deren Id beim Anlegen',
                fremdId, annaId, kategorienVorher, benId)

        when:
        def response = send(post('/api/groups/add'), user: ben, body: [id: fremdId, name: 'Übernahme'])
        def neueId = response.status == 201 ? json(response).id as Long : null
        flushAndClear()
        def gespeichert = groupRepository.findById(fremdId).get()
        def (fremdName, fremdOwnerId) = [gespeichert.name, gespeichert.owner.id]
        def bensZeilenInFremd = membershipRepository.findByGroupIdAndUserId(fremdId, benId).size()
        def kategorienNachher = categoryRepository.findAllByGroup_IdOrderByName(fremdId).size()
        LOG.info('Antwort: {}, neue Id {}; fremde Gruppe {} -> Name {}, Owner {}, Bens Historienzeilen {}, Kategorien {}',
                response.status, neueId, fremdId, fremdName, fremdOwnerId, bensZeilenInFremd, kategorienNachher)

        then:
        response.status == 201
        neueId != fremdId
        fremdName == fremd.group.name
        fremdOwnerId == annaId
        bensZeilenInFremd == 0
        kategorienNachher == kategorienVorher
    }

    def "Währung ändern: #fall -> #status"() {
        given:
        def ben = fixtures.user()
        def wg = fixtures.group(members: [ben])
        def groupId = wg.group.id
        if (mitEinkauf) fixtures.cart(wg)
        def angemeldet = als == 'Owner' ? wg.owner : ben
        flushAndClear()
        LOG.info('Szenario: Gruppe {} (EUR, Einkauf {}), Owner {}, Mitglied {}; angemeldet {} ({}), Body {}', groupId,
                mitEinkauf, wg.owner.id, ben.id, angemeldet.id, als, body)

        when:
        def response = send(put('/api/groups/update'), user: angemeldet, body: [id: groupId, name: 'WG'] + body)
        def antwort = response.status == 200 ? json(response).currencyCode : response.contentAsString
        LOG.info('Antwort: {}', antwort)

        then:
        response.status == status
        antwort.contains(erwartet)

        where:
        fall                                | als        | mitEinkauf | body                                               || status | erwartet
        'leere Gruppe ohne Bestätigung'     | 'Owner'    | false      | [currencyCode: 'USD']                              || 200    | 'USD'
        'mit Einkauf ohne Bestätigung (S1)' | 'Owner'    | true       | [currencyCode: 'USD']                              || 409    | 'requires confirmation'
        'mit Einkauf und Bestätigung'       | 'Owner'    | true       | [currencyCode: 'USD', confirmCurrencyChange: true] || 200    | 'USD'
        'unbekannter Code'                  | 'Owner'    | false      | [currencyCode: 'XXX']                              || 400    | 'Currency XXX is not supported'
        'Mitglied statt Owner'              | 'Mitglied' | false      | [currencyCode: 'USD']                              || 403    | 'is not the owner of the Group'
    }

    private List<Long> memberIds(Long groupId) {
        groupRepository.findById(groupId).get().members*.id.sort()
    }
}
