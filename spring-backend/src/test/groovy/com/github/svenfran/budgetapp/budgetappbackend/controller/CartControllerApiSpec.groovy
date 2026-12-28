package com.github.svenfran.budgetapp.budgetappbackend.controller

import com.fasterxml.jackson.databind.ObjectMapper
import com.github.svenfran.budgetapp.budgetappbackend.entity.Cart
import com.github.svenfran.budgetapp.budgetappbackend.entity.Settlement
import com.github.svenfran.budgetapp.budgetappbackend.entity.User
import com.github.svenfran.budgetapp.budgetappbackend.helper.DateUtils
import com.github.svenfran.budgetapp.budgetappbackend.repository.CartTemplateRepository
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.ApiRequests
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.IntegrationSpec
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.TestData
import org.slf4j.Logger
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.mock.web.MockHttpServletResponse

import java.time.Duration
import java.time.LocalDate

import static com.github.svenfran.budgetapp.budgetappbackend.constants.RecurrenceType.MONTHLY

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put

/**
 * Referenz-API-Spec (MockMvc): HTTP-Status, Exception-Mapping von {@link RestResponseEntityExceptionHandler},
 * JSON-Form der DTOs, Security-Regeln und Fehlercode-Vertrag zum Frontend (mit Legacy-Text-Pins).
 *
 * - Requests über ApiRequests.send (Anmeldung per user: → .with(user(entity))); ohne Anmeldung antwortet das Backend
 *   seit DIV-65 mit 401 UNAUTHENTICATED (vorher 403).
 * - JSON über den Jackson-ObjectMapper und Groovy-Vergleiche statt jsonPath.
 *
 * Fehlercode-Vertrag (DIV-108): Mit dem Request-Header X-Error-Format: json (sendet die App seit DIV-108) ist der
 * Fehlerbody {code, message, details?}; das Frontend wertet nur code (und details) aus (service/api-error.ts).
 * Ohne den Header bleibt der Body der bisherige Text mit unverändertem Content-Type – ältere App-Versionen werten
 * diesen Text aus (Legacy-Text-Pins, bis eine Mindest-App-Version durchgesetzt ist). Jeder Fall hat einen API-Test
 * mit Header (Code) und einen ohne Header (exakter Legacy-Text); Codes und Texte nur gemeinsam mit dem Frontend ändern.
 * <pre>
 * #   Frontend-Stelle                                Status Code                                  Legacy-Text (ohne Header)                  Test
 * M1  cart.service.ts (add/update/settlement add+update) 400 DATE_NOT_WITHIN_MEMBERSHIP (+userId)  'Date purchased is not within membership period'  CartControllerApiSpec
 * M5  auth-error-message.ts (nur Registrierung)     400  EMAIL_ALREADY_EXISTS                  'User with email <E-Mail> already exists'  AuthenticationControllerApiSpec
 * M8  userprofile.service.ts changeUserName         400  USER_NAME_NOT_ALLOWED                 'User name is not allowed'                 UserProfileControllerApiSpec
 * M9  userprofile.service.ts changeUserEmail        400  EMAIL_ALREADY_EXISTS                  'User with email <E-Mail> already exists'  UserProfileControllerApiSpec
 * M11 auth-error-message.ts (nur Registrierung)     400  USER_NAME_NOT_ALLOWED                 'User name is not allowed'                 AuthenticationControllerApiSpec
 * M12 cart.service.ts (add/update/settlement add+update, DIV-136)
 *                                                   400  DATE_PURCHASED_IN_FUTURE              'Date purchased must not be in the future'  CartControllerApiSpec
 * X1  userprofile.service.ts changeUserEmail, requestPasswordReset/confirmPasswordReset (DIV-121)
 *                                                   400  INVALID_EMAIL                         'Invalid Email'                            UserProfile-/Authentication-/PasswordResetControllerApiSpec
 * X2  userprofile.service.ts changePassword         400  INCORRECT_PASSWORD                    'Incorrect password'                       UserProfileControllerApiSpec
 * X3  auth-error-message.ts Login/Registrierung     400  DEVICE_ID_REQUIRED                    'DeviceId is required'                     AuthenticationControllerApiSpec
 * S1  group.service.ts updateGroup (DIV-77)         409  CURRENCY_CHANGE_CONFIRMATION_REQUIRED 'Changing the currency of a group with bookings requires confirmation'  GroupControllerApiSpec
 * G1  group.service.ts addGroup (DIV-133)          400  GROUP_START_DATE_INVALID              'Group start date must not be in the future'  GroupControllerApiSpec
 * G2  group.service.ts removeMemberFromGroup, anderes Mitglied (DIV-162)
 *                                                   403  NOT_GROUP_MEMBER                      'User with Id <id> is not a member of the Group'  GroupControllerApiSpec
 * G3  group.service.ts removeMemberFromGroup, eigener Austritt (DIV-162)
 *                                                   403  NOT_GROUP_OWNER_OR_MEMBER             'User with ID <id> is either a member nor the owner of the group'  GroupControllerApiSpec
 * R1  auth-error-message.ts Login (DIV-64)         429  TOO_MANY_LOGIN_ATTEMPTS               'Too many login attempts'                  AuthenticationControllerApiSpec
 * P1  userprofile.service.ts confirmPasswordReset   400  PASSWORD_RESET_CODE_INVALID           'Invalid or expired password reset code'   PasswordResetControllerApiSpec
 * P2  userprofile.service.ts request/confirmPasswordReset (DIV-121)
 *                                                   429  TOO_MANY_PASSWORD_RESET_ATTEMPTS      'Too many password reset attempts'         PasswordResetControllerApiSpec
 * U1  Interceptor (DIV-65, Frontend ab Phase 5)     401  UNAUTHENTICATED                       'Unauthenticated'                          AuthenticationControllerApiSpec
 * U2  AuthService.refresh (DIV-65, ab Phase 5)      401  REFRESH_TOKEN_INVALID                 'Invalid refresh token'                    AuthenticationControllerApiSpec
 * I1  join-error.ts Vorschau/Beitritt (DIV-127)     404  INVITATION_INVALID                    'Invalid invitation code'                  GroupInvitationControllerApiSpec
 * I2  join-error.ts Vorschau/Beitritt (DIV-127)     410  INVITATION_EXPIRED                    'Invitation expired or revoked'            GroupInvitationControllerApiSpec
 * I3  join-error.ts nur Beitritt (DIV-127)          403  MEMBER_ALREADY_EXISTS                 'Member already exists'                    GroupInvitationControllerApiSpec
 * I4  join-error.ts Vorschau/Beitritt (DIV-127)     429  TOO_MANY_INVITATION_ATTEMPTS          'Too many invitation attempts'             GroupInvitationControllerApiSpec
 * I5  S4 (DIV-135) Code erstellen                   400  INVITATION_COST_SHARE_START_INVALID   'Invalid invitation cost share start'      GroupInvitationControllerApiSpec
 * I6  S4 (DIV-135) Code erstellen                   409  INVITATION_SETTINGS_CONFLICT          'Active invitation has different settings' GroupInvitationControllerApiSpec
 * I7  S4 (DIV-135) Vorschau/Beitritt                409  INVITATION_START_INVALID              'Invitation cannot be used'                GroupInvitationControllerApiSpec
 * I8  S4 (DIV-135) nur Beitritt                     409  INVITATION_START_CONFIRMATION_REQUIRED 'Invitation start confirmation required'  GroupInvitationControllerApiSpec
 * </pre>
 * M1 details.userId: die Partei, deren Mitgliedschaft das Datum nicht abdeckt (bei Ausgleichszahlungen Zahler vor
 * Empfänger). Seit DIV-109 kann das auch eine ehemalige Gegenpartei sein (Datum vor dem Beginn ihrer ersten
 * Mitgliedschaft). Fehlendes Datum: DATE_PURCHASED_REQUIRED (kein Mitgliedschaftshinweis).
 * M12 (DIV-136): Kaufdatum nach dem heutigen UTC-Tag des Clocks, ohne details. Geprüft nach Berechtigung und
 * Mitgliedschaft, vor jedem Write; auch ein unverändertes Zukunftsdatum aus Bestandsdaten wird beim Bearbeiten abgelehnt.
 * Ältere App-Versionen senden den lokalen Tag: östlich von UTC kurz nach Mitternacht erhalten sie M12 (bekannt).
 * I1–I4 (DIV-127): Beitritt per Einladungscode; ältere App-Versionen kennen ihn nicht, die Legacy-Texte sind trotzdem
 * gepinnt (Vorschau und Beitritt). I2 gilt für abgelaufene und widerrufene Einladungen; I4 wie R1/P2 am Status erkannt.
 * I5–I8 (DIV-134): Beteiligungsbeginn per Code; ausgewertet erst ab S4 (DIV-135), ältere App-Versionen senden weder
 * Body noch Bestätigung (I5/I6 treten für sie nicht auf; bei Codes mit festem Datum erhalten sie I7/I8 mit Legacy-Text).
 * Details: I6 details.costShareStart (auch null), I8 details.costShareStart und details.startResult.
 * G2/G3 (DIV-162): veralteter Client-Stand beim Entfernen bzw. Austreten. Das Frontend wertet beide nur bei Status 403
 * aus: G2 nur beim Entfernen eines anderen Mitglieds (lädt die Mitglieder still nach, Hinweis nur bei bestätigter
 * Entfernung), G3 nur beim eigenen Austritt (entfernt die Gruppe lokal). G2 beim eigenen Austritt (inzwischen Owner) und
 * ältere App-Versionen: allgemeine Fehlermeldung. G2 deckt „Owner entfernt #kandidat“, G3 „Ehemaliges Mitglied tritt
 * erneut aus“ und „Außenstehender entfernt sich selbst“ (DIV-54).
 * R1/P2: Das Frontend erkennt 429 am Status (alle App-Versionen), nicht am Code; die Restzeit steht im Header
 * Retry-After (per CORS freigegeben). Code und Text sind trotzdem gepinnt. P2 gilt für das Stundenlimit und für einen
 * Reset-Code, der nach 5 Fehlversuchen gesperrt ist (Retry-After = Restlaufzeit des Codes).
 * DIV-124: Anzeigenamen sind nicht mehr eindeutig. M6/M7 (USER_NAME_ALREADY_EXISTS, 'User with name <Name> already
 * exists' bei Registrierung bzw. Namensänderung) sind entfallen; der Code existiert nicht mehr, ältere App-Versionen
 * erhalten den Fall nie. Neu ist M11: die Registrierung prüft reservierte („DELETED“/„REMOVED“) und leere Namen wie
 * die Namensänderung (M8).
 * DIV-121: Der alte Reset (PUT /api/userprofile/password-reset, ehemals M10) ist stillgelegt und antwortet 410 ohne
 * Body; ältere App-Versionen können keinen Reset mehr auslösen. INVALID_PASSWORD (neues Passwort verletzt die
 * Passwortregel) wertet das Frontend nicht aus.
 * DIV-129: Das direkte Hinzufügen per E-Mail ist stillgelegt (POST /api/groups/add-new-member antwortet 410 ohne Body,
 * GroupControllerApiSpec). M2–M4 sind entfallen; ältere App-Versionen zeigen dort die allgemeine Fehlermeldung.
 * MEMBER_EQUALS_OWNER existiert nicht mehr; MEMBER_ALREADY_EXISTS bleibt über I3.
 * U1/U2: Das Frontend wertet den Status 401 aus (geschützter Request → Refresh + Retry; Refresh → Session beenden),
 * nicht Code oder Text; fachliche 403 lösen keinen Refresh aus. Login-Fehler bleiben 403 mit leerem Body (DIV-64).
 * Alle übrigen gemappten Exceptions haben ebenfalls einen Code (ApiErrorCode, RestResponseEntityExceptionHandlerSpec),
 * das Frontend wertet sie aber nicht aus. Der Unique-Constraint-Handler (parallele Registrierungen/E-Mail-Änderungen)
 * liefert EMAIL_ALREADY_EXISTS mit dem Text 'User with email already exists' ohne Adresse – über den Code erkennt das
 * Frontend jetzt auch diesen Fall; ältere App-Versionen weiterhin nicht (bekannt seit DIV-22).
 * Content-Type der Legacy-Antwort: GroupControllerApiSpec (application/json mit reinem Text, Angular liefert ihn als String).
 */
