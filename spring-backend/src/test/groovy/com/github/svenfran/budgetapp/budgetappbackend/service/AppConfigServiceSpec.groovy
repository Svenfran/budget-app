package com.github.svenfran.budgetapp.budgetappbackend.service

import com.github.svenfran.budgetapp.budgetappbackend.config.AndroidUpdateProperties
import org.springframework.beans.factory.ObjectProvider
import org.springframework.boot.info.BuildProperties
import spock.lang.Specification

/**
 * Aufbau der öffentlichen App-Konfiguration (DIV-152): Backend-Version aus {@link BuildProperties}, Android-Block nur
 * bei eingeschalteter Konfiguration (sonst {@code null}, Entscheidung F5), fehlende Build-Info ergibt {@code null}
 * statt eines Startabbruchs.
 */
class AppConfigServiceSpec extends Specification {

    def "Eingeschaltet enthält die Antwort Build-Version und alle Android-Werte"() {
        given:
        def service = new AppConfigService(buildInfo('0.3.1'), eingeschaltet())

        when:
        def config = service.getAppConfig()

        then:
        config.backendVersion() == '0.3.1'
        config.android().latestVersion() == '0.2.0'
        config.android().latestVersionCode() == 11
        config.android().minSupportedVersionCode() == 10
        config.android().downloadUrl() == 'https://example.org/download'
    }

    def "Ausgeschaltet ist android null"() {
        given:
        def service = new AppConfigService(buildInfo('0.3.1'), new AndroidUpdateProperties('', '', '', '', '', ''))

        when:
        def config = service.getAppConfig()

        then:
        config.backendVersion() == '0.3.1'
        config.android() == null
    }

    def "Ohne Build-Info ist backendVersion null"() {
        given:
        def service = new AppConfigService(buildInfo(null), eingeschaltet())

        when:
        def config = service.getAppConfig()

        then:
        config.backendVersion() == null
        config.android() != null
    }

    private ObjectProvider<BuildProperties> buildInfo(String version) {
        def properties = new Properties()
        if (version != null) {
            properties.setProperty('version', version)
        }
        Stub(ObjectProvider) {
            getIfAvailable() >> (version == null ? null : new BuildProperties(properties))
        }
    }

    private static AndroidUpdateProperties eingeschaltet() {
        new AndroidUpdateProperties('true', '0.2.0', '11', '10', 'https://example.org/download', 'example.org')
    }
}
