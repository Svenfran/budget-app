package com.github.svenfran.budgetapp.budgetappbackend.controller

import com.fasterxml.jackson.databind.ObjectMapper
import com.github.svenfran.budgetapp.budgetappbackend.helper.DateUtils
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.ApiRequests
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.IntegrationSpec
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.TestData
import org.slf4j.Logger
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.beans.factory.annotation.Value
import org.springframework.boot.info.BuildProperties

import java.time.LocalDate

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post

/**
 * API-Spec der öffentlichen App-Konfiguration (DIV-152): GET /api/app/config.
 *
 * - Ohne Anmeldung, angemeldet und mit ungültigem/abgelaufenem Bearer-Token 200 mit derselben Antwort (AK1, AK4).
 * - JSON-Form: genau backendVersion und android (latestVersion, latestVersionCode, minSupportedVersionCode,
 *   downloadUrl); kein registration-Feld (AK5); Werte aus application-test.properties.
 * - Nur GET ist öffentlich: POST ohne Anmeldung 401, angemeldet 405 (bestehende Auth unverändert).
 * - Cache-Control: no-cache.
 * - Ungültige Konfiguration und ausgeschaltetes Android prüfen AndroidUpdatePropertiesSpec,
 *   AndroidUpdateProfilesSpec und AppConfigServiceSpec (kein zweiter Spring-Context, Entscheidung F4).
 */
class AppConfigControllerApiSpec extends IntegrationSpec implements ApiRequests {

    private static final Logger LOG = LoggerFactory.getLogger(AppConfigControllerApiSpec)

    @Autowired ObjectMapper objectMapper
    @Autowired BuildProperties buildProperties
    @Value('${secret_key}') String secretKey

    def "Ohne Anmeldung liefert GET die App-Konfiguration mit Build-Version und Android-Werten"() {
        given:
        def erwarteteVersion = buildProperties.version
        LOG.info('Szenario: anonymer Abruf, Build-Version {}, Android-Testwerte aus application-test.properties',
                erwarteteVersion)

        when:
        def response = send(appConfig())
        def body = json(response)
        LOG.info('Antwort: Felder {}, backendVersion {}, android {}, Cache-Control {}', body.keySet(),
                body.backendVersion, body.android, response.getHeader('Cache-Control'))

        then:
        response.status == 200
        response.getHeader('Cache-Control') == 'no-cache'
        body.keySet() == ['backendVersion', 'android'] as Set
        body.backendVersion == erwarteteVersion
        body.backendVersion ==~ /\d+\.\d+\.\d+/
        body.android == [latestVersion          : '2.3.4',
                         latestVersionCode      : 7,
                         minSupportedVersionCode: 5,
                         downloadUrl            : 'https://example.org/test/download']
    }

    def "Angemeldet liefert GET dieselbe Antwort"() {
        given:
        def ben = fixtures.user()
        def anonym = json(send(appConfig()))
        LOG.info('Szenario: Nutzer {} angemeldet, Vergleich mit der anonymen Antwort', ben.id)

        when:
        def response = send(appConfig(), user: ben)
        def body = json(response)
        LOG.info('Antwort: {} {}', response.status, body)

        then:
        response.status == 200
        body == anonym
    }

    def "Mit #fall Bearer-Token liefert GET 200 statt 401"() {
        given:
        def token = fall == 'abgelaufenem'
                ? TestData.jwt(secret: secretKey, expiration: DateUtils.toDate(LocalDate.of(2025, 1, 1)))
                : 'kein.gueltiger.token'
        LOG.info('Szenario: Abruf mit {} Bearer-Token (für keinen bestehenden Nutzer)', fall)

        when:
        def response = send(appConfig().header('Authorization', "Bearer ${token}").header('DeviceId', 'device-1'))
        def body = json(response)
        LOG.info('Antwort: {}, backendVersion {}, android vorhanden {}', response.status, body.backendVersion,
                body.android != null)

        then:
        response.status == 200
        body.android.latestVersionCode == 7

        where:
        fall << ['abgelaufenem', 'ungültigem']
    }

    def "POST ohne Anmeldung liefert 401, nur GET ist öffentlich"() {
        given:
        LOG.info('Szenario: anonymer POST auf die App-Konfiguration')

        expect:
        send(post('/api/app/config')).status == 401
    }

    def "POST angemeldet liefert 405, es gibt keinen Schreibpfad"() {
        given:
        def ben = fixtures.user()
        LOG.info('Szenario: Nutzer {} angemeldet, POST auf die App-Konfiguration', ben.id)

        expect:
        send(post('/api/app/config'), user: ben).status == 405
    }

    private static appConfig() {
        get('/api/app/config')
    }
}
