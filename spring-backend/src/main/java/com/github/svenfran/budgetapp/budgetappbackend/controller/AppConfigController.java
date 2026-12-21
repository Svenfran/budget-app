package com.github.svenfran.budgetapp.budgetappbackend.controller;

import com.github.svenfran.budgetapp.budgetappbackend.dto.AppConfigDto;
import com.github.svenfran.budgetapp.budgetappbackend.service.AppConfigService;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Öffentliche App-Konfiguration (DIV-152): ohne Anmeldung abrufbar (nur GET, {@code SecurityConfiguration}).
 * {@code no-cache}: die App soll nach einem Release immer die aktuellen Werte sehen.
 */
@RestController
@RequestMapping("/api")
public class AppConfigController {

    private final AppConfigService appConfigService;

    public AppConfigController(AppConfigService appConfigService) {
        this.appConfigService = appConfigService;
    }

    @GetMapping("/app/config")
    public ResponseEntity<AppConfigDto> getAppConfig() {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noCache())
                .body(appConfigService.getAppConfig());
    }
}
