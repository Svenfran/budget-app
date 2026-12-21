package com.github.svenfran.budgetapp.budgetappbackend.config;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.Arrays;
import java.util.Locale;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * Android-Teil der öffentlichen App-Konfiguration (DIV-152), Properties {@code app.android-update.*}; in Prod aus den
 * Railway-Variablen {@code APP_ANDROID_*}.
 *
 * <ul>
 *   <li>{@code enabled} – fehlend oder leer = aus, sonst {@code true}/{@code false} (Groß-/Kleinschreibung egal).
 *       Aus: alle übrigen Werte werden ignoriert, die App-Konfiguration enthält keinen Android-Block.</li>
 *   <li>{@code latest-version} – Version der neuesten veröffentlichten APK, nicht leer.</li>
 *   <li>{@code latest-version-code} / {@code min-supported-version-code} – Android-versionCodes, positive Ganzzahlen,
 *       min &lt;= latest.</li>
 *   <li>{@code download-url} – absolute HTTPS-URL ohne Benutzerdaten, deren Host in {@code allowed-download-hosts}
 *       (kommagetrennt, exakter Vergleich ohne Groß-/Kleinschreibung) steht.</li>
 * </ul>
 *
 * Ist die Konfiguration eingeschaltet, aber unvollständig oder ungültig, startet die Anwendung nicht
 * ({@link IllegalStateException} mit dem Property-Namen, ohne den Wert).
 */
@Component
public class AndroidUpdateProperties {

    private static final String PREFIX = "app.android-update.";

    private final boolean enabled;
    private final String latestVersion;
    private final int latestVersionCode;
    private final int minSupportedVersionCode;
    private final String downloadUrl;

    public AndroidUpdateProperties(@Value("${app.android-update.enabled:}") String enabled,
                                   @Value("${app.android-update.latest-version:}") String latestVersion,
                                   @Value("${app.android-update.latest-version-code:}") String latestVersionCode,
                                   @Value("${app.android-update.min-supported-version-code:}") String minSupportedVersionCode,
                                   @Value("${app.android-update.download-url:}") String downloadUrl,
                                   @Value("${app.android-update.allowed-download-hosts:}") String allowedDownloadHosts) {
        this.enabled = parseEnabled(enabled);
        if (!this.enabled) {
            this.latestVersion = null;
            this.latestVersionCode = 0;
            this.minSupportedVersionCode = 0;
            this.downloadUrl = null;
            return;
        }
        this.latestVersion = requireNotBlank("latest-version", latestVersion);
        this.latestVersionCode = parsePositiveInt("latest-version-code", latestVersionCode);
        this.minSupportedVersionCode = parsePositiveInt("min-supported-version-code", minSupportedVersionCode);
        if (this.minSupportedVersionCode > this.latestVersionCode) {
            throw invalid("min-supported-version-code", "must not be greater than " + PREFIX + "latest-version-code");
        }
        this.downloadUrl = validateDownloadUrl(downloadUrl, parseHosts(allowedDownloadHosts));
    }

    public boolean isEnabled() {
        return enabled;
    }

    public String getLatestVersion() {
        return latestVersion;
    }

    public int getLatestVersionCode() {
        return latestVersionCode;
    }

    public int getMinSupportedVersionCode() {
        return minSupportedVersionCode;
    }

    public String getDownloadUrl() {
        return downloadUrl;
    }

    private static boolean parseEnabled(String value) {
        String trimmed = value == null ? "" : value.trim();
        if (trimmed.isEmpty() || trimmed.equalsIgnoreCase("false")) {
            return false;
        }
        if (trimmed.equalsIgnoreCase("true")) {
            return true;
        }
        throw invalid("enabled", "must be true or false");
    }

    private static String requireNotBlank(String name, String value) {
        if (value == null || value.isBlank()) {
            throw invalid(name, "must not be empty");
        }
        return value.trim();
    }

    private static int parsePositiveInt(String name, String value) {
        int parsed;
        try {
            parsed = Integer.parseInt(requireNotBlank(name, value));
        } catch (NumberFormatException e) {
            throw invalid(name, "must be a positive integer");
        }
        if (parsed <= 0) {
            throw invalid(name, "must be a positive integer");
        }
        return parsed;
    }

    private static Set<String> parseHosts(String value) {
        if (value == null) {
            return Set.of();
        }
        return Arrays.stream(value.split(","))
                .map(String::trim)
                .filter(host -> !host.isEmpty())
                .map(host -> host.toLowerCase(Locale.ROOT))
                .collect(Collectors.toUnmodifiableSet());
    }

    private static String validateDownloadUrl(String value, Set<String> allowedHosts) {
        String trimmed = requireNotBlank("download-url", value);
        URI uri;
        try {
            uri = new URI(trimmed);
        } catch (URISyntaxException e) {
            throw invalid("download-url", "is not a valid URL");
        }
        if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getHost() == null) {
            throw invalid("download-url", "must be an absolute https URL");
        }
        if (uri.getRawUserInfo() != null) {
            throw invalid("download-url", "must not contain user info");
        }
        if (allowedHosts.isEmpty()) {
            throw invalid("allowed-download-hosts", "must not be empty while " + PREFIX + "enabled is true");
        }
        if (!allowedHosts.contains(uri.getHost().toLowerCase(Locale.ROOT))) {
            throw invalid("download-url", "host is not listed in " + PREFIX + "allowed-download-hosts");
        }
        return trimmed;
    }

    private static IllegalStateException invalid(String name, String reason) {
        return new IllegalStateException(PREFIX + name + " " + reason);
    }
}
