package com.github.svenfran.budgetapp.budgetappbackend.controller

import com.fasterxml.jackson.databind.ObjectMapper
import com.github.svenfran.budgetapp.budgetappbackend.entity.AuthSession
import com.github.svenfran.budgetapp.budgetappbackend.entity.User
import com.github.svenfran.budgetapp.budgetappbackend.repository.UserRepository
import com.github.svenfran.budgetapp.budgetappbackend.service.AuthSessionService
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.ApiRequests
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.IntegrationSpec
import org.slf4j.Logger
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.mock.web.MockHttpServletResponse
import org.springframework.security.crypto.password.PasswordEncoder

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put

/**
 * DIV-22: E-Mail ändern unabhängig von Groß-/Kleinschreibung und Leerzeichen.
 * DIV-121: der alte Reset-Endpunkt ist stillgelegt (410, ohne Wirkung); der neue Ablauf: PasswordResetControllerApiSpec.
 * Neues Passwort beim Wechsel unterliegt der Passwortregel (INVALID_PASSWORD); ein falsches altes Passwort bleibt X2.
 * Enthält auch Fälle des Fehlercode-Vertrags mit Legacy-Text-Pins (Liste: {@link CartControllerApiSpec}).
 */
class UserProfileControllerApiSpec extends IntegrationSpec implements ApiRequests {

    private static final Logger LOG = LoggerFactory.getLogger(UserProfileControllerApiSpec)

    @Autowired UserRepository userRepository
    @Autowired ObjectMapper objectMapper
    @Autowired AuthSessionService authSessionService
    @Autowired PasswordEncoder passwordEncoder

    def "E-Mail ändern auf eine nur in der Schreibweise abweichende fremde Adresse wird abgelehnt"() {
        given:
        def berta = fixtures.user(email: 'berta@example.de')
        def max = fixtures.user(email: 'max@example.de')
        LOG.info('Szenario: User {} max@example.de ändert auf Berta@Example.DE, vergeben an User {} berta@example.de',
                max.id, berta.id)

        when:
        def response = changeEmail(max, 'Berta@Example.DE')
        flushAndClear()
        LOG.info('Antwort: {}', response.contentAsString)

        then:
        response.status == 400
        // Frontend erkennt den Fall per Substring der gesendeten Adresse (userprofile.service.ts)
        response.contentAsString == 'User with email Berta@Example.DE already exists'
        def email = userRepository.findById(max.id).get().email
        email == 'max@example.de'
    }

    def "E-Mail ändern auf die eigene Adresse in anderer Schreibweise ist ein No-Op"() {
        given:
        def max = fixtures.user(email: 'max@example.de')
        LOG.info('Szenario: User {} max@example.de ändert auf \' MAX@Example.de \'', max.id)

        when:
        def response = changeEmail(max, ' MAX@Example.de ')
        flushAndClear()
        LOG.info('Antwort: userEmail {}', json(response).userEmail)

        then:
        response.status == 201
        json(response).userEmail == 'max@example.de'
        def email = userRepository.findById(max.id).get().email
        email == 'max@example.de'
    }

    def "E-Mail ändern speichert die neue Adresse normalisiert"() {
        given:
        def max = fixtures.user(email: 'max@example.de')
        LOG.info('Szenario: User {} max@example.de ändert auf \' Maximilian@Example.de\'', max.id)

        when:
        def response = changeEmail(max, ' Maximilian@Example.de')
        flushAndClear()
        LOG.info('Antwort: userEmail {}', json(response).userEmail)

        then:
        response.status == 201
        json(response).userEmail == 'maximilian@example.de'
        def email = userRepository.findById(max.id).get().email
        email == 'maximilian@example.de'
    }

    def "Alter Reset-Endpunkt (#fall) antwortet 410 ohne Body und ändert nichts (DIV-121, Regression)"() {
        given:
        def max = fixtures.user(email: 'max@example.de', password: passwordEncoder.encode('alt-passwort'))
        def sessionId = authSessionService.createSession(max, 'device-1').sessionId()
        flushAndClear()
        def hashVorher = userRepository.findById(max.id).orElseThrow().password
        LOG.info('Szenario: Nutzer {} mit Session {}; PUT /api/userprofile/password-reset ohne Anmeldung, {}', max.id,
                sessionId, fall)

        when:
        def request = put('/api/userprofile/password-reset').header('X-Error-Format', 'json')
        def response = body == null ? send(request) : send(request, body: body)
        flushAndClear()
        def hashNachher = userRepository.findById(max.id).orElseThrow().password
        def session = entityManager.find(AuthSession, sessionId)
        LOG.info('Antwort: {} "{}"; Passwort geändert {}, Session widerrufen {}', response.status,
                response.contentAsString, hashNachher != hashVorher, session.revokedAt != null)

        then:
        response.status == 410
        response.contentAsString == ''
        hashNachher == hashVorher
        session.revokedAt == null
        0 * emailSenderService.sendEmail(*_)

        where:
        fall                 | body
        'bekannte Adresse'   | [email: 'max@example.de']
        'unbekannte Adresse' | [email: 'niemand@example.de']
        'ohne Body'          | null
    }

