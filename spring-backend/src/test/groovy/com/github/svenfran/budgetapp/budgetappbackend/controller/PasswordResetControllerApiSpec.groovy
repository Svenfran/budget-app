package com.github.svenfran.budgetapp.budgetappbackend.controller

import ch.qos.logback.classic.Level
import ch.qos.logback.classic.Logger as LogbackLogger
import ch.qos.logback.classic.spi.ILoggingEvent
import ch.qos.logback.core.read.ListAppender
import com.fasterxml.jackson.databind.ObjectMapper
import com.github.svenfran.budgetapp.budgetappbackend.helper.PasswordResetCodeHasher
import com.github.svenfran.budgetapp.budgetappbackend.repository.UserRepository
import com.github.svenfran.budgetapp.budgetappbackend.service.JwtService
import com.github.svenfran.budgetapp.budgetappbackend.service.UserProfileService
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.ApiRequests
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.IntegrationSpec
import org.slf4j.Logger
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.mock.web.MockHttpServletRequest
import org.springframework.mock.web.MockHttpServletResponse
import org.springframework.security.core.context.SecurityContextHolder
import org.springframework.security.crypto.password.PasswordEncoder
import org.springframework.test.web.servlet.request.RequestPostProcessor

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post

/**
 * Zweistufiger Passwort-Reset über die API (DIV-121): öffentlich ohne Anmeldung; Anfordern antwortet für bekannte,
 * unbekannte und gelöschte Adressen gleich (AC4); Bestätigen setzt das Passwort und beendet alle Sessions (AC2);
 * Fehlerfälle mit Fehlercode bzw. Legacy-Text (DIV-108, Liste: {@link CartControllerApiSpec}); Code-Sperre 429 mit
 * Retry-After (D-002); Stundenlimit für Anfordern und Bestätigen mit 429 (AC5), für unbekannte Adressen gleich (AC4);
 * weder Code noch Passwort noch E-Mail im Log (AC6).
 * Rollback-Spec: Service und Requests teilen die Test-Transaktion (Commit-Verhalten:
 * PasswordResetServiceCommitIntegrationSpec). Den Code liest der Test aus der gemockten Mail.
 */
class PasswordResetControllerApiSpec extends IntegrationSpec implements ApiRequests {

    private static final Logger LOG = LoggerFactory.getLogger(PasswordResetControllerApiSpec)

    static final String DEVICE = 'device-1'
    static final String NEU = 'neues-passwort-div121'

    @Autowired ObjectMapper objectMapper
    @Autowired UserRepository userRepository
    @Autowired UserProfileService userProfileService
    @Autowired PasswordEncoder passwordEncoder

    /** Gesendete Mails [empfaenger, body, betreff] in Reihenfolge. */
    List<List<String>> mails = []

    def setup() {
        emailSenderService.sendEmail(*_) >> { String to, String body, String subject -> mails << [to, body, subject] }
    }

    def "Anfordern für bekannte, unbekannte und gelöschte Adresse: gleicher Status, Body und Header (AC4)"() {
        given:
        def max = fixtures.user(email: 'max@example.de')
        def geloescht = fixtures.user(email: 'weg@example.de')
        loginAs(geloescht)
        userProfileService.deleteUserProfile(geloescht.id)
        SecurityContextHolder.clearContext()
        flushAndClear()
        LOG.info('Szenario: Nutzer {} (max@example.de), gelöschter Nutzer {}; Anforderungen für max, niemand, Ersatzadresse',
                max.id, geloescht.id)

        when:
        def bekannt = anfordern('max@example.de')
        def unbekannt = anfordern('niemand@example.de')
        def ersatz = anfordern("deleted_${geloescht.id}@example.com".toString())
        LOG.info('Antworten: {} / {} / {}; Mails an {}', bekannt.status, unbekannt.status, ersatz.status, mails*.get(0))

        then:
        [bekannt, unbekannt, ersatz]*.status == [202, 202, 202]
        [bekannt, unbekannt, ersatz]*.contentAsString == ['', '', '']
        kopfzeilen(unbekannt) == kopfzeilen(bekannt)
        kopfzeilen(ersatz) == kopfzeilen(bekannt)
        mails*.get(0) == ['max@example.de']
    }

