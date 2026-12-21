package com.github.svenfran.budgetapp.budgetappbackend.service;

import com.github.svenfran.budgetapp.budgetappbackend.config.AndroidUpdateProperties;
import com.github.svenfran.budgetapp.budgetappbackend.dto.AndroidAppConfigDto;
import com.github.svenfran.budgetapp.budgetappbackend.dto.AppConfigDto;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.info.BuildProperties;
import org.springframework.stereotype.Service;

/**
 * Öffentliche App-Konfiguration (DIV-152): Backend-Version aus {@code META-INF/build-info.properties}
 * ({@code build-info}-Goal im {@code pom.xml}) und die Android-Update-Werte aus {@link AndroidUpdateProperties}.
 * Kein Nutzer- oder Gruppenbezug, keine Datenbank.
 *
 * <p>Fehlt die Build-Info (nur bei Builds ohne Maven, z. B. IDE ohne Delegation), ist {@code backendVersion}
 * {@code null} und beim Start steht ein WARN im Log; die Anwendung startet trotzdem, weil an der Version keine
 * Entscheidung hängt. Das Prod-Image baut immer über Maven.
 */
@Service
public class AppConfigService {

    private static final Logger LOG = LoggerFactory.getLogger(AppConfigService.class);

    private final String backendVersion;
    private final AndroidUpdateProperties androidUpdateProperties;

    public AppConfigService(ObjectProvider<BuildProperties> buildProperties,
                            AndroidUpdateProperties androidUpdateProperties) {
        BuildProperties build = buildProperties.getIfAvailable();
        if (build == null) {
            LOG.warn("event=build_info_missing build-info missing, backendVersion will be null");
        }
        this.backendVersion = build == null ? null : build.getVersion();
        this.androidUpdateProperties = androidUpdateProperties;
    }

    public AppConfigDto getAppConfig() {
        return new AppConfigDto(backendVersion, android());
    }

    private AndroidAppConfigDto android() {
        if (!androidUpdateProperties.isEnabled()) {
            return null;
        }
        return new AndroidAppConfigDto(androidUpdateProperties.getLatestVersion(),
                androidUpdateProperties.getLatestVersionCode(),
                androidUpdateProperties.getMinSupportedVersionCode(),
                androidUpdateProperties.getDownloadUrl());
    }
}
