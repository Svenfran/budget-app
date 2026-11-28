package com.github.svenfran.budgetapp.budgetappbackend.service

import com.github.svenfran.budgetapp.budgetappbackend.config.ClientIp
import com.github.svenfran.budgetapp.budgetappbackend.dto.PasswordResetConfirmDto
import com.github.svenfran.budgetapp.budgetappbackend.dto.PasswordResetDto
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.InvalidEmailException
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.InvalidPasswordException
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.InvalidPasswordResetCodeException
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.TooManyPasswordResetAttemptsException
import com.github.svenfran.budgetapp.budgetappbackend.helper.LoginAttemptKeys
import com.github.svenfran.budgetapp.budgetappbackend.repository.UserRepository
import com.github.svenfran.budgetapp.budgetappbackend.service.PasswordResetCodeService.IssueOutcome
import com.github.svenfran.budgetapp.budgetappbackend.service.PasswordResetCodeService.IssueResult
import com.github.svenfran.budgetapp.budgetappbackend.service.auth.PasswordResetResult
import org.springframework.security.crypto.password.PasswordEncoder
import org.springframework.validation.BeanPropertyBindingResult
import spock.lang.Specification

/**
 * Reihenfolge in der Reset-Fassade (DIV-121): Formatfehler und ungültiges Passwort zählen nicht gegen das Rate-Limit,
 * eine Abweisung des Rate-Limits erreicht den Code-Service nicht, und die Ergebnisse des Code-Services werden zu den
 * richtigen Exceptions – die Code-Sperre unabhängig vom Modus des Rate-Limits.
 */
class PasswordResetServiceSpec extends Specification {

    static final String EMAIL = 'max@example.de'
    static final ClientIp CLIENT = new ClientIp('203.0.113.7', ClientIp.Source.HEADER)

    def rateLimiter = Mock(PasswordResetRateLimiter)
    def codeService = Mock(PasswordResetCodeService)
    def service = new PasswordResetService(new VerificationService(Mock(PasswordEncoder), Mock(UserRepository)),
            rateLimiter, codeService, new LoginAttemptKeys('cGFzc3dvcmQtcmVzZXQtc2VydmljZS1zcGVjLWR1bW15'))

    def "Anfordern: erst Rate-Limit, dann Code ausstellen"() {
        when:
        service.requestReset(new PasswordResetDto(EMAIL), ok(new PasswordResetDto(EMAIL)), CLIENT)

        then:
        1 * rateLimiter.acquireRequest(EMAIL, CLIENT)

        then:
        1 * codeService.issueCode(EMAIL) >> new IssueResult(IssueOutcome.ISSUED, null)
    }

    def "Anfordern über dem Limit: 429, kein Code"() {
        when:
        service.requestReset(new PasswordResetDto(EMAIL), ok(new PasswordResetDto(EMAIL)), CLIENT)

        then:
        1 * rateLimiter.acquireRequest(EMAIL, CLIENT) >> { throw new TooManyPasswordResetAttemptsException(1200) }
        0 * codeService._
        thrown(TooManyPasswordResetAttemptsException)
    }

    def "Anfordern mit ungültiger E-Mail: 400, zählt nicht"() {
        given:
        def dto = new PasswordResetDto('keine-adresse')

        when:
        service.requestReset(dto, emailFehler(dto), CLIENT)

        then:
        thrown(InvalidEmailException)
        0 * rateLimiter._
        0 * codeService._
    }

    def "Bestätigen mit ungültigem neuen Passwort: 400, zählt nicht"() {
        given:
        def dto = new PasswordResetConfirmDto(EMAIL, '123456', 'kurz')

        when:
        service.confirmReset(dto, ok(dto), CLIENT)

        then:
        thrown(InvalidPasswordException)
        0 * rateLimiter._
        0 * codeService._
    }

    def "Bestätigen über dem Limit: 429, Code wird nicht geprüft"() {
        given:
        def dto = new PasswordResetConfirmDto(EMAIL, '123456', 'neues-passwort')

        when:
        service.confirmReset(dto, ok(dto), CLIENT)

        then:
        1 * rateLimiter.acquireConfirm(EMAIL, CLIENT) >> { throw new TooManyPasswordResetAttemptsException(60) }
        0 * codeService._
        thrown(TooManyPasswordResetAttemptsException)
    }

    def "Ergebnis #ergebnis.class.simpleName wird zu #exception.simpleName (auch wenn das Rate-Limit nichts abweist)"() {
        given:
        def dto = new PasswordResetConfirmDto(EMAIL, '123456', 'neues-passwort')

        when:
        Exception e = null
        try {
            service.confirmReset(dto, ok(dto), CLIENT)
        } catch (Exception ex) {
            e = ex
        }

        then:
        1 * rateLimiter.acquireConfirm(EMAIL, CLIENT)
        1 * codeService.confirm(EMAIL, '123456', 'neues-passwort') >> ergebnis
        0 * codeService.sendPasswordChangedMail(_)
        e.class == exception
        !(e instanceof TooManyPasswordResetAttemptsException) || e.retryAfterSeconds == 420

        where:
        ergebnis                                                                  || exception
        new PasswordResetResult.Invalid(PasswordResetResult.Reason.WRONG_CODE, 1) || InvalidPasswordResetCodeException
        new PasswordResetResult.Locked(420, 5)                                    || TooManyPasswordResetAttemptsException
    }

    def "Erfolg: Bestätigungsmail; scheitert sie, kein Fehler"() {
        given:
        def dto = new PasswordResetConfirmDto(EMAIL, '123456', 'neues-passwort')
        def erfolg = new PasswordResetResult.Success(1L, 'max', EMAIL)

        when:
        service.confirmReset(dto, ok(dto), CLIENT)

        then:
        1 * codeService.confirm(EMAIL, '123456', 'neues-passwort') >> erfolg
        1 * codeService.sendPasswordChangedMail(erfolg) >> { throw new Exception('Brevo nicht erreichbar') }
        noExceptionThrown()
    }

    private static BeanPropertyBindingResult ok(Object dto) {
        new BeanPropertyBindingResult(dto, 'dto')
    }

    private static BeanPropertyBindingResult emailFehler(Object dto) {
        def result = new BeanPropertyBindingResult(dto, 'dto')
        result.rejectValue('email', 'ValidEmail')
        result
    }
}