    def "Ungültige E-Mail beim #schritt: 400 #erwartet"() {
        given:
        LOG.info('Szenario: {} mit ungültiger Adresse, X-Error-Format {}', schritt, header)

        when:
        def request = post("/api/auth/password-reset/${pfad}")
        if (header) {
            request.header('X-Error-Format', header)
        }
        def response = send(request, body: body)
        LOG.info('Antwort: {} {}', response.status, response.contentAsString)

        then:
        response.status == 400
        header ? json(response).code == 'INVALID_EMAIL' : response.contentAsString == 'Invalid Email'
        mails.empty

        where:
        schritt      | pfad      | header | body                                                       || erwartet
        'Anfordern'  | 'request' | null   | [email: 'keine-adresse']                                   || "'Invalid Email' (Legacy)"
        'Anfordern'  | 'request' | 'json' | [email: 'keine-adresse']                                   || 'INVALID_EMAIL'
        'Bestätigen' | 'confirm' | null   | [email: 'keine-adresse', code: '123456', newPassword: NEU] || "'Invalid Email' (Legacy)"
        'Bestätigen' | 'confirm' | 'json' | [email: 'keine-adresse', code: '123456', newPassword: NEU] || 'INVALID_EMAIL'
    }

    def "Bestätigen mit gültigem Code: 204, Login mit neuem Passwort, alter Bearer und Refresh Token abgelehnt (AC2)"() {
        given:
        def max = fixtures.user(email: 'max@example.de', password: passwordEncoder.encode('alt-passwort'))
        def alteSession = json(login('max@example.de', 'alt-passwort'))
        def code = codeAnfordern('max@example.de')
        LOG.info('Szenario: Nutzer {} angemeldet auf {}, Code angefordert', max.id, DEVICE)

        when:
        def response = bestaetigen('max@example.de', code, NEU)
        def alterBearer = send(get('/api/groups/sidenav').header('Authorization', JwtService.BEARER_PREFIX + alteSession.token)
                .header('deviceId', DEVICE))
        def alterRefresh = send(post('/api/auth/refresh'), body: [refreshToken: alteSession.refreshToken, deviceId: DEVICE])
        def mitAltem = login('max@example.de', 'alt-passwort')
        def mitNeuem = login('max@example.de', NEU)
        LOG.info('Antwort {}; alter Bearer {}, alter Refresh {}, Login alt {}, Login neu {}', response.status,
                alterBearer.status, alterRefresh.status, mitAltem.status, mitNeuem.status)

        then:
        response.status == 204
        response.contentAsString == ''
        alterBearer.status == 401
        alterRefresh.status == 401
        mitAltem.status == 403
        mitNeuem.status == 200
    }

    def "Falscher Code mit X-Error-Format #header: 400 #erwartet, Passwort unverändert"() {
        given:
        def max = fixtures.user(email: 'max@example.de', password: passwordEncoder.encode('alt-passwort'))
        def code = codeAnfordern('max@example.de')
        LOG.info('Szenario: Nutzer {} bestätigt mit falschem Code', max.id)

        when:
        def response = bestaetigen('max@example.de', anderer(code), NEU, header)
        LOG.info('Antwort: {} {}', response.status, response.contentAsString)

        then:
        response.status == 400
        header ? json(response).code == 'PASSWORD_RESET_CODE_INVALID' : response.contentAsString == 'Invalid or expired password reset code'
        login('max@example.de', 'alt-passwort').status == 200

        where:
        header || erwartet
        null   || "'Invalid or expired password reset code' (Legacy, P1)"
        'json' || 'PASSWORD_RESET_CODE_INVALID (P1)'
    }

    def "Unbekannte Adresse und fehlendes Code-Feld: 400 PASSWORD_RESET_CODE_INVALID wie ein falscher Code"() {
        given:
        fixtures.user(email: 'max@example.de')
        codeAnfordern('max@example.de')
        LOG.info('Szenario: Bestätigung für unbekannte Adresse bzw. ohne Code-Feld')

        when:
        def unbekannt = bestaetigen('niemand@example.de', '123456', NEU, 'json')
        def ohneCode = send(post('/api/auth/password-reset/confirm').header('X-Error-Format', 'json'),
                body: [email: 'max@example.de', newPassword: NEU])
        LOG.info('Antworten: {} {} / {} {}', unbekannt.status, unbekannt.contentAsString, ohneCode.status, ohneCode.contentAsString)

        then:
        [unbekannt, ohneCode]*.status == [400, 400]
        json(unbekannt).code == 'PASSWORD_RESET_CODE_INVALID'
        json(ohneCode).code == 'PASSWORD_RESET_CODE_INVALID'
    }

    def "Neues Passwort ungültig (#fall): 400 INVALID_PASSWORD, zählt nicht als Fehlversuch"() {
        given:
        def max = fixtures.user(email: 'max@example.de', password: passwordEncoder.encode('alt-passwort'))
        def code = codeAnfordern('max@example.de')
        LOG.info('Szenario: Nutzer {}; 5 Bestätigungen mit ungültigem Passwort ({}), danach gültig', max.id, fall)

        when:
        def ungueltig = (1..5).collect { bestaetigen('max@example.de', code, passwort, header) }
        def danach = bestaetigen('max@example.de', code, NEU)
        LOG.info('Antworten: {} {}; danach {}', ungueltig*.status, ungueltig[0].contentAsString, danach.status)

        then:
        ungueltig*.status == [400] * 5
        header ? json(ungueltig[0]).code == 'INVALID_PASSWORD' : ungueltig[0].contentAsString == 'Invalid password'
        danach.status == 204

        where:
        fall              | passwort   | header
        'zu kurz'         | 'abcde'    | 'json'
        'mit Leerzeichen' | 'abc defg' | null
    }

