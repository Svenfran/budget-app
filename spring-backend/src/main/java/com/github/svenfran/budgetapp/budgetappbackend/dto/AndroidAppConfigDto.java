package com.github.svenfran.budgetapp.budgetappbackend.dto;

/**
 * Android-Teil der App-Konfiguration (DIV-152): neueste veröffentlichte APK ({@code latestVersion},
 * {@code latestVersionCode}), kleinster noch unterstützter versionCode und die Download-Seite der Website.
 */
public record AndroidAppConfigDto(String latestVersion, int latestVersionCode, int minSupportedVersionCode,
                                  String downloadUrl) {
}