class CartControllerApiSpec extends IntegrationSpec implements ApiRequests {

    private static final Logger LOG = LoggerFactory.getLogger(CartControllerApiSpec)

    private static final String XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    private static final String ZIP_TYPE = 'application/zip'

    @Autowired ObjectMapper objectMapper
    @Autowired CartTemplateRepository templateRepository

    def "Mitglied erhält die Einkäufe der Gruppe als JSON"() {
        given:
        def wg = fixtures.group()
        fixtures.cart(wg, title: 'Pizza', amount: 25d)
        LOG.info('Szenario: Gruppe {}, Owner {}, Einkauf Pizza 25.00 vom Owner', wg.group.id, wg.owner.id)

        when:
        def response = send(get('/api/carts/carts-by-groupid/{id}', wg.group.id), user: wg.owner)
        def body = json(response)
        LOG.info('Antwort: {} Einkäufe, Titel {}, Beträge {}', body.size(), body*.title, body*.amount)

        then:
        response.status == 200
        body*.title == ['Pizza']
        body[0].amount == 25
        def (groupId, ownerName) = [wg.group.id, wg.owner.name]
        body[0].groupId == groupId
        body[0].userDto.userName == ownerName
    }

    def "Nicht-Mitglied erhält 403"() {
        given:
        def wg = fixtures.group()
        LOG.info('Szenario: Gruppe {}, Owner {}, anfragender User ist kein Mitglied', wg.group.id, wg.owner.id)

        expect:
        send(get('/api/carts/carts-by-groupid/{id}', wg.group.id), user: fixtures.user()).status == 403
    }

    def "Ohne Anmeldung wird der Zugriff mit 401 abgelehnt"() {
        given:
        def wg = fixtures.group()
        LOG.info('Szenario: Gruppe {}, Request ohne Anmeldung', wg.group.id)

        expect: 'nicht angemeldet: 401 UNAUTHENTICATED (DIV-65), fachliche Verbote bleiben 403'
        send(get('/api/carts/carts-by-groupid/{id}', wg.group.id)).status == 401
    }

    def "Unbekannter Einkauf: 404"() {
        given:
        def angemeldet = fixtures.user()
        LOG.info('Szenario: angemeldeter User {}, Einkauf {} existiert nicht', angemeldet.id, Long.MAX_VALUE)

        when: 'Long.MAX_VALUE statt einer kleinen ID, die Restdaten aus Commit-Specs treffen könnte'
        def response = send(get('/api/carts/{id}', Long.MAX_VALUE), user: angemeldet)
        LOG.info('Antwort: {}', response.contentAsString)

        then:
        response.status == 404
        response.contentAsString.contains('not found')
    }

    def "Kaufdatum vor Mitgliedschaftsbeginn: 400 mit der Meldung, die das Frontend auswertet"() {
        given: 'Mitgliedschaft beginnt 2024-06-15'
        def wg = fixtures.group()
        def body = [title: 'Alt', amount: 10, datePurchased: '2020-01-01', groupId: wg.group.id,
                    categoryDto: [id: wg.category.id]]
        LOG.info('Szenario: Gruppe {}, Owner {} (Mitglied seit 2024-06-15), Kaufdatum 2020-01-01', wg.group.id, wg.owner.id)

        when:
        def response = send(post('/api/carts/add'), user: wg.owner, body: body)
        LOG.info('Antwort: {}', response.contentAsString)

        then:
        response.status == 400
        response.contentAsString == 'Date purchased is not within membership period'
    }

    // ----- DIV-81: Kaufdatum als Kalendertag -----

    def "Kaufdatum wird in allen Antworten als Kalendertag YYYY-MM-DD übertragen"() {
        given: 'Einkauf vom 15.06.2025, Ben ist Mitglied'
        def ben = fixtures.user()
        def wg = fixtures.group(members: [ben])
        def cart = fixtures.cart(wg, title: 'Pizza', amount: 20d)
        def (groupId, cartId, benId) = [wg.group.id, cart.id, ben.id]
        def cartBody = [title: 'Pizza', amount: 20, datePurchased: '2025-06-15', groupId: groupId,
                        categoryDto: [id: wg.category.id]]
        LOG.info('Szenario: Gruppe {}, Owner {} (angemeldet), Ben {}, Einkauf {} vom 2025-06-15', groupId, wg.owner.id,
                benId, cartId)

        when:
        def einzeln = json(send(get('/api/carts/{id}', cartId), user: wg.owner))
        def liste = json(send(get('/api/carts/carts-by-groupid/{id}', groupId), user: wg.owner))
        def angelegt = json(send(post('/api/carts/add'), user: wg.owner, body: cartBody))
        def geaendert = json(send(put('/api/carts/update'), user: wg.owner, body: cartBody + [id: cartId, amount: 25]))
        def zahlung = json(addSettlement(wg.owner, [amount: 30, groupId: groupId, member: [id: benId], datePurchased: '2025-06-15']))
        def zahlungGeaendert = json(updateSettlement(wg.owner, [id: zahlung[0].settlementId, amount: 35, member: [id: benId],
                                                                datePurchased: '2025-06-15']))
        LOG.info('Antwort datePurchased: GET {}, Liste {}, add {}, update {}, Ausgleich add {}, Ausgleich update {}',
                einzeln.datePurchased, liste*.datePurchased, angelegt.datePurchased, geaendert.datePurchased,
                zahlung*.datePurchased, zahlungGeaendert*.datePurchased)

        then: 'Regression F-01: bisher "2025-06-15T00:00:00.000+00:00"'
        einzeln.datePurchased == '2025-06-15'
        liste*.datePurchased == ['2025-06-15']
        angelegt.datePurchased == '2025-06-15'
        geaendert.datePurchased == '2025-06-15'
        zahlung*.datePurchased == ['2025-06-15', '2025-06-15']
        zahlungGeaendert*.datePurchased == ['2025-06-15', '2025-06-15']
    }

    def "#endpoint nimmt das Kaufdatum im Format #datum an und speichert den 15.06.2025"() {
        given: 'alte App-Versionen senden einen UTC-Zeitstempel, neue den Kalendertag'
        def ben = fixtures.user()
        def wg = fixtures.group(members: [ben])
        def cart = fixtures.cart(wg, title: 'Pizza', amount: 20d, datePurchased: DateUtils.toDate(LocalDate.of(2025, 6, 1)))
        def settlementId = endpoint == 'PUT /api/carts/settlement-payment/update'
                ? json(addSettlement(wg.owner, [amount: 30, groupId: wg.group.id, member: [id: ben.id],
                                                datePurchased: '2025-06-01']))[0].settlementId as Long
                : null
        def (groupId, cartId, benId, categoryId) = [wg.group.id, cart.id, ben.id, wg.category.id]
        LOG.info('Szenario: Gruppe {}, Owner {} (angemeldet), Ben {}, Einkauf {} vom 2025-06-01, Settlement {}; {} mit {}',
                groupId, wg.owner.id, benId, cartId, settlementId, endpoint, datum)

        when:
        def cartBody = [title: 'Pizza', amount: 20, datePurchased: datum, groupId: groupId, categoryDto: [id: categoryId]]
        def response
        switch (endpoint) {
            case 'POST /api/carts/add':
                response = send(post('/api/carts/add'), user: wg.owner, body: cartBody)
                break
            case 'PUT /api/carts/update':
                response = send(put('/api/carts/update'), user: wg.owner, body: cartBody + [id: cartId])
                break
            case 'POST /api/carts/settlement-payment/add':
                response = addSettlement(wg.owner, [amount: 30, groupId: groupId, member: [id: benId], datePurchased: datum])
                break
            default:
                response = updateSettlement(wg.owner, [id: settlementId, amount: 30, member: [id: benId], datePurchased: datum])
        }
        def antwort = json(response)
        def antwortTage = antwort instanceof List ? antwort*.datePurchased : [antwort.datePurchased]
        flushAndClear()
        def gespeicherteTage = (antwort instanceof List ? antwort*.id : [antwort.id]).collect {
            DateUtils.toLocalDate(entityManager.find(Cart, it as Long).datePurchased)
        }
        def settlementTag = antwort instanceof List
                ? DateUtils.toLocalDate(entityManager.find(Settlement, antwort[0].settlementId as Long).datePurchased)
                : null
        LOG.info('Antwort {}: datePurchased {}; gespeichert Carts {}, Settlement {}', response.status, antwortTage,
                gespeicherteTage, settlementTag)

        then: 'Cart-Endpunkte antworten mit 201, Ausgleichszahlungen mit 200 (Ist-Verhalten)'
        response.status == (endpoint.contains('settlement-payment') ? 200 : 201)
        antwortTage.every { it == '2025-06-15' }
        gespeicherteTage.every { it == LocalDate.of(2025, 6, 15) }
        settlementTag == null || settlementTag == LocalDate.of(2025, 6, 15)

        where:
        [endpoint, datum] << [['POST /api/carts/add', 'PUT /api/carts/update', 'POST /api/carts/settlement-payment/add',
                               'PUT /api/carts/settlement-payment/update'],
                              ['2025-06-15', '2025-06-15T00:00:00.000Z']].combinations()
    }

