package com.github.svenfran.budgetapp.budgetappbackend.config

import org.springframework.boot.test.context.runner.ApplicationContextRunner
import org.springframework.boot.test.context.runner.ContextConsumer
import org.springframework.core.NestedExceptionUtils
import spock.lang.Specification

/**
 * Laden und Validieren der Android-Update-Konfiguration (DIV-152, AK2): Schalter, nichtleere Version, positive Codes
 * mit min <= latest, absolute HTTPS-URL ohne Benutzerdaten mit erlaubtem Host. Eingeschaltet und ungültig bricht den
 * Start ab (Entscheidung F1); der {@link ApplicationContextRunner}-Teil zeigt das mit echtem {@code @Value}-Binding
 * (Entscheidung F4). Die Auflösung der echten Profildateien prüft {@link AndroidUpdateProfilesSpec}.
 */
class AndroidUpdatePropertiesSpec extends Specification {

    static final String URL = 'https://example.org/download'

    def "Gültige Werte werden übernommen (Version #version)"() {
        when:
        def props = properties(latestVersion: version)

        then:
        props.enabled
        props.latestVersion == erwartet
        props.latestVersionCode == 11
        props.minSupportedVersionCode == 10
        props.downloadUrl == URL

        where:
        version        | erwartet
        '0.2.0'        | '0.2.0'
        ' 0.2.0 '      | '0.2.0'
        '1.2.3-beta'   | '1.2.3-beta'
    }

    def "Mindestversion gleich neuester Version ist erlaubt"() {
        when:
        def props = properties(latestVersionCode: '10', minSupportedVersionCode: '10')

        then:
        props.latestVersionCode == 10
        props.minSupportedVersionCode == 10
    }

    def "Schalter '#schalter' ergibt enabled=#erwartet"() {
        expect:
        properties(enabled: schalter).enabled == erwartet

        where:
        schalter  | erwartet
        null      | false
        ''        | false
        '  '      | false
        'false'   | false
        'False'   | false
        'true'    | true
        'TRUE'    | true
        ' true '  | true
    }

    def "Ungültiger Schalter '#schalter' wird abgelehnt"() {
        when:
        properties(enabled: schalter)

        then:
        def e = thrown(IllegalStateException)
        e.message.startsWith('app.android-update.enabled ')

        where:
        schalter << ['ture', '1', 'yes', 'on']
    }

    def "Ausgeschaltet wird nichts validiert, auch mit leeren Werten"() {
        when:
        def props = new AndroidUpdateProperties('false', '', '', '', '', '')

        then:
        !props.enabled
        props.latestVersion == null
        props.downloadUrl == null
    }

    def "Ungültige Konfiguration wird abgelehnt (#fall)"() {
        when:
        properties(overrides)

        then:
        def e = thrown(IllegalStateException)
        e.message.startsWith("app.android-update.${property} ")

        where:
        fall                          | overrides                                                       || property
        'Version fehlt'               | [latestVersion: null]                                           || 'latest-version'
        'Version leer'                | [latestVersion: '']                                             || 'latest-version'
        'Version nur Leerzeichen'     | [latestVersion: '   ']                                          || 'latest-version'
        'latest-Code leer'            | [latestVersionCode: '']                                         || 'latest-version-code'
        'latest-Code 0'               | [latestVersionCode: '0']                                        || 'latest-version-code'
        'latest-Code negativ'         | [latestVersionCode: '-1']                                       || 'latest-version-code'
        'latest-Code keine Zahl'      | [latestVersionCode: 'elf']                                      || 'latest-version-code'
        'latest-Code zu groß'         | [latestVersionCode: '2147483648']                               || 'latest-version-code'
        'min-Code leer'               | [minSupportedVersionCode: '']                                   || 'min-supported-version-code'
        'min-Code 0'                  | [minSupportedVersionCode: '0']                                  || 'min-supported-version-code'
        'min-Code keine Zahl'         | [minSupportedVersionCode: '1.5']                                || 'min-supported-version-code'
        'min größer latest'           | [latestVersionCode: '10', minSupportedVersionCode: '11']        || 'min-supported-version-code'
        'URL leer'                    | [downloadUrl: '']                                               || 'download-url'
        'URL http'                    | [downloadUrl: 'http://example.org/download']                    || 'download-url'
        'URL relativ'                 | [downloadUrl: '/download']                                      || 'download-url'
        'URL ohne Host'               | [downloadUrl: 'https:///download']                              || 'download-url'
        'URL kaputt'                  | [downloadUrl: 'https://exa mple.org/download']                  || 'download-url'
        'URL mit Benutzerdaten'       | [downloadUrl: 'https://user:pw@example.org/download']           || 'download-url'
        'Host nicht erlaubt'          | [downloadUrl: 'https://example.net/download']                   || 'download-url'
        'Subdomain nicht erlaubt'     | [downloadUrl: 'https://evil.example.org/download']              || 'download-url'
        'Allowlist leer'              | [allowedDownloadHosts: '']                                      || 'allowed-download-hosts'
        'Allowlist nur Kommas'        | [allowedDownloadHosts: ' , ']                                   || 'allowed-download-hosts'
    }

