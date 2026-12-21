package com.github.svenfran.budgetapp.budgetappbackend.config

import org.springframework.boot.test.context.ConfigDataApplicationContextInitializer
import org.springframework.boot.test.context.runner.ApplicationContextRunner
import org.springframework.boot.test.context.runner.ContextConsumer
import org.springframework.core.NestedExceptionUtils
import spock.lang.Requires
import spock.lang.Specification

/**
 * Auflösung der Android-Update-Konfiguration aus den <b>echten</b> Dateien {@code application.properties} und
 * {@code application-prod.properties} (DIV-152, AK1/AK2): Prod liest jeden Wert aus seiner Railway-Variablen
 * {@code APP_ANDROID_*} und erbt keinen dev-Beispielwert; ohne Schalter ist Android aus; eingeschaltet bricht jede
 * fehlende Variable und die (bis zum Domain-Commit) leere Prod-Allowlist den Start ab.
 *
 * <p>Ein Mini-Context lädt die Dateien über {@link ConfigDataApplicationContextInitializer} und enthält nur
 * {@link AndroidUpdateProperties} – kein Web, keine DB, kein zweiter Spring-Test-Context.
 *
 * <p>Isolation: Jeder Prod-Fall setzt den Schalter und alle vier {@code APP_ANDROID_*} ausdrücklich per
 * {@code withPropertyValues} (leer = fehlt); diese Quelle hat Vorrang vor System-Properties und Umgebungsvariablen des
 * Rechners (belegt im Fall „gesetzte Variable“). Nur „Schalter nicht gesetzt“ hängt von der Umgebung ab und wird mit
 * {@code @Requires} übersprungen (sichtbar im Report), wenn {@code APP_ANDROID_UPDATE_ENABLED} gesetzt ist.
 *
 * <p>Prod-Testwerte unterscheiden sich bewusst von den dev-Beispielwerten ({@code 0.0.1}, Code {@code 1},
 * {@code example.org}), damit jede Übernahme auffällt.
 */
class AndroidUpdateProfilesSpec extends Specification {

    static final String PROD_URL = 'https://prod-test.example.net/download'
    static final String PROD_HOST_OVERRIDE = 'app.android-update.allowed-download-hosts=prod-test.example.net'

    static final Map<String, String> PROD_VARIABLEN = [
            APP_ANDROID_LATEST_VERSION            : '9.8.7',
            APP_ANDROID_LATEST_VERSION_CODE       : '42',
            APP_ANDROID_MIN_SUPPORTED_VERSION_CODE: '40',
            APP_ANDROID_DOWNLOAD_URL              : PROD_URL]

    static final List<String> ANDROID_KEYS = ['app.android-update.latest-version',
                                              'app.android-update.latest-version-code',
                                              'app.android-update.min-supported-version-code',
                                              'app.android-update.download-url',
                                              'app.android-update.allowed-download-hosts']

    @Requires({ System.getenv('APP_ANDROID_UPDATE_ENABLED') == null && System.getProperty('APP_ANDROID_UPDATE_ENABLED') == null })
    def "Prod ohne gesetzten Schalter ist aus"() {
        when:
        def ergebnis = starte(['spring.profiles.active=prod'] + variablen(leer: PROD_VARIABLEN.keySet()))

        then:
        ergebnis.failure == null
        !ergebnis.enabled
    }

    def "Prod mit leerem Schalter ist aus und übernimmt keine dev-Beispielwerte"() {
        when:
        def ergebnis = starte(['spring.profiles.active=prod', 'APP_ANDROID_UPDATE_ENABLED='] +
                variablen(leer: PROD_VARIABLEN.keySet()))

        then:
        ergebnis.failure == null
        !ergebnis.enabled
        ergebnis.aufgeloest.values().every { it == '' }
    }

    def "Prod eingeschaltet mit allen Variablen liefert genau deren Werte"() {
        when:
        def ergebnis = starte(['spring.profiles.active=prod', 'APP_ANDROID_UPDATE_ENABLED=true', PROD_HOST_OVERRIDE] +
                variablen())

        then:
        ergebnis.failure == null
        ergebnis.enabled
        ergebnis.latestVersion == '9.8.7'
        ergebnis.latestVersionCode == 42
        ergebnis.minSupportedVersionCode == 40
        ergebnis.downloadUrl == PROD_URL
    }