    def "Bearbeiten eines Einkaufs mit unverändertem Kaufdatum lässt den Kalendertag unverändert"() {
        given: 'heute ist der Kauftag (DIV-136: kein Kaufdatum in der Zukunft)'
        testClock.today = LocalDate.of(2026, 11, 15)
        def wg = fixtures.group()
        def cart = fixtures.cart(wg, title: 'Pizza', amount: 20d, datePurchased: DateUtils.toDate(LocalDate.of(2026, 11, 15)))
        def cartId = cart.id
        def gelesen = json(send(get('/api/carts/{id}', cartId), user: wg.owner))
        LOG.info('Szenario: Gruppe {}, Owner {} (angemeldet), Einkauf {}; gelesen datePurchased {}', wg.group.id,
                wg.owner.id, cartId, gelesen.datePurchased)

        when: 'die App schickt das gelesene Datum unverändert zurück und ändert nur den Betrag'
        def response = send(put('/api/carts/update'), user: wg.owner, body: gelesen + [amount: 25])
        LOG.info('Antwort {}: datePurchased {}', response.status, json(response).datePurchased)
        flushAndClear()
        def gespeichert = entityManager.find(Cart, cartId)

        then:
        response.status == 201
        DateUtils.toLocalDate(gespeichert.datePurchased) == LocalDate.of(2026, 11, 15)
        gespeichert.amount == 25d
    }

    def "Bearbeiten einer Ausgleichszahlung mit unverändertem Kaufdatum lässt den Kalendertag unverändert"() {
        given: 'heute ist der Zahlungstag (DIV-136: kein Kaufdatum in der Zukunft)'
        testClock.today = LocalDate.of(2026, 11, 15)
        def ben = fixtures.user()
        def wg = fixtures.group(members: [ben])
        def benId = ben.id
        def paar = json(addSettlement(wg.owner, [amount: 30, groupId: wg.group.id, member: [id: benId], datePurchased: '2026-11-15']))
        def settlementId = paar[0].settlementId as Long
        LOG.info('Szenario: Gruppe {}, Owner {} (angemeldet) zahlte an Ben {}; Settlement {}, gelesen datePurchased {}',
                wg.group.id, wg.owner.id, benId, settlementId, paar*.datePurchased)

        when: 'die App schickt das gelesene Datum unverändert zurück und ändert nur den Betrag'
        def response = updateSettlement(wg.owner, [id: settlementId, amount: 42.5, member: [id: benId],
                                                   datePurchased: paar[0].datePurchased])
        LOG.info('Antwort {}: datePurchased {}', response.status, json(response)*.datePurchased)
        flushAndClear()

        then:
        response.status == 200
        DateUtils.toLocalDate(entityManager.find(Settlement, settlementId).datePurchased) == LocalDate.of(2026, 11, 15)
        paar*.id.collect { DateUtils.toLocalDate(entityManager.find(Cart, it as Long).datePurchased) } ==
                [LocalDate.of(2026, 11, 15), LocalDate.of(2026, 11, 15)]
    }

    def "#endpoint ohne Kaufdatum: 400 statt 500, nichts gespeichert"() {
        given: 'Einkauf vom 15.06.2025 über 20.00'
        def wg = fixtures.group()
        def cart = fixtures.cart(wg, title: 'Pizza', amount: 20d)
        def (groupId, cartId) = [wg.group.id, cart.id]
        def body = [title: 'Pizza', amount: 25, groupId: groupId, categoryDto: [id: wg.category.id]] +
                (endpoint == 'PUT /api/carts/update' ? [id: cartId] : [:])
        def request = endpoint == 'PUT /api/carts/update' ? put('/api/carts/update') : post('/api/carts/add')
        LOG.info('Szenario: Gruppe {}, Owner {} (angemeldet), Einkauf {} (20.00, 2025-06-15); {} ohne datePurchased',
                groupId, wg.owner.id, cartId, endpoint)

        when:
        def response = send(request, user: wg.owner, body: body)
        LOG.info('Antwort: {}', response.contentAsString)
        def carts = json(send(get('/api/carts/carts-by-groupid/{id}', groupId), user: wg.owner))
        LOG.info('Einkäufe der Gruppe danach: Ids {}, Beträge {}, Daten {}', carts*.id, carts*.amount, carts*.datePurchased)

        then: 'Regression: bisher NullPointerException → 500'
        response.status == 400
        response.contentAsString == 'Date purchased is required'
        carts*.id == [cartId]
        carts*.amount == [20]
        carts*.datePurchased == ['2025-06-15']

        where:
        endpoint << ['POST /api/carts/add', 'PUT /api/carts/update']
    }

    // ----- DIV-77: Cart-Betrag höchstens zwei Nachkommastellen -----

    def "#endpoint mit Betrag #betrag: #status"() {
        given:
        def wg = fixtures.group()
        def cart = fixtures.cart(wg, title: 'Pizza', amount: 20d)
        def body = [title: 'Pizza', amount: betrag, datePurchased: '2025-06-15', groupId: wg.group.id,
                    categoryDto: [id: wg.category.id]] + (endpoint == 'PUT /api/carts/update' ? [id: cart.id] : [:])
        def request = endpoint == 'PUT /api/carts/update' ? put('/api/carts/update') : post('/api/carts/add')
        LOG.info('Szenario: Gruppe {}, Owner {} (angemeldet), Einkauf {} (20.00); {} mit Betrag {}', wg.group.id,
                wg.owner.id, cart.id, endpoint, betrag)

        when:
        def response = send(request, user: wg.owner, body: body)
        def antwort = response.status == 400 ? response.contentAsString : json(response).amount
        LOG.info('Antwort: {}', antwort)
        def gespeichert = json(send(get('/api/carts/carts-by-groupid/{id}', wg.group.id), user: wg.owner))*.amount.sort()

        then:
        response.status == status
        gespeichert == erwartetGespeichert

        where:
        endpoint                | betrag || status | erwartetGespeichert
        'POST /api/carts/add'   | 12.345 || 400    | [20d]
        'POST /api/carts/add'   | 12.34  || 201    | [12.34d, 20d]
        'POST /api/carts/add'   | -3.99  || 201    | [-3.99d, 20d]
        'PUT /api/carts/update' | 12.345 || 400    | [20d]
        'PUT /api/carts/update' | 12.34  || 201    | [12.34d]
    }

    // ----- DIV-73: Neuanlage ignoriert eine mitgeschickte ID -----

    def "POST /api/carts/add mit manipulierter ID eines fremden Einkaufs: 201, neue ID, Original unverändert"() {
        given: 'Original gehört Anna in Gruppe A; Ben legt in seiner Gruppe B mit dessen ID an'
        def gruppeA = fixtures.group()
        def original = fixtures.cart(gruppeA, title: 'Original', amount: 25d)
        def gruppeB = fixtures.group()
        def ben = gruppeB.owner
        def body = [id: original.id, title: 'Manipuliert', amount: 99, datePurchased: '2025-06-15',
                    groupId: gruppeB.group.id, categoryDto: [id: gruppeB.category.id], recurrenceType: 'NONE']
        LOG.info('Szenario: Gruppe A {} mit Owner Anna {} und Einkauf {} Original 25.00; Gruppe B {} mit Owner Ben {} ' +
                '(Token für Ben); Body mit id {}', gruppeA.group.id, gruppeA.owner.id, original.id, gruppeB.group.id,
                ben.id, original.id)

        when:
        def response = send(post('/api/carts/add'), user: ben, body: body)
        def neu = json(response)
        flushAndClear()
        def abruf = send(get('/api/carts/{id}', original.id), user: gruppeA.owner)
        // Ohne Fix gehört das Original danach Ben (Gruppe B) und Anna erhält 403 mit Text statt JSON
        def originalNachher = abruf.status == 200 ? json(abruf) : [:]
        LOG.info('Antwort: {} mit Cart {} (User {}, Gruppe {}); Original danach {}: {} {} (User {}, Gruppe {})',
                response.status, neu.id, neu.userDto?.userName, neu.groupId, abruf.status, originalNachher.title,
                originalNachher.amount, originalNachher.userDto?.userName, originalNachher.groupId)

        then: 'Neuanlage mit eigener ID für den angemeldeten Nutzer in der erlaubten Gruppe'
        response.status == 201
        neu.id != original.id
        def (benName, gruppeBId, annaName, gruppeAId) = [ben.name, gruppeB.group.id, gruppeA.owner.name, gruppeA.group.id]
        neu.userDto.userName == benName
        neu.groupId == gruppeBId

        and: 'Original unverändert'
        abruf.status == 200
        originalNachher.title == 'Original'
        originalNachher.amount == 25
        originalNachher.userDto.userName == annaName
        originalNachher.groupId == gruppeAId
    }

