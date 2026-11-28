package com.github.svenfran.budgetapp.budgetappbackend.service

import com.github.svenfran.budgetapp.budgetappbackend.config.ClientIp
import com.github.svenfran.budgetapp.budgetappbackend.dto.PasswordResetConfirmDto
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.InvalidPasswordResetCodeException
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.TooManyPasswordResetAttemptsException
import com.github.svenfran.budgetapp.budgetappbackend.helper.PasswordResetCodeHasher
import com.github.svenfran.budgetapp.budgetappbackend.service.PasswordResetCodeService.IssueOutcome
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.DatabaseCleaner
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.IntegrationSpec
import org.slf4j.Logger
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.security.crypto.password.PasswordEncoder
import org.springframework.transaction.annotation.Propagation
import org.springframework.transaction.annotation.Transactional
import org.springframework.transaction.support.TransactionSynchronizationManager
import org.springframework.validation.BeanPropertyBindingResult

/**
 * Commit-Verhalten der Reset-Fassade (DIV-121): Ein abgelehnter Code wird erst nach dem Commit zur Exception, der
 * gezählte Fehlversuch bleibt also erhalten (Ergebnis statt Exception). Die Bestätigungsmail geht nach dem Commit raus;
 * scheitert sie, bleibt der Reset wirksam (E5).
 *
 * Commit-abhängig: keine Test-Transaktion, Aufräumen vor jedem Feature; der Stand wird per JDBC nach dem Commit gelesen.
 */
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class PasswordResetServiceCommitIntegrationSpec extends IntegrationSpec {

    private static final Logger LOG = LoggerFactory.getLogger(PasswordResetServiceCommitIntegrationSpec)

    private static final String EMAIL = 'prc-anna@example.org'
    private static final ClientIp CLIENT = new ClientIp('203.0.113.7', ClientIp.Source.REMOTE_ADDR)

    @Autowired PasswordResetService passwordResetService
    @Autowired PasswordResetCodeService codeService
    @Autowired AuthSessionService authSessionService
    @Autowired PasswordEncoder passwordEncoder
    @Autowired JdbcTemplate jdbcTemplate
    @Autowired DatabaseCleaner databaseCleaner

    /** Gesendete Mails [empfaenger, body, betreff]; ab der Nummer {@code scheitertAb} (1-basiert) wirft der Versand. */
    List<List<String>> mails = []
    Integer scheitertAb = null
    /**
     * Je Mail: lief der Versand in einer Transaktion, und welcher Passwort-Hash war per JDBC sichtbar (ohne Transaktion
     * = committeter Stand; in einer Transaktion nutzt JdbcTemplate deren Verbindung, daher zählt erst beides zusammen).
     */
    List<Boolean> transaktionBeimVersand = []
    List<String> passwortHashBeimVersand = []

    def setup() {
        databaseCleaner.truncateAll()
        emailSenderService.sendEmail(*_) >> { String to, String body, String subject ->
            transaktionBeimVersand << TransactionSynchronizationManager.isActualTransactionActive()
            passwortHashBeimVersand << jdbcTemplate.queryForObject('select password from user_details where email = ?', String, to)
            mails << [to, body, subject]
            if (scheitertAb != null && mails.size() >= scheitertAb) {
                throw new Exception('Brevo nicht erreichbar')
            }
        }
    }

    def "Falscher Code: 400-Exception erst nach dem Commit, der Fehlversuch ist gespeichert"() {
        given:
        def anna = fixtures.user(email: EMAIL, password: passwordEncoder.encode('alt'))
        def code = anfordern()
        LOG.info('Szenario: Nutzer {} mit Code; Bestätigung mit falschem Code', anna.id)

        when:
        bestaetigen(anderer(code), 'neues-passwort')

        then:
        thrown(InvalidPasswordResetCodeException)
        fehlversuche(anna.id) == 1
        passwordEncoder.matches('alt', passwortHash(anna.id))
        mails.size() == 1
    }

    def "Gesperrter Code: 429-Exception mit Restlaufzeit, Zähler bleibt bei 5"() {
        given:
        def anna = fixtures.user(email: EMAIL, password: passwordEncoder.encode('alt'))
        def code = anfordern()
        5.times {
            try {
                bestaetigen(anderer(code), 'neues-passwort')
            } catch (InvalidPasswordResetCodeException ignored) {
            }
        }
        LOG.info('Szenario: Nutzer {}, 5 Fehlversuche gespeichert ({}); Bestätigung mit dem richtigen Code', anna.id, fehlversuche(anna.id))

        when:
        bestaetigen(code, 'neues-passwort')

        then:
        def e = thrown(TooManyPasswordResetAttemptsException)
        e.retryAfterSeconds == 900
        fehlversuche(anna.id) == 5
        passwordEncoder.matches('alt', passwortHash(anna.id))
    }

    def "Erfolg: genau eine Bestätigungsmail an die Adresse, ohne Code; neues Passwort committet (E5)"() {
        given:
        def anna = fixtures.user(email: EMAIL, password: passwordEncoder.encode('alt'))
        def sessionId = authSessionService.createSession(anna, 'device-1').sessionId()
        def code = anfordern()
        LOG.info('Szenario: Nutzer {} mit Session {} bestätigt seinen Code', anna.id, sessionId)

        when:
        bestaetigen(code, 'neues-passwort')
        LOG.info('Mails an {}, Transaktion beim Versand: {}', mails*.get(0), transaktionBeimVersand)

        then:
        mails.size() == 2
        mails[1][0] == EMAIL
        !mails[1][1].contains(code)
        !mails[1][1].contains('neues-passwort')
        passwordEncoder.matches('neues-passwort', passwortHash(anna.id))
        widerrufsgrund(sessionId) == 'PASSWORD_RESET'
    }

    def "Bestätigungsmail geht erst nach dem Commit raus: keine Transaktion mehr, neues Passwort schon sichtbar (E5, Codex-Review F-003)"() {
        given:
        def anna = fixtures.user(email: EMAIL, password: passwordEncoder.encode('alt'))
        def code = anfordern()
        LOG.info('Szenario: Nutzer {} bestätigt seinen Code; Zustand beim Versand der Bestätigungsmail wird festgehalten', anna.id)

        when:
        bestaetigen(code, 'neues-passwort')
        LOG.info('Transaktion beim Versand je Mail: {}', transaktionBeimVersand)

        then: 'Code-Mail lief in der Transaktion (zeigt, dass die Prüfung greift), die Bestätigungsmail nicht mehr'
        transaktionBeimVersand == [true, false]
        passwordEncoder.matches('neues-passwort', passwortHashBeimVersand[1])
    }

    def "Bestätigungsmail scheitert: kein Fehler, Passwort und Session-Widerruf trotzdem committet (E5)"() {
        given:
        def anna = fixtures.user(email: EMAIL, password: passwordEncoder.encode('alt'))
        def sessionId = authSessionService.createSession(anna, 'device-1').sessionId()
        def code = anfordern()
        scheitertAb = 2
        LOG.info('Szenario: Nutzer {} mit Session {}; die Bestätigungsmail scheitert', anna.id, sessionId)

        when:
        bestaetigen(code, 'neues-passwort')

        then:
        noExceptionThrown()
        mails.size() == 2
        passwordEncoder.matches('neues-passwort', passwortHash(anna.id))
        widerrufsgrund(sessionId) == 'PASSWORD_RESET'
    }

    private String anfordern() {
        assert codeService.issueCode(EMAIL).outcome() == IssueOutcome.ISSUED
        def treffer = mails.last()[1] =~ /<b>(\d{6})<\/b>/
        assert treffer.find()
        treffer.group(1)
    }

    private void bestaetigen(String code, String neuesPasswort) {
        def dto = new PasswordResetConfirmDto(EMAIL, code, neuesPasswort)
        LOG.info('passwordResetService.confirmReset({}, Code ***)', EMAIL)
        passwordResetService.confirmReset(dto, new BeanPropertyBindingResult(dto, 'dto'), CLIENT)
    }

    private static String anderer(String code) {
        PasswordResetCodeHasher.format((Integer.parseInt(code) + 1) % 1_000_000)
    }

    private int fehlversuche(Long userId) {
        jdbcTemplate.queryForObject('select failed_attempts from password_reset_code where user_id = ?', Integer, userId)
    }

    private String passwortHash(Long userId) {
        jdbcTemplate.queryForObject('select password from user_details where id = ?', String, userId)
    }

    private String widerrufsgrund(Long sessionId) {
        jdbcTemplate.queryForObject('select revoke_reason from auth_session where id = ?', String, sessionId)
    }
}