    def "Prod eingeschaltet ohne #variable startet nicht (Meldung nennt #property)"() {
        when:
        def ergebnis = starte(['spring.profiles.active=prod', 'APP_ANDROID_UPDATE_ENABLED=true', PROD_HOST_OVERRIDE] +
                variablen(leer: [variable]))

        then:
        def ursache = NestedExceptionUtils.getRootCause(ergebnis.failure)
        ursache instanceof IllegalStateException
        ursache.message.startsWith("app.android-update.${property} ")

        where:
        variable                                 || property
        'APP_ANDROID_LATEST_VERSION'             || 'latest-version'
        'APP_ANDROID_LATEST_VERSION_CODE'        || 'latest-version-code'
        'APP_ANDROID_MIN_SUPPORTED_VERSION_CODE' || 'min-supported-version-code'
        'APP_ANDROID_DOWNLOAD_URL'               || 'download-url'
    }

    def "Prod eingeschaltet ohne Allowlist-Eintrag startet nicht (Domain noch nicht freigegeben)"() {
        when:
        def ergebnis = starte(['spring.profiles.active=prod', 'APP_ANDROID_UPDATE_ENABLED=true'] + variablen())

        then:
        def ursache = NestedExceptionUtils.getRootCause(ergebnis.failure)
        ursache instanceof IllegalStateException
        ursache.message.startsWith('app.android-update.allowed-download-hosts ')
    }

    def "Prod mit ungültigem Schalter startet nicht"() {
        when:
        def ergebnis = starte(['spring.profiles.active=prod', 'APP_ANDROID_UPDATE_ENABLED=ture', PROD_HOST_OVERRIDE] +
                variablen())

        then:
        def ursache = NestedExceptionUtils.getRootCause(ergebnis.failure)
        ursache instanceof IllegalStateException
        ursache.message.startsWith('app.android-update.enabled ')
    }

    def "Testwerte haben Vorrang vor einer auf dem Rechner gesetzten Variable"() {
        when:
        def ergebnis = starte(['spring.profiles.active=prod', 'APP_ANDROID_UPDATE_ENABLED=true', PROD_HOST_OVERRIDE] +
                variablen(), ['APP_ANDROID_LATEST_VERSION=from-env'])

        then:
        ergebnis.systemProperty == 'from-env'
        ergebnis.failure == null
        ergebnis.latestVersion == '9.8.7'
    }

    def "Dev-Basis ohne Profil startet mit den dev-Beispielwerten"() {
        when:
        def ergebnis = starte([])

        then:
        ergebnis.failure == null
        ergebnis.enabled
        ergebnis.latestVersion == '0.0.1'
        ergebnis.latestVersionCode == 1
        ergebnis.minSupportedVersionCode == 1
        ergebnis.downloadUrl == 'https://example.org/download'
    }

    /** Alle vier Datenvariablen mit Prod-Testwerten, die in {@code leer} genannten als leerer String. */
    private static List<String> variablen(Map args = [:]) {
        Collection<String> leer = args.leer ?: []
        PROD_VARIABLEN.collect { name, wert -> "${name}=${name in leer ? '' : wert}".toString() }
    }

    /** Startet den Mini-Context mit den echten Properties-Dateien; Werte erst nach dem Lauf prüfen. */
    private static Map starte(List<String> propertyValues, List<String> systemProperties = []) {
        def ergebnis = [:]
        new ApplicationContextRunner()
                .withInitializer(new ConfigDataApplicationContextInitializer())
                .withUserConfiguration(AndroidUpdateProperties)
                .withPropertyValues(propertyValues as String[])
                .withSystemProperties(systemProperties as String[])
                .run({ context ->
                    ergebnis.failure = context.startupFailure
                    ergebnis.systemProperty = System.getProperty('APP_ANDROID_LATEST_VERSION')
                    if (context.startupFailure == null) {
                        ergebnis.aufgeloest = ANDROID_KEYS.collectEntries { [it, context.environment.getProperty(it)] }
                        def props = context.getBean(AndroidUpdateProperties)
                        ergebnis.enabled = props.enabled
                        ergebnis.latestVersion = props.latestVersion
                        ergebnis.latestVersionCode = props.latestVersionCode
                        ergebnis.minSupportedVersionCode = props.minSupportedVersionCode
                        ergebnis.downloadUrl = props.downloadUrl
                    }
                } as ContextConsumer)
        ergebnis
    }
}