    def "PUT /api/carts/update mit groupId einer anderen eigenen Gruppe: 400 CART_GROUP_CHANGE_NOT_ALLOWED, Einkauf bleibt (DIV-48)"() {
        given: 'Ben ist Mitglied in Gruppe A und B; sein Einkauf liegt in A'
        def ben = fixtures.user()
        def gruppeA = fixtures.group(members: [ben])
        def gruppeB = fixtures.group(members: [ben])
        def cart = fixtures.cart(gruppeA, user: ben, title: 'Pizza', amount: 20d)
        def (cartId, gruppeAId, gruppeBId) = [cart.id, gruppeA.group.id, gruppeB.group.id]
        def body = [id: cartId, title: 'Pizza groß', amount: 25, datePurchased: '2025-06-15', groupId: gruppeBId,
                    categoryDto: [id: gruppeA.category.id]]
        LOG.info('Szenario: Gruppe A {}, Gruppe B {}, Ben {} (Mitglied in beiden); Einkauf {} von Ben in A; Body mit ' +
                'groupId B und title Pizza groß', gruppeAId, gruppeBId, ben.id, cartId)

        when:
        def response = send(put('/api/carts/update').header('X-Error-Format', 'json'), user: ben, body: body)
        def antwort = json(response)
        flushAndClear()
        def nachher = json(send(get('/api/carts/{id}', cartId), user: ben))
        LOG.info('Antwort: {} {}; danach groupId {}, title {}', response.status, antwort.code, nachher.groupId, nachher.title)

        then:
        response.status == 400
        antwort.code == 'CART_GROUP_CHANGE_NOT_ALLOWED'
        nachher.groupId == gruppeAId
        nachher.title == 'Pizza'
    }

    def "Kategorie einer anderen Gruppe bei #endpoint (#format): 404, nichts gespeichert (DIV-49)"() {
        given: 'Der Owner von A ist auch Owner von B; die Kategorie stammt aus B'
        def gruppeA = fixtures.group()
        def gruppeB = fixtures.group(owner: gruppeA.owner)
        def cart = fixtures.cart(gruppeA, title: 'Pizza', amount: 20d)
        def (gruppeAId, kategorieBId, cartId) = [gruppeA.group.id, gruppeB.category.id, cart.id]
        def body = [title: 'Pizza groß', amount: 25, datePurchased: '2025-06-15', groupId: gruppeAId,
                    categoryDto: [id: kategorieBId]] + (endpoint == 'PUT /api/carts/update' ? [id: cartId] : [:])
        def request = endpoint == 'PUT /api/carts/update' ? put('/api/carts/update') : post('/api/carts/add')
        if (format == 'JSON') request = request.header('X-Error-Format', 'json')
        LOG.info('Szenario: Gruppe A {}, Gruppe B {}, Owner beider {}; Einkauf {} in A; {} mit Kategorie {} aus B',
                gruppeAId, gruppeB.group.id, gruppeA.owner.id, cartId, endpoint, kategorieBId)

        when:
        def response = send(request, user: gruppeA.owner, body: body)
        def text = response.contentAsString
        flushAndClear()
        def carts = json(send(get('/api/carts/carts-by-groupid/{groupId}', gruppeAId), user: gruppeA.owner))
        LOG.info('Antwort: {} {}; danach Einkäufe {} mit Titeln {}', response.status, text, carts*.id, carts*.title)

        then:
        response.status == 404
        format == 'JSON' ? json(response).code == 'CATEGORY_NOT_IN_GROUP'
                         : text == "Category with Id ${kategorieBId} does not belong to group with Id ${gruppeAId}".toString()
        carts*.id == [cartId]
        carts*.title == ['Pizza']

        where:
        endpoint                | format
        'POST /api/carts/add'   | 'Text'
        'POST /api/carts/add'   | 'JSON'
        'PUT /api/carts/update' | 'Text'
        'PUT /api/carts/update' | 'JSON'
    }

    def "POST /api/carts/add durch ein Nicht-Mitglied mit unbekannter Kategorie-Id: 403 vor dem Kategoriefehler (DIV-49)"() {
        given:
        def wg = fixtures.group()
        def fremder = fixtures.user()
        def body = [title: 'Pizza', amount: 20, datePurchased: '2025-06-15', groupId: wg.group.id,
                    categoryDto: [id: 999_999_999L]]
        LOG.info('Szenario: Gruppe {}, Owner {}; User {} ist kein Mitglied; unbekannte Kategorie-Id 999999999',
                wg.group.id, wg.owner.id, fremder.id)

        when:
        def response = send(post('/api/carts/add').header('X-Error-Format', 'json'), user: fremder, body: body)
        def antwort = json(response)
        LOG.info('Antwort: {} {}', response.status, antwort.code)

        then: 'bisher 404 CATEGORY_NOT_FOUND, weil die Kategorie vor der Mitgliedsprüfung geladen wurde'
        response.status == 403
        antwort.code == 'NOT_GROUP_OWNER_OR_MEMBER'
    }

    // ----- DIV-14: Löschen und Ausgleichszahlung auf HTTP-Ebene -----

    def "Löschen eines fremden Einkaufs: 403"() {
        given:
        def ben = fixtures.user()
        def wg = fixtures.group(members: [ben])
        def cart = fixtures.cart(wg, title: 'Pizza')
        LOG.info('Szenario: Gruppe {}, Owner {}, Mitglied {}; Einkauf {} vom Owner, Ben löscht', wg.group.id, wg.owner.id,
                ben.id, cart.id)

        when:
        def response = deleteCart(ben, cart.id)
        LOG.info('Antwort: {}', response.contentAsString)

        then: 'NotOwnerOfCartException wird auf 403 abgebildet'
        response.status == 403
        response.contentAsString.contains('is not the owner of the cart')
    }

    def "Eigentümer löscht seinen Einkauf: 200, danach 404 beim Abruf"() {
        given:
        def wg = fixtures.group()
        def cart = fixtures.cart(wg, title: 'Pizza')
        LOG.info('Szenario: Gruppe {}, Owner {} (Eigentümer) löscht Einkauf {}', wg.group.id, wg.owner.id, cart.id)

        when:
        def deleted = deleteCart(wg.owner, cart.id)
        def abruf = send(get('/api/carts/{id}', cart.id), user: wg.owner)
        LOG.info('Antwort: Löschen {}, Abruf danach {}', deleted.status, abruf.status)

        then:
        deleted.status == 200
        abruf.status == 404
    }

    def "Ausgleichszahlung: 200 mit zwei Einkäufen als JSON"() {
        given:
        def anna = fixtures.user(name: "Anna${TestData.nextId()}")
        def ben = fixtures.user(name: "Ben${TestData.nextId()}")
        def wg = fixtures.group(owner: anna, members: [ben])
        def (annaId, benId, annaName, benName) = [anna.id, ben.id, anna.name, ben.name]
        def body = [amount: 30, groupId: wg.group.id, member: [id: benId], datePurchased: '2025-06-15']
        LOG.info('Szenario: Gruppe {}, Owner {} {}, Mitglied {} {}; Anna zahlt 30.00 an Ben, Accept-Language de', wg.group.id,
                annaId, annaName, benId, benName)

        when:
        def response = addSettlement(anna, body)
        def result = json(response)
        LOG.info('Antwort: Titel {}, Beträge {}, User {}, Kategorien {}', result*.title, result*.amount, result*.userDto*.id,
                result*.categoryDto*.name)

        then:
        response.status == 200
        result*.title == ["Ausgleichszahlung an ${benName}".toString(), "Ausgleichszahlung von ${annaName}".toString()]
        result*.amount == [30, -30]
        result*.userDto*.id == [annaId, benId]
        result*.categoryDto*.name == ['Ausgleichszahlung', 'Ausgleichszahlung']
        result.every { it.id != null }

        and: "DIV-74: beide Einkäufe tragen dieselbe Settlement-Id"
        result*.settlementId.unique().size() == 1
        result[0].settlementId != null
    }

    def "Normaler Einkauf trägt settlementId null im JSON"() {
        given:
        def wg = fixtures.group()
        fixtures.cart(wg, title: 'Pizza', amount: 25d)
        LOG.info('Szenario: Gruppe {}, Owner {}, Einkauf Pizza ohne Ausgleichszahlung', wg.group.id, wg.owner.id)

        when:
        def response = send(get('/api/carts/carts-by-groupid/{id}', wg.group.id), user: wg.owner)
        def body = json(response)
        LOG.info('Antwort: settlementId {}', body*.settlementId)

        then:
        response.status == 200
        body[0].containsKey('settlementId')
        body[0].settlementId == null
    }

    def "Ausgleichszahlung mit #fall: 400 statt 500, nichts angelegt"() {
        given:
        def ben = fixtures.user()
        def wg = fixtures.group(members: [ben])
        def basis = [amount: 30, groupId: wg.group.id, member: [id: ben.id], datePurchased: '2025-06-15']
        def body = aendern(basis, wg.owner.id)
        LOG.info('Szenario: Gruppe {}, Owner {} (angemeldet), Ben {}; Body {}', wg.group.id, wg.owner.id, ben.id, body)

        when:
        def response = addSettlement(wg.owner, body)
        LOG.info('Antwort: {}', response.contentAsString)
        def carts = send(get('/api/carts/carts-by-groupid/{id}', wg.group.id), user: wg.owner)

        then:
        response.status == 400
        response.contentAsString.contains(meldung)
        json(carts).isEmpty()

        where:
        fall                      | aendern                                                              || meldung
        'Betrag 0'                | { Map b, Long ownerId -> b + [amount: 0] }                           || 'greater than 0'
        'negativem Betrag'        | { Map b, Long ownerId -> b + [amount: -5] }                          || 'greater than 0'
        'Betrag mit 3 Nachkommastellen' | { Map b, Long ownerId -> b + [amount: 1.234] }                 || 'at most 2 decimal'
        'fehlendem Betrag'        | { Map b, Long ownerId -> b.findAll { it.key != 'amount' } }          || "'amount'"
        'fehlendem Empfänger'     | { Map b, Long ownerId -> b.findAll { it.key != 'member' } }          || "'member'"
        'Empfänger ohne Id'       | { Map b, Long ownerId -> b + [member: [:]] }                         || "'member.id'"
        'fehlender Gruppe'        | { Map b, Long ownerId -> b.findAll { it.key != 'groupId' } }         || "'groupId'"
        'fehlendem Datum'         | { Map b, Long ownerId -> b.findAll { it.key != 'datePurchased' } }   || "'datePurchased'"
        'Zahler gleich Empfänger' | { Map b, Long ownerId -> b + [member: [id: ownerId]] }              || 'must differ'
    }