    def "Code nach 5 Fehlversuchen gesperrt, X-Error-Format #header: 429, Retry-After, #erwartet (D-002, P2)"() {
        given:
        def max = fixtures.user(email: 'max@example.de', password: passwordEncoder.encode('alt-passwort'))
        def code = codeAnfordern('max@example.de')
        LOG.info('Szenario: Nutzer {}; 5 falsche Codes, dann der richtige', max.id)

        when:
        def fehlversuche = (1..5).collect { bestaetigen('max@example.de', anderer(code), NEU) }
        def gesperrt = bestaetigen('max@example.de', code, NEU, header)
        LOG.info('Fehlversuche {}; richtiger Code -> {} {}, Retry-After {}', fehlversuche*.status, gesperrt.status,
                gesperrt.contentAsString, gesperrt.getHeader('Retry-After'))

        then:
        fehlversuche*.status == [400] * 5
        gesperrt.status == 429
        gesperrt.getHeader('Retry-After') == '900'
        header ? json(gesperrt).code == 'TOO_MANY_PASSWORD_RESET_ATTEMPTS' : gesperrt.contentAsString == 'Too many password reset attempts'
        login('max@example.de', 'alt-passwort').status == 200

        where:
        header || erwartet
        null   || "'Too many password reset attempts' (Legacy)"
        'json' || 'TOO_MANY_PASSWORD_RESET_ATTEMPTS'
    }

    def "Vierte Anforderung je Stunde für #fall, X-Error-Format #header: 429 mit Retry-After (AC4/AC5, P2)"() {
        given:
        fixtures.user(email: 'max@example.de')
        LOG.info('Szenario: 4 Anforderungen für {} ({}) aus verschiedenen IPs', adresse, fall)

        when:
        def ersteDrei = (1..3).collect { anfordern(adresse, "198.51.100.${130 + it}".toString()) }
        def request = mitIp(post('/api/auth/password-reset/request'), '198.51.100.139')
        if (header) {
            request.header('X-Error-Format', header)
        }
        def vierte = send(request, body: [email: adresse])
        LOG.info('Antworten {}; vierte -> {} {}, Retry-After {}', ersteDrei*.status, vierte.status,
                vierte.contentAsString, vierte.getHeader('Retry-After'))

        then:
        ersteDrei*.status == [202, 202, 202]
        vierte.status == 429
        vierte.getHeader('Retry-After') == '3600'
        header ? json(vierte).code == 'TOO_MANY_PASSWORD_RESET_ATTEMPTS' : vierte.contentAsString == 'Too many password reset attempts'

        where:
        fall                 | adresse              | header
        'bekannte Adresse'   | 'max@example.de'     | null
        'bekannte Adresse'   | 'max@example.de'     | 'json'
        'unbekannte Adresse' | 'niemand@example.de' | 'json'
    }

    def "Elfte Bestätigung je Stunde für #fall: 429 mit Retry-After (AC5)"() {
        given:
        fixtures.user(email: 'max@example.de', password: passwordEncoder.encode('alt-passwort'))
        def code = codeAnfordern('max@example.de')
        LOG.info('Szenario: 11 Bestätigungen mit ungültigen Codes für {} ({}), Code nie gesperrt', adresse, fall)

        when:
        // formal ungültige Codes für niemand, für max wechselnd falsch und mit neuem Code (die Code-Sperre soll nicht greifen)
        def antworten = (1..11).collect { i ->
            if (adresse == 'max@example.de' && i % 5 == 0) {
                code = codeAnfordern('max@example.de')
            }
            bestaetigen(adresse, anderer(code), NEU, 'json', '198.51.100.150')
        }
        LOG.info('Antworten {}; letzte {} {}, Retry-After {}', antworten*.status, antworten.last().status,
                antworten.last().contentAsString, antworten.last().getHeader('Retry-After'))

        then:
        antworten.take(10)*.status == [400] * 10
        antworten.last().status == 429
        json(antworten.last()).code == 'TOO_MANY_PASSWORD_RESET_ATTEMPTS'
        antworten.last().getHeader('Retry-After') == '3600'

        where:
        fall                 | adresse
        'bekannte Adresse'   | 'max@example.de'
        'unbekannte Adresse' | 'niemand@example.de'
    }