    def "Nutzername eines anderen Nutzers ist erlaubt, IDs und Verknüpfungen bleiben (DIV-124)"() {
        given:
        def anna = fixtures.user()
        def ben = fixtures.user()
        def wg = fixtures.group(owner: ben, members: [anna])
        def einkauf = fixtures.cart(wg, user: anna, title: 'Einkauf')
        def annaId = anna.id
        def benId = ben.id
        def benName = ben.name
        def groupId = wg.group.id
        def cartId = einkauf.id
        flushAndClear()
        LOG.info('Szenario: Gruppe {}, Owner {} (\'{}\'), Mitglied {} mit Cart {} ändert den Namen auf \'{}\'',
                groupId, benId, benName, annaId, cartId, benName)

        when:
        def response = changeUserName(anna, benName)
        flushAndClear()
        def annaNachher = userRepository.findById(annaId).orElseThrow()
        def benNachher = userRepository.findById(benId).orElseThrow()
        def cartNutzerId = entityManager.createQuery('select c.user.id from Cart c where c.id = :id', Long)
                .setParameter('id', cartId).singleResult
        def mitgliederIds = entityManager.createQuery(
                'select m.id from Group g join g.members m where g.id = :id', Long).setParameter('id', groupId).resultList
        LOG.info('Antwort: {} userName \'{}\'; User {} \'{}\', User {} \'{}\', Cart {} von User {}, Mitglieder {}',
                response.status, json(response).userName, annaNachher.id, annaNachher.name, benNachher.id,
                benNachher.name, cartId, cartNutzerId, mitgliederIds)

        then:
        response.status == 201
        json(response).userName == benName
        json(response).id as Long == annaId
        annaNachher.name == benName
        benNachher.name == benName
        cartNutzerId == annaId
        mitgliederIds == [annaId]
    }

    def "Nutzername ändern speichert den Namen ohne umgebende Leerzeichen"() {
        given:
        def anna = fixtures.user()
        LOG.info('Szenario: User {} ändert den Namen auf \' Annika \'', anna.id)

        when:
        def response = changeUserName(anna, ' Annika ')
        flushAndClear()
        LOG.info('Antwort: userName \'{}\'', json(response).userName)

        then:
        response.status == 201
        json(response).userName == 'Annika'
        userRepository.findById(anna.id).get().name == 'Annika'
    }

    def "Nutzername ändern auf einen vergebenen Namen mit Leerzeichen am Ende speichert ihn ohne Leerzeichen (DIV-124)"() {
        given:
        def anna = fixtures.user()
        def ben = fixtures.user()
        LOG.info('Szenario: User {} ändert den Namen auf \'{} \' (vergeben an User {})', anna.id, ben.name, ben.id)

        when:
        def response = changeUserName(anna, ben.name + ' ')
        flushAndClear()
        LOG.info('Antwort: {} userName \'{}\'', response.status, json(response).userName)

        then:
        response.status == 201
        json(response).userName == ben.name
        userRepository.findById(anna.id).get().name == ben.name
    }

    def "Reservierter Nutzername: 400 'User name is not allowed'"() {
        given:
        def anna = fixtures.user()
        LOG.info('Szenario: User {} ändert den Namen auf DELETED', anna.id)

        when:
        def response = changeUserName(anna, 'DELETED')
        LOG.info('Antwort: {}', response.contentAsString)

        then:
        response.status == 400
        response.contentAsString == 'User name is not allowed'
    }

    def "Ungültige E-Mail: 400 exakt 'Invalid Email'"() {
        given:
        def anna = fixtures.user()
        LOG.info('Szenario: User {} ändert die E-Mail auf keine-mail', anna.id)

        when:
        def response = changeEmail(anna, 'keine-mail')
        LOG.info('Antwort: {}', response.contentAsString)

        then:
        response.status == 400
        // Frontend vergleicht exakt (=== in userprofile.service.ts)
        response.contentAsString == 'Invalid Email'
    }

    def "Falsches altes Passwort: 400 exakt 'Incorrect password'"() {
        given:
        def anna = fixtures.user()
        LOG.info('Szenario: User {} ändert das Passwort mit falschem altem Passwort', anna.id)

        when:
        def response = updatePassword(anna, 'falsch', 'neu')
        LOG.info('Antwort: {}', response.contentAsString)

        then:
        response.status == 400
        // Frontend vergleicht exakt (=== in userprofile.service.ts)
        response.contentAsString == 'Incorrect password'
    }

