package com.github.svenfran.budgetapp.budgetappbackend.controller;

import com.github.svenfran.budgetapp.budgetappbackend.config.ClientIpResolver;
import com.github.svenfran.budgetapp.budgetappbackend.dto.PasswordResetConfirmDto;
import com.github.svenfran.budgetapp.budgetappbackend.dto.PasswordResetDto;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.InvalidEmailException;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.InvalidPasswordException;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.InvalidPasswordResetCodeException;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.TooManyPasswordResetAttemptsException;
import com.github.svenfran.budgetapp.budgetappbackend.service.PasswordResetService;
import org.springframework.http.ResponseEntity;
import org.springframework.validation.BindingResult;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import javax.servlet.http.HttpServletRequest;
import javax.validation.Valid;

/**
 * Zweistufiger Passwort-Reset (DIV-121), öffentlich unter {@code /api/auth/**}: erst Code per Mail anfordern, dann
 * Code und neues Passwort bestätigen.
 */
@RestController
@RequestMapping("/api/auth/password-reset")
public class PasswordResetController {

    private final PasswordResetService passwordResetService;

    private final ClientIpResolver clientIpResolver;

    public PasswordResetController(PasswordResetService passwordResetService, ClientIpResolver clientIpResolver) {
        this.passwordResetService = passwordResetService;
        this.clientIpResolver = clientIpResolver;
    }

    /** 202 für bekannte und unbekannte Adressen gleichermaßen (keine Enumeration). */
    @PostMapping("/request")
    public ResponseEntity<Void> request(@Valid @RequestBody PasswordResetDto dto, BindingResult bindingResult,
                                        HttpServletRequest httpRequest)
            throws InvalidEmailException, TooManyPasswordResetAttemptsException {
        passwordResetService.requestReset(dto, bindingResult, clientIpResolver.resolve(httpRequest));
        return ResponseEntity.accepted().build();
    }

    /** 204 bei Erfolg; das neue Passwort gilt sofort, alle Sessions des Nutzers sind widerrufen. */
    @PostMapping("/confirm")
    public ResponseEntity<Void> confirm(@Valid @RequestBody PasswordResetConfirmDto dto, BindingResult bindingResult,
                                        HttpServletRequest httpRequest)
            throws InvalidEmailException, InvalidPasswordException, InvalidPasswordResetCodeException,
            TooManyPasswordResetAttemptsException {
        passwordResetService.confirmReset(dto, bindingResult, clientIpResolver.resolve(httpRequest));
        return ResponseEntity.noContent().build();
    }
}