    def "Kein Produktions-Log (auch DEBUG) enthält Code, Passwort, E-Mail oder IP; der Test-Logger maskiert den Code (AC6)"() {
        given:
        fixtures.user(email: 'max@example.de', password: passwordEncoder.encode('alt-passwort'))
        def ip = '198.51.100.121'
        def appender = new ListAppender<ILoggingEvent>()
        def root = LoggerFactory.getLogger(Logger.ROOT_LOGGER_NAME) as LogbackLogger
        def app = LoggerFactory.getLogger('com.github.svenfran.budgetapp.budgetappbackend') as LogbackLogger
        def appLevel = app.level
        LOG.info('Szenario: Anforderung max und niemand, falscher Code, ungültiges Passwort, richtiger Code; App-Logger auf DEBUG')

        when:
        String code = null
        List<Integer> statusse
        appender.start()
        root.addAppender(appender)
        app.level = Level.DEBUG
        try {
            statusse = [anfordern('max@example.de', ip).status, anfordern('niemand@example.de', ip).status]
            code = codeAusMail()
            statusse << bestaetigen('max@example.de', anderer(code), NEU, 'json', ip).status
            statusse << bestaetigen('max@example.de', code, 'kurz5', 'json', ip).status
            statusse << bestaetigen('max@example.de', code, NEU, 'json', ip).status
        } finally {
            app.level = appLevel
            root.detachAppender(appender)
        }
        def produktion = appender.list.findAll { !it.loggerName.endsWith('Spec') && !it.loggerName.contains('.testsupport.') }
        def zeilen = produktion.collect { [it.loggerName, it.formattedMessage, it.throwableProxy?.message].join(' ') }
        def geheimnisse = [code, anderer(code), NEU, 'kurz5', 'max@example.de', 'niemand@example.de', ip]
        def treffer = zeilen.findAll { zeile -> geheimnisse.any { zeile.contains(it) } }
        def ereignisse = produktion*.formattedMessage.findAll { it.startsWith('event=password_reset') }
        def requestBodies = appender.list.findAll { it.loggerName.endsWith('PasswordResetControllerApiSpec') && it.formattedMessage.startsWith('Request-Body') }*.formattedMessage
        def responseBodies = appender.list.findAll { it.loggerName.endsWith('PasswordResetControllerApiSpec') && it.formattedMessage.startsWith('Response-Body') }*.formattedMessage
        LOG.info('Antworten {}; {} Produktions-Zeilen, Treffer {}, Ereignisse {}', statusse, zeilen.size(), treffer, ereignisse)

        then:
        statusse == [202, 202, 400, 400, 204]
        treffer == []
        ereignisse.count { it ==~ /event=password_reset_requested account=[0-9a-f]{16} ip=[0-9a-f]{16} known=(true|false)/ } == 2
        ereignisse.any { it ==~ /event=password_reset_code_invalid account=[0-9a-f]{16} ip=[0-9a-f]{16} reason=WRONG_CODE attempts=1/ }
        ereignisse.any { it ==~ /event=password_reset_completed account=[0-9a-f]{16} ip=[0-9a-f]{16} userId=\d+/ }
        requestBodies.findAll { it.contains('"code"') }.every { it.contains('"code":"***"') && !it.contains(code) }
        requestBodies.count { it.contains('"code":"***"') } == 3
        responseBodies.any { it.contains('"code":"PASSWORD_RESET_CODE_INVALID"') }
    }

    private MockHttpServletResponse anfordern(String email, String ip = null) {
        send(mitIp(post('/api/auth/password-reset/request'), ip), body: [email: email])
    }

    /** Fordert einen Code an und liefert ihn aus der gemockten Mail. */
    private String codeAnfordern(String email) {
        assert anfordern(email).status == 202
        codeAusMail()
    }

    private String codeAusMail() {
        def treffer = mails.last()[1] =~ /<b>(\d{6})<\/b>/
        assert treffer.find()
        treffer.group(1)
    }

    private MockHttpServletResponse bestaetigen(String email, String code, String neuesPasswort, String header = null,
                                                String ip = null) {
        def request = mitIp(post('/api/auth/password-reset/confirm'), ip)
        if (header) {
            request.header('X-Error-Format', header)
        }
        send(request, body: [email: email, code: code, newPassword: neuesPasswort])
    }

    private MockHttpServletResponse login(String email, String passwort) {
        send(post('/api/auth/authenticate'), body: [email: email, password: passwort, deviceId: DEVICE])
    }

    private static mitIp(request, String ip) {
        ip ? request.with({ MockHttpServletRequest r -> r.remoteAddr = ip; r } as RequestPostProcessor) : request
    }

    private static String anderer(String code) {
        PasswordResetCodeHasher.format((Integer.parseInt(code) + 1) % 1_000_000)
    }

    private static Map<String, List<String>> kopfzeilen(MockHttpServletResponse response) {
        response.headerNames.collectEntries { [it, response.getHeaders(it)] }
    }
}