    def "Ausgleichszahlung an ein Nicht-Mitglied: 403"() {
        given:
        def wg = fixtures.group()
        def fremder = fixtures.user()
        def body = [amount: 30, groupId: wg.group.id, member: [id: fremder.id], datePurchased: '2025-06-15']
        LOG.info('Szenario: Gruppe {}, Owner {} zahlt an User {} (kein Mitglied)', wg.group.id, wg.owner.id, fremder.id)

        when:
        def response = addSettlement(wg.owner, body)
        LOG.info('Antwort: {}', response.contentAsString)

        then:
        response.status == 403
    }

    def "Kaufdatum vor Mitgliedschaftsbeginn bei #endpoint: 400 mit der Meldung, die das Frontend auswertet"() {
        given: 'Mitgliedschaften beginnen 2024-06-15, Kaufdatum 2020-01-01'
        def ben = fixtures.user()
        def wg = fixtures.group(members: [ben])
        def cart = fixtures.cart(wg, title: 'Pizza', amount: 20d)
        def request = endpoint == 'PUT /api/carts/update' ? put('/api/carts/update') : post('/api/carts/settlement-payment/add')
        def body = endpoint == 'PUT /api/carts/update'
                ? [id: cart.id, title: 'Pizza', amount: 20, datePurchased: '2020-01-01', groupId: wg.group.id,
                   categoryDto: [id: wg.category.id]]
                : [amount: 30, groupId: wg.group.id, member: [id: ben.id], datePurchased: '2020-01-01']
        LOG.info('Szenario: Gruppe {}, Owner {} (Eigentümer von Einkauf {}), Mitglied {}; Kaufdatum 2020-01-01', wg.group.id,
                wg.owner.id, cart.id, ben.id)

        when:
        def response = send(request, user: wg.owner, body: body)
        LOG.info('Antwort: {}', response.contentAsString)

        then:
        response.status == 400
        response.contentAsString == 'Date purchased is not within membership period'

        where:
        endpoint << ['PUT /api/carts/update', 'POST /api/carts/settlement-payment/add']
    }

    // ----- DIV-136: Kaufdatum in der Zukunft (UTC-Tag des Clocks) -----

    def "#endpoint mit Kaufdatum #datum (heute 2025-06-15 UTC, #format): #erwartet"() {
        given: 'Einkauf und Ausgleichszahlung vom 2025-06-10, Ben ist Mitglied'
        def ben = fixtures.user()
        def wg = fixtures.group(members: [ben])
        def cart = fixtures.cart(wg, title: 'Pizza', amount: 20d, datePurchased: DateUtils.toDate(LocalDate.of(2025, 6, 10)))
        def paar = endpoint == 'PUT /api/carts/settlement-payment/update'
                ? json(addSettlement(wg.owner, [amount: 30, groupId: wg.group.id, member: [id: ben.id], datePurchased: '2025-06-10']))
                : null
        def settlementId = paar ? paar[0].settlementId as Long : null
        def (groupId, cartId, benId, categoryId) = [wg.group.id, cart.id, ben.id, wg.category.id]
        def vorher = gruppenEinkaeufe(wg.owner, groupId)
        LOG.info('Szenario: Gruppe {}, Owner {} (angemeldet), Ben {}, Einkauf {} vom 2025-06-10, Settlement {}; ' +
                'testClock {}; {} mit {} ({})', groupId, wg.owner.id, benId, cartId, settlementId, testClock.instant(),
                endpoint, datum, format)

        when:
        def response = kaufdatumSenden(endpoint, wg.owner, format == 'JSON',
                [groupId: groupId, cartId: cartId, benId: benId, categoryId: categoryId, settlementId: settlementId], datum)
        LOG.info('Antwort: {} {}', response.status, response.contentAsString)
        flushAndClear()
        def nachher = gruppenEinkaeufe(wg.owner, groupId)
        def settlementTag = settlementId ? DateUtils.toLocalDate(entityManager.find(Settlement, settlementId).datePurchased) : null
        LOG.info('Einkäufe der Gruppe vorher {}, nachher {}; Settlement {} am {}', vorher, nachher, settlementId, settlementTag)

        then:
        if (erwartet == 'ok') {
            assert response.status == (endpoint.contains('settlement-payment') ? 200 : 201)
            assert nachher != vorher
        } else {
            assert response.status == 400
            assert format == 'JSON'
                    ? json(response) == [code: 'DATE_PURCHASED_IN_FUTURE', message: 'Date purchased must not be in the future']
                    : response.contentAsString == 'Date purchased must not be in the future'
            assert nachher == vorher
            assert settlementTag == null || settlementTag == LocalDate.of(2025, 6, 10)
        }

        where: 'Legacy-Format der alten Apps: UTC-Mitternacht des Tages'
        [endpoint, fall] << [['POST /api/carts/add', 'PUT /api/carts/update', 'POST /api/carts/settlement-payment/add',
                              'PUT /api/carts/settlement-payment/update'],
                             [['2025-06-15', 'JSON', 'ok'], ['2025-06-16', 'JSON', '400'], ['2025-06-16', 'Legacy', '400'],
                              ['2025-06-16T00:00:00.000Z', 'JSON', '400']]].combinations()
        datum = fall[0]
        format = fall[1]
        erwartet = fall[2]
    }

    def "#endpoint an der UTC-Tagesgrenze: 2025-06-16 um 23:59 UTC am 15. abgelehnt, ab 00:00 UTC angenommen"() {
        given:
        def ben = fixtures.user()
        def wg = fixtures.group(members: [ben])
        def ids = [groupId: wg.group.id, benId: ben.id, categoryId: wg.category.id]
        testClock.advance(Duration.ofHours(23).plusMinutes(59))
        LOG.info('Szenario: Gruppe {}, Owner {} (angemeldet), Ben {}; testClock {}; {} mit 2025-06-16', ids.groupId,
                wg.owner.id, ids.benId, testClock.instant(), endpoint)

        when:
        def vorMitternacht = kaufdatumSenden(endpoint, wg.owner, true, ids, '2025-06-16')
        testClock.advance(Duration.ofMinutes(1))
        def nachMitternacht = kaufdatumSenden(endpoint, wg.owner, true, ids, '2025-06-16')
        LOG.info('Antwort 23:59 UTC: {} {}; Antwort {} : {}', vorMitternacht.status, vorMitternacht.contentAsString,
                testClock.instant(), nachMitternacht.status)

        then:
        vorMitternacht.status == 400
        json(vorMitternacht).code == 'DATE_PURCHASED_IN_FUTURE'
        nachMitternacht.status == (endpoint.contains('settlement-payment') ? 200 : 201)

        where:
        endpoint << ['POST /api/carts/add', 'POST /api/carts/settlement-payment/add']
    }

    def "#endpoint mit Kaufdatum in der Zukunft durch ein Nicht-Mitglied: weiter 403 vor dem Datumsfehler"() {
        given:
        def ben = fixtures.user()
        def fremder = fixtures.user()
        def wg = fixtures.group(members: [ben])
        def ids = [groupId: wg.group.id, benId: ben.id, categoryId: wg.category.id]
        LOG.info('Szenario: Gruppe {}, Owner {}, Ben {}, Fremder {} (angemeldet, kein Mitglied); {} mit 2025-06-16',
                ids.groupId, wg.owner.id, ids.benId, fremder.id, endpoint)

        when:
        def response = kaufdatumSenden(endpoint, fremder, true, ids, '2025-06-16')
        LOG.info('Antwort: {} {}', response.status, response.contentAsString)

        then:
        response.status == 403
        json(response).code == 'NOT_GROUP_OWNER_OR_MEMBER'

        where:
        endpoint << ['POST /api/carts/add', 'POST /api/carts/settlement-payment/add']
    }

    def "Wiederkehrenden Einkauf mit Kaufdatum in der Zukunft anlegen: 400, weder Einkauf noch Template"() {
        given:
        def wg = fixtures.group()
        def groupId = wg.group.id
        def body = [title: 'Miete', amount: 500, datePurchased: '2025-06-16', groupId: groupId,
                    categoryDto: [id: wg.category.id], recurrenceType: 'MONTHLY']
        LOG.info('Szenario: Gruppe {}, Owner {} (angemeldet), monatlich ab 2025-06-16, heute 2025-06-15', groupId, wg.owner.id)

        when:
        def response = send(post('/api/carts/add').header('X-Error-Format', 'json'), user: wg.owner, body: body)
        flushAndClear()
        def einkaeufe = gruppenEinkaeufe(wg.owner, groupId)
        def templates = templateRepository.findByGroupId(groupId)
        LOG.info('Antwort: {} {}; Einkäufe {}, Templates {}', response.status, response.contentAsString, einkaeufe, templates*.id)

        then:
        response.status == 400
        json(response).code == 'DATE_PURCHASED_IN_FUTURE'
        einkaeufe == []
        templates == []
    }

