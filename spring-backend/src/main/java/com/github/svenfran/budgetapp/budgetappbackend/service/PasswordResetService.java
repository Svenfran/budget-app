package com.github.svenfran.budgetapp.budgetappbackend.service;

import com.github.svenfran.budgetapp.budgetappbackend.config.ClientIp;
import com.github.svenfran.budgetapp.budgetappbackend.dto.PasswordResetConfirmDto;
import com.github.svenfran.budgetapp.budgetappbackend.dto.PasswordResetDto;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.InvalidEmailException;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.InvalidPasswordException;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.InvalidPasswordResetCodeException;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.TooManyPasswordResetAttemptsException;
import com.github.svenfran.budgetapp.budgetappbackend.helper.LoginAttemptKeys;
import com.github.svenfran.budgetapp.budgetappbackend.service.auth.PasswordResetResult;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.validation.BindingResult;

/**
 * Zweistufiger Passwort-Reset (DIV-121). Bewusst <b>nicht</b> transaktional (wie {@link LoginService}): Die
 * Code-Transaktion in {@link PasswordResetCodeService} committet, bevor hier eine Ablehnung zur Exception wird –
 * so bleibt ein gezählter Fehlversuch erhalten, und die Bestätigungsmail geht erst nach dem Commit raus.
 *
 * <ul>
 *   <li>Rate-Limit ({@link PasswordResetRateLimiter}) nach der Formatprüfung: jeder Versuch zählt, auch für unbekannte
 *       Adressen; Überschreitung → {@link TooManyPasswordResetAttemptsException}.</li>
 *   <li>Anfordern: Antwort für bekannte, unbekannte und gelöschte Adressen gleich, auch wenn die Mail scheitert.</li>
 *   <li>Bestätigen: ungültige E-Mail bzw. Passwort zählen nicht als Versuch; jeder andere Fehler ist einheitlich
 *       {@link InvalidPasswordResetCodeException}, ein gesperrter Code {@link TooManyPasswordResetAttemptsException}.</li>
 *   <li>Logs nur mit Pseudonymen aus {@link LoginAttemptKeys}, nie Code, Passwort oder Klartext-E-Mail.</li>
 * </ul>
 */
@Service
public class PasswordResetService {

    private static final Logger LOG = LoggerFactory.getLogger(PasswordResetService.class);

    private final VerificationService verificationService;
    private final PasswordResetRateLimiter rateLimiter;
    private final PasswordResetCodeService codeService;
    private final LoginAttemptKeys keys;

    public PasswordResetService(VerificationService verificationService, PasswordResetRateLimiter rateLimiter,
                                PasswordResetCodeService codeService, LoginAttemptKeys keys) {
        this.verificationService = verificationService;
        this.rateLimiter = rateLimiter;
        this.codeService = codeService;
        this.keys = keys;
    }

    /** Schritt 1: Code anfordern. Ändert weder Passwort noch Sessions. */
    public void requestReset(PasswordResetDto dto, BindingResult bindingResult, ClientIp clientIp)
            throws InvalidEmailException, TooManyPasswordResetAttemptsException {
        verificationService.verifyEmailIsValid(bindingResult, "email");
        rateLimiter.acquireRequest(dto.getEmail(), clientIp);

        var result = codeService.issueCode(dto.getEmail());
        var account = keys.accountPseudonym(dto.getEmail());
        var ip = keys.ipPseudonym(clientIp.address());
        switch (result.outcome()) {
            case ISSUED -> LOG.info("event=password_reset_requested account={} ip={} known=true", account, ip);
            case UNKNOWN_ACCOUNT -> LOG.info("event=password_reset_requested account={} ip={} known=false", account, ip);
            case MAIL_FAILED -> LOG.warn("event=password_reset_mail_failed account={} ip={} error={}",
                    account, ip, result.mailError());
        }
    }

    /** Schritt 2: Code bestätigen und neues Passwort setzen; danach Bestätigungsmail (Fehler dabei nur geloggt). */
    public void confirmReset(PasswordResetConfirmDto dto, BindingResult bindingResult, ClientIp clientIp)
            throws InvalidEmailException, InvalidPasswordException, InvalidPasswordResetCodeException,
            TooManyPasswordResetAttemptsException {
        verificationService.verifyEmailIsValid(bindingResult, "email");
        verificationService.verifyNewPasswordIsValid(dto.getNewPassword());
        rateLimiter.acquireConfirm(dto.getEmail(), clientIp);

        var result = codeService.confirm(dto.getEmail(), dto.getCode(), dto.getNewPassword());
        var account = keys.accountPseudonym(dto.getEmail());
        var ip = keys.ipPseudonym(clientIp.address());

        if (result instanceof PasswordResetResult.Invalid invalid) {
            LOG.info("event=password_reset_code_invalid account={} ip={} reason={} attempts={}",
                    account, ip, invalid.reason(), invalid.failedAttempts());
            throw new InvalidPasswordResetCodeException();
        }
        if (result instanceof PasswordResetResult.Locked locked) {
            LOG.warn("event=password_reset_code_locked account={} ip={} attempts={} retryAfter={}",
                    account, ip, locked.failedAttempts(), locked.retryAfterSeconds());
            throw new TooManyPasswordResetAttemptsException(locked.retryAfterSeconds());
        }
        var success = (PasswordResetResult.Success) result;
        LOG.info("event=password_reset_completed account={} ip={} userId={}", account, ip, success.userId());
        try {
            codeService.sendPasswordChangedMail(success);
        } catch (Exception e) {
            // Der Reset ist bereits committet; ein Mailfehler darf den Nutzer nicht aussperren
            LOG.warn("event=password_reset_notification_failed account={} userId={} error={}",
                    account, success.userId(), e.getClass().getName());
        }
    }
}