    def "Passwortwechsel mit ungültigem neuen Passwort, X-Error-Format #header: 400 #erwartet, nichts geändert (DIV-121)"() {
        given:
        def anna = fixtures.user(password: passwordEncoder.encode('alt-passwort'))
        def sessionId = authSessionService.createSession(anna, 'device-1').sessionId()
        flushAndClear()
        def hashVorher = userRepository.findById(anna.id).orElseThrow().password
        LOG.info('Szenario: User {} mit Session {} wechselt auf das Passwort "abcde"', anna.id, sessionId)

        when:
        def request = put('/api/userprofile/update-password')
        if (header) {
            request.header('X-Error-Format', header)
        }
        def response = send(request, user: anna, body: [userId: anna.id, oldPassword: 'alt-passwort', newPassword: 'abcde'])
        flushAndClear()
        LOG.info('Antwort: {} {}', response.status, response.contentAsString)

        then:
        response.status == 400
        header ? json(response).code == 'INVALID_PASSWORD' : response.contentAsString == 'Invalid password'
        userRepository.findById(anna.id).orElseThrow().password == hashVorher
        entityManager.find(AuthSession, sessionId).revokedAt == null

        where:
        header || erwartet
        null   || "'Invalid password' (Legacy)"
        'json' || 'INVALID_PASSWORD'
    }

    def "Passwortwechsel mit gültigem neuen Passwort: 201 (DIV-121, Regel erfüllt)"() {
        given:
        def anna = fixtures.user(password: passwordEncoder.encode('alt-passwort'))
        LOG.info('Szenario: User {} wechselt auf ein gültiges Passwort', anna.id)

        when:
        def response = updatePassword(anna, 'alt-passwort', 'neues-passwort')
        flushAndClear()
        LOG.info('Antwort: {}', response.status)

        then:
        response.status == 201
        passwordEncoder.matches('neues-passwort', userRepository.findById(anna.id).orElseThrow().password)
    }

    def "Mit X-Error-Format json: #fall -> #status mit Code #code und bisherigem Text"() {
        given:
        def anna = fixtures.user()
        def berta = fixtures.user(name: 'Berta', email: 'berta@example.de')
        def (request, body) = switch (fall) {
            case 'Name reserviert (M8)' -> [put('/api/userprofile/update-username'), [id: anna.id, userName: 'DELETED']]
            case 'E-Mail vergeben (M9)' -> [put('/api/userprofile/update-usermail'), [id: anna.id, userName: anna.name, userEmail: 'berta@example.de']]
            case 'ungültige E-Mail (X1)' -> [put('/api/userprofile/update-usermail'), [id: anna.id, userName: anna.name, userEmail: 'keine-mail']]
            default -> [put('/api/userprofile/update-password'), [userId: anna.id, oldPassword: 'falsch', newPassword: 'neu']]
        }
        def options = [user: anna, body: body]
        LOG.info('Szenario: User {} (angemeldet), User {} Berta berta@example.de; {}', anna.id, berta.id, fall)

        when:
        def response = send(options, request.header('X-Error-Format', 'json'))
        def antwort = json(response)
        LOG.info('Antwort: {} {} ({})', response.status, antwort, response.contentType)

        then:
        response.status == status
        response.contentType == 'application/json'
        antwort.code == code
        antwort.message == text
        !antwort.containsKey('details')

        where:
        fall                            || status | code                       | text
        'Name reserviert (M8)'          || 400    | 'USER_NAME_NOT_ALLOWED'    | 'User name is not allowed'
        'E-Mail vergeben (M9)'          || 400    | 'EMAIL_ALREADY_EXISTS'     | 'User with email berta@example.de already exists'
        'ungültige E-Mail (X1)'         || 400    | 'INVALID_EMAIL'            | 'Invalid Email'
        'falsches Passwort (X2)'        || 400    | 'INCORRECT_PASSWORD'       | 'Incorrect password'
    }

    private MockHttpServletResponse changeUserName(User angemeldet, String newName) {
        send(put('/api/userprofile/update-username'), user: angemeldet, body: [id: angemeldet.id, userName: newName])
    }

    private MockHttpServletResponse updatePassword(User angemeldet, String oldPassword, String newPassword) {
        send(put('/api/userprofile/update-password'), user: angemeldet,
                body: [userId: angemeldet.id, oldPassword: oldPassword, newPassword: newPassword])
    }

    private MockHttpServletResponse changeEmail(User angemeldet, String newEmail) {
        send(put('/api/userprofile/update-usermail'), user: angemeldet,
                body: [id: angemeldet.id, userName: angemeldet.name, userEmail: newEmail])
    }
}