    def "Wiederkehrenden Einkauf mit Template-Änderung in die Zukunft verschieben: 400, Einkauf und Template unverändert"() {
        given: 'monatlicher Einkauf vom 2025-06-10 mit aktivem Template (nächster Termin 2025-07-10)'
        def wg = fixtures.group()
        def cart = fixtures.cart(wg, title: 'Miete', amount: 500d, datePurchased: DateUtils.toDate(LocalDate.of(2025, 6, 10)))
        def template = fixtures.template(cart, recurrenceType: MONTHLY, nextExecutionDate: LocalDate.of(2025, 7, 10))
        def (groupId, cartId, templateId) = [wg.group.id, cart.id, template.id]
        def body = [id: cartId, title: 'Miete', amount: 550, datePurchased: '2025-06-16', groupId: groupId,
                    categoryDto: [id: wg.category.id], recurrenceType: 'WEEKLY', hasActiveTemplate: true,
                    templateUpdateSelected: true]
        flushAndClear()
        LOG.info('Szenario: Gruppe {}, Owner {} (angemeldet), Einkauf {} mit Template {} MONTHLY; Änderung auf WEEKLY, ' +
                '550.00, 2025-06-16; heute 2025-06-15', groupId, wg.owner.id, cartId, templateId)

        when:
        def response = send(put('/api/carts/update').header('X-Error-Format', 'json'), user: wg.owner, body: body)
        flushAndClear()
        def gespeichert = entityManager.find(Cart, cartId)
        def einkauf = [DateUtils.toLocalDate(gespeichert.datePurchased), gespeichert.amount, gespeichert.template?.id]
        def templates = templateRepository.findByGroupId(groupId)
                .collect { [it.id, it.active, it.recurrenceType, it.nextExecutionDate, it.amount] }
        LOG.info('Antwort: {} {}; Einkauf {}, Templates {}', response.status, response.contentAsString, einkauf, templates)

        then:
        response.status == 400
        json(response).code == 'DATE_PURCHASED_IN_FUTURE'
        einkauf == [LocalDate.of(2025, 6, 10), 500d, templateId]
        templates == [[templateId, true, MONTHLY, LocalDate.of(2025, 7, 10), 500d]]
    }

    // ----- DIV-74: Schutz der Ausgleichszahlungen, Paar-Löschen -----

    def "#endpoint auf den Einkauf einer Ausgleichszahlung: 409, das Paar bleibt"() {
        given:
        def ben = fixtures.user()
        def wg = fixtures.group(members: [ben])
        def paar = json(addSettlement(wg.owner, [amount: 30, groupId: wg.group.id, member: [id: ben.id], datePurchased: '2025-06-15']))
        def zahlerCart = paar[0]
        def ausfuehren = {
            endpoint == 'PUT /api/carts/update'
                    ? send(put('/api/carts/update'), user: wg.owner, body: zahlerCart + [amount: 99])
                    : deleteCart(wg.owner, zahlerCart.id as Long)
        }
        LOG.info('Szenario: Gruppe {}, Owner {} zahlte 30.00 an Ben {}; Settlement {} mit Carts {}', wg.group.id, wg.owner.id,
                ben.id, zahlerCart.settlementId, paar*.id)

        when:
        def response = ausfuehren()
        LOG.info('Antwort: {} {}', response.status, response.contentAsString)
        def carts = json(send(get('/api/carts/carts-by-groupid/{id}', wg.group.id), user: wg.owner))

        then:
        response.status == 409
        response.contentAsString.contains('settlement endpoints')
        carts*.amount as Set == [30, -30] as Set

        where:
        endpoint << ['PUT /api/carts/update', 'DELETE /api/carts/delete/{id}']
    }

    def "Settlement-Kategorie bei #endpoint: 400"() {
        given:
        def wg = fixtures.group()
        def kategorie = fixtures.category(wg, name: 'Ausgleichszahlung', settlement: true)
        def cart = fixtures.cart(wg, title: 'Pizza', amount: 20d)
        def body = [title: 'Pizza', amount: 20, datePurchased: '2025-06-15', groupId: wg.group.id, categoryDto: [id: kategorie.id]]
        def request = endpoint == 'POST /api/carts/add' ? post('/api/carts/add') : put('/api/carts/update')
        if (endpoint == 'PUT /api/carts/update') body.id = cart.id
        LOG.info('Szenario: Gruppe {}, Owner {}, Settlement-Kategorie {}, Einkauf {}', wg.group.id, wg.owner.id, kategorie.id, cart.id)

        when:
        def response = send(request, user: wg.owner, body: body)
        LOG.info('Antwort: {} {}', response.status, response.contentAsString)

        then:
        response.status == 400
        response.contentAsString.contains('cannot be used for regular carts')

        where:
        endpoint << ['POST /api/carts/add', 'PUT /api/carts/update']
    }

    def "Ausgleichszahlung löschen als #rolle: 200, beide Einkäufe sind weg"() {
        given:
        def ben = fixtures.user()
        def wg = fixtures.group(members: [ben])
        def paar = json(addSettlement(wg.owner, [amount: 30, groupId: wg.group.id, member: [id: ben.id], datePurchased: '2025-06-15']))
        def settlementId = paar[0].settlementId as Long
        def loeschender = rolle == 'Zahler' ? wg.owner : ben
        LOG.info('Szenario: Gruppe {}, Owner {} zahlte an Ben {}; Settlement {}; User {} ({}) löscht', wg.group.id, wg.owner.id,
                ben.id, settlementId, loeschender.id, rolle)

        when:
        def response = deleteSettlement(loeschender, settlementId)
        def carts = json(send(get('/api/carts/carts-by-groupid/{id}', wg.group.id), user: wg.owner))
        LOG.info('Antwort: {}; Einkäufe danach {}', response.status, carts*.id)

        then:
        response.status == 200
        carts.isEmpty()

        where:
        rolle << ['Zahler', 'Empfänger']
    }

    def "Ausgleichszahlung löschen: #fall"() {
        given:
        def ben = fixtures.user()
        def cleo = fixtures.user()
        def wg = fixtures.group(members: [ben, cleo])
        def paar = json(addSettlement(wg.owner, [amount: 30, groupId: wg.group.id, member: [id: ben.id], datePurchased: '2025-06-15']))
        def settlementId = fall == 'unbekannte Id: 404' ? -1L : paar[0].settlementId as Long
        LOG.info('Szenario: Gruppe {}, Owner {} zahlte an Ben {}, Cleo {}; Settlement {}; Cleo löscht', wg.group.id, wg.owner.id,
                ben.id, cleo.id, settlementId)

        when:
        def response = deleteSettlement(cleo, settlementId)
        LOG.info('Antwort: {} {}', response.status, response.contentAsString)

        then:
        response.status == status

        where:
        fall                              || status
        'Dritter Mitglied: 403'           || 403
        'unbekannte Id: 404'              || 404
    }

    def "Ausgleichszahlung mit Zahler (Richtungsumschalter): #fall"() {
        given:
        def ben = fixtures.user()
        def cleo = fixtures.user()
        def wg = fixtures.group(members: [ben, cleo])
        def nutzer = [owner: wg.owner, ben: ben, cleo: cleo]
        def body = [amount: 25, groupId: wg.group.id, member: [id: ben.id], datePurchased: '2025-06-15', payer: zahler(nutzer)]
        LOG.info('Szenario: Gruppe {}, Owner {}, Ben {}, Cleo {}; {} sendet {}', wg.group.id, wg.owner.id, ben.id, cleo.id,
                handelnder, body)

        when:
        def response = addSettlement(nutzer[handelnder], body)
        LOG.info('Antwort: {} {}', response.status, response.contentAsString)

        then:
        response.status == status
        if (status == 200) {
            def ownerId = wg.owner.id
            def benId = ben.id
            assert json(response)*.userDto*.id == [ownerId, benId]
            assert json(response)*.amount == [25, -25]
        } else {
            assert response.contentAsString.contains(meldung)
        }

        where:
        fall                                         | handelnder | zahler                         || status | meldung
        'Ben erfasst „erhalten vom Owner“: 200'       | 'ben'      | { n -> [id: n.owner.id] }      || 200    | null
        'Cleo erfasst Owner → Ben: 403'               | 'cleo'     | { n -> [id: n.owner.id] }      || 403    | 'neither payer nor receiver'
        'Zahler ohne Id: 400'                         | 'ben'      | { n -> [:] }                   || 400    | "'payer.id'"
    }

    def "Ausgleichszahlung bearbeiten als #rolle: 200 mit beiden Einkäufen, Ids bleiben"() {
        given:
        def ben = fixtures.user()
        def wg = fixtures.group(members: [ben])
        def paar = json(addSettlement(wg.owner, [amount: 30, groupId: wg.group.id, member: [id: ben.id], datePurchased: '2025-06-15']))
        def settlementId = paar[0].settlementId as Long
        def bearbeiter = rolle == 'Zahler' ? wg.owner : ben
        LOG.info('Szenario: Gruppe {}, Owner {} zahlte 30.00 an Ben {}; Settlement {}, Carts {}; {} {} ändert auf 42.50', wg.group.id,
                wg.owner.id, ben.id, settlementId, paar*.id, rolle, bearbeiter.id)

        when:
        def response = updateSettlement(bearbeiter, [id: settlementId, amount: 42.5, member: [id: ben.id], datePurchased: '2025-06-10'])
        def result = json(response)
        LOG.info('Antwort: {} Ids {}, Beträge {}, settlementIds {}', response.status, result*.id, result*.amount, result*.settlementId)

        then:
        response.status == 200
        result*.id == paar*.id
        result*.amount == [42.5, -42.5]
        result*.settlementId == [settlementId, settlementId]

        where:
        rolle << ['Zahler', 'Empfänger']
    }

    def "Ausgleichszahlung bearbeiten: #fall"() {
        given:
        def ben = fixtures.user()
        def cleo = fixtures.user()
        def wg = fixtures.group(members: [ben, cleo])
        def paar = json(addSettlement(wg.owner, [amount: 30, groupId: wg.group.id, member: [id: ben.id], datePurchased: '2025-06-15']))
        def settlementId = paar[0].settlementId as Long
        def nutzer = [owner: wg.owner, ben: ben, cleo: cleo]
        def body = [id: settlementId, amount: 30, member: [id: nutzer[empfaenger].id], datePurchased: '2025-06-15'] + aenderung
        LOG.info('Szenario: Gruppe {}, Owner {} zahlte an Ben {}, Cleo {}; Settlement {}; {} sendet {}', wg.group.id, wg.owner.id,
                ben.id, cleo.id, settlementId, handelnder, body)

        when:
        def response = updateSettlement(nutzer[handelnder], body)
        LOG.info('Antwort: {} {}', response.status, response.contentAsString)

        then:
        response.status == status
        response.contentAsString.contains(meldung)

        where:
        fall                                        | handelnder | empfaenger | aenderung                     || status | meldung
        'Empfänger wechselt den Empfänger: 403'     | 'ben'      | 'cleo'     | [:]                           || 403    | 'Only the payer'
        'Dritter Mitglied: 403'                     | 'cleo'     | 'ben'      | [:]                           || 403    | 'neither payer nor receiver'
        'unbekannte Id: 404'                        | 'owner'    | 'ben'      | [id: -1]                      || 404    | 'Settlement with Id -1 not found'
        'Betrag 0: 400'                             | 'owner'    | 'ben'      | [amount: 0]                   || 400    | 'greater than 0'
        'Betrag mit 3 Nachkommastellen: 400'        | 'owner'    | 'ben'      | [amount: 12.345]              || 400    | 'at most 2 decimal'
        'fehlende Id: 400'                          | 'owner'    | 'ben'      | [id: null]                    || 400    | "'id'"
    }

