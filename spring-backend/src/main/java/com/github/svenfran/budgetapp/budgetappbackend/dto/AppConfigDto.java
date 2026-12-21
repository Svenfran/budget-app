package com.github.svenfran.budgetapp.budgetappbackend.dto;

/**
 * Öffentliche App-Konfiguration (DIV-152), {@code GET /api/app/config}. {@code backendVersion} stammt aus dem Build
 * ({@code null} nur bei Builds ohne Maven); {@code android} ist {@code null}, solange die Android-Update-Konfiguration
 * ausgeschaltet ist (das Feld steht dann trotzdem im JSON).
 */
public record AppConfigDto(String backendVersion, AndroidAppConfigDto android) {
}