    def "Host-Vergleich ohne Rücksicht auf Groß-/Kleinschreibung, Allowlist mit mehreren Hosts"() {
        when:
        def props = properties(downloadUrl: 'https://Divvy.Example.ORG/download',
                allowedDownloadHosts: 'example.net, DIVVY.example.org')

        then:
        props.downloadUrl == 'https://Divvy.Example.ORG/download'
    }

    def "Mini-Context startet mit gültigen Properties"() {
        when:
        def ergebnis = starte(gueltigeProperties())

        then:
        ergebnis.failure == null
        ergebnis.enabled
        ergebnis.latestVersion == '0.2.0'
        ergebnis.latestVersionCode == 11
    }

    def "Mini-Context startet ausgeschaltet ohne weitere Properties"() {
        when:
        def ergebnis = starte(['app.android-update.enabled=false'])

        then:
        ergebnis.failure == null
        !ergebnis.enabled
    }

    def "Mini-Context startet nicht bei ungültiger Konfiguration (#fall)"() {
        when:
        def ergebnis = starte(gueltigeProperties() + aenderung)

        then:
        def ursache = NestedExceptionUtils.getRootCause(ergebnis.failure)
        ursache instanceof IllegalStateException
        ursache.message.startsWith("app.android-update.${property} ")

        where:
        fall              | aenderung                                              || property
        'min > latest'    | ['app.android-update.min-supported-version-code=12']   || 'min-supported-version-code'
        'Allowlist leer'  | ['app.android-update.allowed-download-hosts=']         || 'allowed-download-hosts'
        'Version leer'    | ['app.android-update.latest-version=']                 || 'latest-version'
    }

    private static AndroidUpdateProperties properties(Map overrides = [:]) {
        def werte = [enabled                : 'true',
                     latestVersion          : '0.2.0',
                     latestVersionCode      : '11',
                     minSupportedVersionCode: '10',
                     downloadUrl            : URL,
                     allowedDownloadHosts   : 'example.org'] + overrides
        new AndroidUpdateProperties(werte.enabled, werte.latestVersion, werte.latestVersionCode,
                werte.minSupportedVersionCode, werte.downloadUrl, werte.allowedDownloadHosts)
    }

    private static List<String> gueltigeProperties() {
        ['app.android-update.enabled=true',
         'app.android-update.latest-version=0.2.0',
         'app.android-update.latest-version-code=11',
         'app.android-update.min-supported-version-code=10',
         "app.android-update.download-url=${URL}".toString(),
         'app.android-update.allowed-download-hosts=example.org']
    }

    /** Startet einen Context nur mit {@link AndroidUpdateProperties}; Werte erst nach dem Lauf prüfen. */
    private static Map starte(List<String> propertyValues) {
        def ergebnis = [:]
        new ApplicationContextRunner()
                .withUserConfiguration(AndroidUpdateProperties)
                .withPropertyValues(propertyValues as String[])
                .run({ context ->
                    ergebnis.failure = context.startupFailure
                    if (context.startupFailure == null) {
                        def props = context.getBean(AndroidUpdateProperties)
                        ergebnis.enabled = props.enabled
                        ergebnis.latestVersion = props.latestVersion
                        ergebnis.latestVersionCode = props.latestVersionCode
                    }
                } as ContextConsumer)
        ergebnis
    }
}