    def "Mit X-Error-Format json: Einkauf #endpoint #fall -> Code #code, details #details"() {
        given: 'Mitgliedschaft des Owners beginnt 2024-06-15'
        def wg = fixtures.group()
        def cart = fixtures.cart(wg, title: 'Pizza', amount: 20d)
        def ownerId = wg.owner.id
        def body = [title: 'Pizza', amount: 20, groupId: wg.group.id, categoryDto: [id: wg.category.id]] +
                (datum == null ? [:] : [datePurchased: datum]) + (endpoint == 'PUT /api/carts/update' ? [id: cart.id] : [:])
        def request = endpoint == 'PUT /api/carts/update' ? put('/api/carts/update') : post('/api/carts/add')
        LOG.info('Szenario: Gruppe {}, Owner {} (angemeldet, Mitglied seit 2024-06-15), Einkauf {}; {} mit Datum {}',
                wg.group.id, ownerId, cart.id, endpoint, datum)

        when:
        def response = send(request.header('X-Error-Format', 'json'), user: wg.owner, body: body)
        def antwort = json(response)
        LOG.info('Antwort: {} {}', response.status, antwort)

        then:
        response.status == 400
        response.contentType == 'application/json'
        antwort.code == code
        antwort.message == text
        (antwort.details ?: [:]) == (details == 'userId Owner' ? [userId: ownerId] : [:])
        details == 'userId Owner' || !antwort.containsKey('details')

        where:
        endpoint                | fall                       | datum        || code                         | text                                             | details
        'POST /api/carts/add'   | 'vor der Mitgliedschaft'   | '2020-01-01' || 'DATE_NOT_WITHIN_MEMBERSHIP' | 'Date purchased is not within membership period' | 'userId Owner'
        'PUT /api/carts/update' | 'vor der Mitgliedschaft'   | '2020-01-01' || 'DATE_NOT_WITHIN_MEMBERSHIP' | 'Date purchased is not within membership period' | 'userId Owner'
        'POST /api/carts/add'   | 'ohne Datum'               | null         || 'DATE_PURCHASED_REQUIRED'    | 'Date purchased is required'                     | 'keine'
    }

    def "Mit X-Error-Format json: Ausgleichszahlung #aktion, #fall -> details.userId nennt #betroffen"() {
        given: 'alle Mitgliedschaften beginnen 2025-06-01; eine Zusatz-Mitgliedschaft 2025-01-01–2025-05-31 deckt den 2025-03-01 ab'
        def ben = fixtures.user()
        def wg = fixtures.group(members: [ben], memberSince: LocalDate.of(2025, 6, 1))
        def (ownerId, benId) = [wg.owner.id, ben.id]
        def zusatz = fall == 'nur der Empfänger außerhalb' ? wg.owner : fall == 'nur der Zahler außerhalb' ? ben : null
        if (zusatz != null) {
            fixtures.membership(wg, zusatz, membershipStart: DateUtils.toDate(LocalDate.of(2025, 1, 1)),
                    membershipEnd: DateUtils.toDate(LocalDate.of(2025, 5, 31)))
        }
        def settlementId = aktion == 'bearbeiten'
                ? json(addSettlement(wg.owner, [amount: 30, groupId: wg.group.id, member: [id: benId], datePurchased: '2025-06-15']))[0].settlementId as Long
                : null
        def request = aktion == 'bearbeiten' ? put('/api/carts/settlement-payment/update') : post('/api/carts/settlement-payment/add')
        def body = [amount: 30, groupId: wg.group.id, member: [id: benId], datePurchased: '2025-03-01'] +
                (settlementId != null ? [id: settlementId] : [:])
        flushAndClear()
        LOG.info('Szenario: Gruppe {}, Owner {} zahlt an Ben {} am 2025-03-01; Zusatz-Mitgliedschaft für {}; Settlement {}',
                wg.group.id, ownerId, benId, zusatz?.id, settlementId)

        when:
        def response = send(request.header('X-Error-Format', 'json'), user: wg.owner, body: body)
        def antwort = json(response)
        LOG.info('Antwort: {} {}', response.status, antwort)

        then:
        response.status == 400
        antwort.code == 'DATE_NOT_WITHIN_MEMBERSHIP'
        antwort.message == 'Date purchased is not within membership period'
        antwort.details == [userId: betroffen == 'Empfänger' ? benId : ownerId]

        where:
        aktion       | fall                          || betroffen
        'anlegen'    | 'nur der Empfänger außerhalb' || 'Empfänger'
        'anlegen'    | 'nur der Zahler außerhalb'    || 'Zahler'
        'anlegen'    | 'beide außerhalb'             || 'Zahler'
        'bearbeiten' | 'nur der Empfänger außerhalb' || 'Empfänger'
        'bearbeiten' | 'nur der Zahler außerhalb'    || 'Zahler'
        'bearbeiten' | 'beide außerhalb'             || 'Zahler'
    }

    def "Ausgleichszahlung bearbeiten mit Datum vor der Mitgliedschaft: 400 mit exaktem Legacy-Text (M1)"() {
        given: 'Mitgliedschaften beginnen 2024-06-15'
        def ben = fixtures.user()
        def wg = fixtures.group(members: [ben])
        def paar = json(addSettlement(wg.owner, [amount: 30, groupId: wg.group.id, member: [id: ben.id], datePurchased: '2025-06-15']))
        def settlementId = paar[0].settlementId as Long
        LOG.info('Szenario: Gruppe {}, Owner {} zahlte an Ben {}; Settlement {} wird auf 2020-01-01 datiert', wg.group.id,
                wg.owner.id, ben.id, settlementId)

        when:
        def response = updateSettlement(wg.owner, [id: settlementId, amount: 30, member: [id: ben.id], datePurchased: '2020-01-01'])
        LOG.info('Antwort: {} {}', response.status, response.contentAsString)

        then:
        response.status == 400
        response.contentAsString == 'Date purchased is not within membership period'
    }

    def "Mit X-Error-Format json: Ausgleichszahlung mit ehemaliger Gegenpartei, #fall (DIV-109)"() {
        given: 'Owner seit 2024-06-15; Ben war nur 2025-01-01 bis 2025-06-15 Mitglied (ehemalig); Fremder ohne Historie'
        testClock.today = LocalDate.of(2025, 6, 20) // DIV-136: Zahlungen nach Bens Austritt liegen nicht in der Zukunft
        def ben = fixtures.user()
        def fremder = fixtures.user()
        def wg = fixtures.group()
        fixtures.membership(wg, ben, membershipStart: DateUtils.toDate(LocalDate.of(2025, 1, 1)),
                membershipEnd: DateUtils.toDate(TestData.REFERENCE_DATE))
        def (ownerId, benId, fremderId) = [wg.owner.id, ben.id, fremder.id]
        def ids = [owner: ownerId, ben: benId, fremder: fremderId]
        def body = [amount: 30, groupId: wg.group.id, member: [id: ids[empfaenger]], payer: [id: ids[zahler]], datePurchased: datum]
        flushAndClear()
        LOG.info('Szenario: Gruppe {}, Owner {} (angemeldet), Ben {} (ehemalig), Fremder {}; {} -> {} am {}', wg.group.id,
                ownerId, benId, fremderId, zahler, empfaenger, datum)

        when:
        def response = send(post('/api/carts/settlement-payment/add').header('X-Error-Format', 'json').header('Accept-Language', 'de'),
                user: wg.owner, body: body)
        def antwort = json(response)
        LOG.info('Antwort: {} {}', response.status, antwort)

        then:
        response.status == status
        if (status == 200) {
            assert antwort*.userDto*.id == [ids[zahler], ids[empfaenger]]
            assert antwort*.amount == [30, -30]
            assert antwort*.deleted == [zahler == 'ben', empfaenger == 'ben']
        } else {
            assert antwort.code == code
            assert (antwort.details ?: [:]) == (betroffen ? [userId: ids[betroffen]] : [:])
        }

        where:
        fall                                         | zahler    | empfaenger | datum        || status | code                          | betroffen
        'erhalten von Ben nach seinem Austritt: 200' | 'ben'     | 'owner'    | '2025-06-20' || 200    | null                          | null
        'gezahlt an Ben nach seinem Austritt: 200'   | 'owner'   | 'ben'      | '2025-06-20' || 200    | null                          | null
        'Zahler ohne Historie: 403'                  | 'fremder' | 'owner'    | '2025-06-20' || 403    | 'NOT_GROUP_OWNER_OR_MEMBER'   | null
        'Datum vor Bens erstem Beginn: 400'          | 'owner'   | 'ben'      | '2024-12-01' || 400    | 'DATE_NOT_WITHIN_MEMBERSHIP'  | 'ben'
    }

    def "Kategorien als JSON enthalten das Settlement-Kennzeichen"() {
        given:
        def wg = fixtures.group()
        def kategorie = fixtures.category(wg, name: 'Ausgleichszahlung', settlement: true)
        def (standardId, settlementId) = [wg.category.id, kategorie.id]
        LOG.info('Szenario: Gruppe {}, Owner {}, Standardkategorie {}, Settlement-Kategorie {}', wg.group.id, wg.owner.id,
                standardId, settlementId)

        when:
        def response = send(get('/api/groups/categories/{id}', wg.group.id), user: wg.owner)
        def body = json(response)
        LOG.info('Antwort: {}', body.collect { [it.id, it.settlement] })

        then:
        response.status == 200
        body.collectEntries { [(it.id as Long): it.settlement] } == [(standardId): false, (settlementId): true]
    }

    // ----- DIV-68: Ausgabenexport GET /api/carts/export -----

    def "Export #format #umfang: 200 mit Content-Type und erwarteter Datei-Struktur, ohne fremde Gruppe"() {
        given:
        def anna = fixtures.user(name: 'Anna')
        def haushalt = fixtures.group(owner: anna)
        def urlaub = fixtures.group(members: [anna])
        def fremd = fixtures.group()
        fremd.group.name = 'Fremdgruppe'
        fixtures.cart(haushalt, title: 'Pizza')
        fixtures.cart(fremd, title: 'Geheim')
        flushAndClear()
        def (haushaltName, urlaubName) = [haushalt.group.name, urlaub.group.name]
        def params = umfang == 'aktuelle Gruppe' ? [format: format, groupId: haushalt.group.id] : [format: format]
        LOG.info('Szenario: Anna {} Owner von Gruppe {} "{}", Mitglied von Gruppe {} "{}"; Gruppe {} "Fremdgruppe" ohne Anna',
                anna.id, haushalt.group.id, haushaltName, urlaub.group.id, urlaubName, fremd.group.id)

        when:
        def response = exportieren(anna, params)
        def namen = format == 'XLSX'
                ? TestData.workbook(response.contentAsByteArray).collect { it.sheetName }
                : TestData.unzip(response.contentAsByteArray).keySet().toList()
        LOG.info('Antwort: {} {}, Namen {}', response.status, response.contentType, namen)

        then:
        response.status == 200
        response.contentType == contentType
        response.getHeader('Cache-Control') == 'no-cache, no-store, must-revalidate'
        namen == erwartet(haushaltName, urlaubName)
        !namen.any { it.contains('Fremdgruppe') }

        where:
        format | umfang            || contentType | erwartet
        'XLSX' | 'aktuelle Gruppe' || XLSX_TYPE   | { h, u -> ['Ausgaben', 'Mitgliedszeitraum'] }
        'CSV'  | 'aktuelle Gruppe' || ZIP_TYPE    | { h, u -> ['ausgaben.csv', 'mitgliederhistorie.csv'] }
        'XLSX' | 'alle Gruppen'    || XLSX_TYPE   | { h, u -> ["$h Ausgaben", "$h Mitglieder", "$u Ausgaben", "$u Mitglieder"]*.toString() }
        'CSV'  | 'alle Gruppen'    || ZIP_TYPE    | { h, u -> ["$h/ausgaben.csv", "$h/mitgliederhistorie.csv", "$u/ausgaben.csv", "$u/mitgliederhistorie.csv"]*.toString() }
    }

    def "Export enthält die Daten der Gruppe: Cart im XLSX und in der CSV"() {
        given:
        def anna = fixtures.user(name: 'Anna')
        def wg = fixtures.group(owner: anna)
        fixtures.cart(wg, title: 'Pizza', amount: 12.5d)
        flushAndClear()
        def gid = wg.group.id
        LOG.info('Szenario: Gruppe {}, Owner Anna {}, Cart Pizza 12.50', gid, anna.id)

        when:
        def xlsx = TestData.workbook(exportieren(anna, [format: 'XLSX', groupId: gid]).contentAsByteArray)
        def csvZeile = TestData.unzip(exportieren(anna, [format: 'CSV', groupId: gid]).contentAsByteArray)['ausgaben.csv'].readLines()[1]
        def zeile = xlsx.getSheet('Ausgaben').getRow(1)
        def (titel, betrag, waehrung) = [zeile.getCell(1).stringCellValue, zeile.getCell(4).numericCellValue, zeile.getCell(5).stringCellValue]
        LOG.info('Antwort: XLSX Titel {} Betrag {} Währung {}, CSV-Zeile {}', titel, betrag, waehrung, csvZeile)

        then:
        titel == 'Pizza'
        betrag == 12.5d
        waehrung == 'EUR'
        csvZeile.startsWith('Anna;Pizza;')
        csvZeile.contains(';12.50;EUR;')
    }

    def "Export mit manipulierter groupId einer fremden Gruppe (#format): 403"() {
        given:
        def anna = fixtures.user(name: 'Anna')
        def fremd = fixtures.group()
        LOG.info('Szenario: Anna {} ist nicht in Gruppe {} (Owner {})', anna.id, fremd.group.id, fremd.owner.id)

        when:
        def response = exportieren(anna, [format: format, groupId: fremd.group.id])
        LOG.info('Antwort: {} {}', response.status, response.contentAsString)

        then:
        response.status == 403
        response.contentType != XLSX_TYPE && response.contentType != ZIP_TYPE

        where:
        format << ['XLSX', 'CSV']
    }

    def "Export einer unbekannten Gruppe: 404"() {
        given:
        def anna = fixtures.user(name: 'Anna')
        LOG.info('Szenario: Anna {}, Gruppe {} existiert nicht', anna.id, Long.MAX_VALUE)

        when:
        def response = exportieren(anna, [format: 'XLSX', groupId: Long.MAX_VALUE])
        LOG.info('Antwort: {} {}', response.status, response.contentAsString)

        then:
        response.status == 404
    }

    def "Export ohne Anmeldung: 401"() {
        given:
        LOG.info('Szenario: kein angemeldeter Nutzer')

        expect:
        send(get('/api/carts/export').param('format', 'XLSX')).status == 401
    }

    def "Export mit ungültigen Parametern (#fall): 400"() {
        given:
        def anna = fixtures.user(name: 'Anna')
        LOG.info('Szenario: Anna {}, Parameter {}', anna.id, params)

        expect:
        exportieren(anna, params).status == 400

        where:
        fall                 | params
        'format fehlt'       | [:]
        'format unbekannt'   | [format: 'PDF']
        'groupId keine Zahl' | [format: 'CSV', groupId: 'abc']
    }

    def "Export-Dateinamen und Kopfzeilen folgen Accept-Language (#sprache)"() {
        given:
        def anna = fixtures.user(name: 'Anna')
        def wg = fixtures.group(owner: anna)
        flushAndClear()
        LOG.info('Szenario: Gruppe {}, Owner Anna {}, Accept-Language {}', wg.group.id, anna.id, sprache)

        when:
        def dateien = TestData.unzip(exportieren(anna, [format: 'CSV', groupId: wg.group.id], sprache).contentAsByteArray)
        LOG.info('Antwort: Einträge {}', dateien.keySet())

        then:
        dateien.keySet().toList() == namen
        dateien[namen[0]].startsWith('﻿' + kopf)

        where:
        sprache || namen                                      | kopf
        'en'    || ['expenses.csv', 'membership-history.csv'] | 'Username;Title;'
        'es'    || ['gastos.csv', 'historial-miembros.csv']   | 'Nombre de usuario;Título;'
        null    || ['ausgaben.csv', 'mitgliederhistorie.csv'] | 'Benutzername;Titel;'
    }

    /**
     * Sendet {@code datum} als Kaufdatum an einen der vier Endpunkte (DIV-136). {@code ids}: groupId, categoryId, benId
     * (Empfänger), für die Updates cartId bzw. settlementId.
     */
    private MockHttpServletResponse kaufdatumSenden(String endpoint, User user, boolean jsonFormat, Map ids, String datum) {
        def cartBody = [title: 'Pizza', amount: 25, datePurchased: datum, groupId: ids.groupId, categoryDto: [id: ids.categoryId]]
        def zahlung = [amount: 30, groupId: ids.groupId, member: [id: ids.benId], datePurchased: datum]
        def (request, body) = [
                'POST /api/carts/add'                     : [post('/api/carts/add'), cartBody],
                'PUT /api/carts/update'                   : [put('/api/carts/update'), cartBody + [id: ids.cartId]],
                'POST /api/carts/settlement-payment/add'  : [post('/api/carts/settlement-payment/add'), zahlung],
                'PUT /api/carts/settlement-payment/update': [put('/api/carts/settlement-payment/update'),
                                                             zahlung + [id: ids.settlementId]]][endpoint]
        request.header('Accept-Language', 'de')
        if (jsonFormat) {
            request.header('X-Error-Format', 'json')
        }
        send(request, user: user, body: body)
    }

    /** Einkäufe der Gruppe als [id, Betrag, Kaufdatum], nach id sortiert. */
    private List gruppenEinkaeufe(User user, Long groupId) {
        json(send(get('/api/carts/carts-by-groupid/{id}', groupId), user: user))
                .collect { [it.id, it.amount, it.datePurchased] }.sort { it[0] }
    }

    private MockHttpServletResponse deleteCart(User user, Long cartId) {
        send(delete('/api/carts/delete/{id}', cartId), user: user)
    }

    /** Accept-Language de: die neu erzeugten Titel sind lokalisiert. */
    private MockHttpServletResponse updateSettlement(User user, Map body) {
        send(put('/api/carts/settlement-payment/update').header('Accept-Language', 'de'), user: user, body: body)
    }

    private MockHttpServletResponse deleteSettlement(User user, Long settlementId) {
        send(delete('/api/carts/settlement-payment/delete/{id}', settlementId), user: user)
    }

    /** Accept-Language de: Titel und Kategoriename der Ausgleichszahlung sind lokalisiert. */
    private MockHttpServletResponse addSettlement(User user, Map body) {
        send(post('/api/carts/settlement-payment/add').header('Accept-Language', 'de'), user: user, body: body)
    }

    /** GET /api/carts/export mit Query-Parametern; sprache null = ohne Accept-Language (Standard de). */
    private MockHttpServletResponse exportieren(User user, Map params, String sprache = null) {
        def request = get('/api/carts/export')
        params.each { key, value -> request.param(key as String, value as String) }
        if (sprache) {
            request.header('Accept-Language', sprache)
        }
        send(request, user: user)
    }
}
