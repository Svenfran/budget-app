package com.github.svenfran.budgetapp.budgetappbackend.service

import com.github.svenfran.budgetapp.budgetappbackend.dto.AuthenticationRequest
import com.github.svenfran.budgetapp.budgetappbackend.dto.AuthenticationResponse
import com.github.svenfran.budgetapp.budgetappbackend.helper.PasswordResetCodeHasher
import com.github.svenfran.budgetapp.budgetappbackend.service.PasswordResetCodeService.IssueOutcome
import com.github.svenfran.budgetapp.budgetappbackend.service.auth.PasswordResetResult
import com.github.svenfran.budgetapp.budgetappbackend.service.auth.PasswordResetResult.Reason
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.DatabaseCleaner
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.IntegrationSpec
import org.slf4j.Logger
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.security.authentication.BadCredentialsException
import org.springframework.security.crypto.password.PasswordEncoder
import org.springframework.transaction.PlatformTransactionManager
import org.springframework.transaction.annotation.Propagation
import org.springframework.transaction.annotation.Transactional
import org.springframework.transaction.support.TransactionTemplate
import org.springframework.validation.BeanPropertyBindingResult
import spock.util.concurrent.PollingConditions

import java.util.concurrent.Callable
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * Parallele Reset-Bestätigungen und Logins (DIV-121, Review 1 F-005): Bestätigen sperrt zuerst die Nutzerzeile, daher
 * laufen überlappende Transaktionen desselben Nutzers nacheinander. Ein Code wird höchstens einmal verwendet, kein
 * Fehlversuch geht verloren, ein Login sieht danach das neue Passwort bzw. seine Session wird widerrufen.
 *
 * Commit-abhängig: keine Test-Transaktion, Aufräumen vor jedem Feature. Überlappung wie in
 * AuthenticationServiceCommitIntegrationSpec: Transaktion 1 hält ihre Sperren offen, bis Transaktion 2 nachweislich
 * auf eine Sperre wartet (pg_stat_activity).
 */
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class PasswordResetConcurrencyIntegrationSpec extends IntegrationSpec {

    private static final Logger LOG = LoggerFactory.getLogger(PasswordResetConcurrencyIntegrationSpec)

    private static final long TIMEOUT = 20
    private static final String DEVICE = 'device-1'
    private static final String EMAIL = 'prk-anna@example.org'

    @Autowired PasswordResetCodeService codeService
    @Autowired AuthenticationService authenticationService
    @Autowired PasswordEncoder passwordEncoder
    @Autowired PlatformTransactionManager transactionManager
    @Autowired JdbcTemplate jdbcTemplate
    @Autowired DatabaseCleaner databaseCleaner

    TransactionTemplate transaction
    List<String> mails = []

    def setup() {
        databaseCleaner.truncateAll()
        transaction = new TransactionTemplate(transactionManager)
        emailSenderService.sendEmail(*_) >> { String to, String body, String subject -> mails << body }
    }

    def "Zwei überlappende Bestätigungen desselben Codes: genau eine gewinnt, die andere sieht ihn als verwendet"() {
        given:
        def anna = fixtures.user(email: EMAIL, password: passwordEncoder.encode('alt'))
        def code = anfordern()
        LOG.info('Szenario: Nutzer {}; T1 bestätigt mit passwort-eins und hält die Nutzersperre, T2 mit passwort-zwei', anna.id)

        when:
        def (eins, zwei) = overlapping({ codeService.confirm(EMAIL, code, 'passwort-eins') },
                { codeService.confirm(EMAIL, code, 'passwort-zwei') })
        LOG.info('T1 -> {}, T2 -> {}', eins, zwei)

        then:
        eins instanceof PasswordResetResult.Success
        zwei == new PasswordResetResult.Invalid(Reason.USED, 0)
        passwordEncoder.matches('passwort-eins', passwortHash(anna.id))
    }

    def "Zwei überlappende Fehlversuche bei Zählerstand #vorher: Ergebnisse #erwartet, Zähler #nachher (kein verlorenes Update)"() {
        given:
        def anna = fixtures.user(email: EMAIL, password: passwordEncoder.encode('alt'))
        def code = anfordern()
        vorher.times { codeService.confirm(EMAIL, anderer(code), 'neues-passwort') }
        LOG.info('Szenario: Nutzer {} mit {} Fehlversuchen; T1 und T2 bestätigen überlappend mit falschem Code', anna.id, vorher)

        when:
        def (eins, zwei) = overlapping({ codeService.confirm(EMAIL, anderer(code), 'neues-passwort') },
                { codeService.confirm(EMAIL, anderer(code), 'neues-passwort') })
        def zaehler = fehlversuche(anna.id)
        LOG.info('T1 -> {}, T2 -> {}; Zähler {}', eins, zwei, zaehler)

        then:
        [eins, zwei] == erwartet
        zaehler == nachher

        where:
        vorher || nachher | erwartet
        0      || 2       | [new PasswordResetResult.Invalid(Reason.WRONG_CODE, 1), new PasswordResetResult.Invalid(Reason.WRONG_CODE, 2)]
        4      || 5       | [new PasswordResetResult.Invalid(Reason.WRONG_CODE, 5), new PasswordResetResult.Locked(900, 5)]
    }

    def "Reset und Login mit altem Passwort überlappend (#erster zuerst): #erwartet"() {
        given:
        def anna = fixtures.user(email: EMAIL, password: passwordEncoder.encode('alt'))
        def code = anfordern()
        def aufrufe = [reset: { codeService.confirm(EMAIL, code, 'neues-passwort') },
                       login: { login('alt') }]
        LOG.info('Szenario: Nutzer {} mit Passwort alt; T1 {} hält die Nutzersperre, T2 {}', anna.id, erster, zweiter)

        when:
        def (eins, zwei) = overlapping(aufrufe[erster], aufrufe[zweiter])
        def loginErgebnis = erster == 'login' ? eins : zwei
        def resetErgebnis = erster == 'reset' ? eins : zwei
        def aktiv = aktiveSessions(anna.id)
        def gruende = widerrufsgruende(anna.id)
        def mitNeuem = login('neues-passwort')
        LOG.info('T1 -> {}, T2 -> {}; aktive Sessions {}, Widerrufsgründe {}; danach Login mit neuem Passwort -> {}',
                name(eins), name(zwei), aktiv, gruende, name(mitNeuem))

        then:
        resetErgebnis instanceof PasswordResetResult.Success
        loginErgebnis.class == loginKlasse
        aktiv == []
        gruende == erwarteteGruende
        mitNeuem instanceof AuthenticationResponse

        where:
        erster  | zweiter || loginKlasse             | erwarteteGruende   | erwartet
        'reset' | 'login' || BadCredentialsException | []                 | 'Login scheitert am neuen Passwort'
        'login' | 'reset' || AuthenticationResponse  | ['PASSWORD_RESET'] | 'neue Session wird widerrufen'
    }

    private String anfordern() {
        assert codeService.issueCode(EMAIL).outcome() == IssueOutcome.ISSUED
        def treffer = mails.last() =~ /<b>(\d{6})<\/b>/
        assert treffer.find()
        treffer.group(1)
    }

    private static String anderer(String code) {
        PasswordResetCodeHasher.format((Integer.parseInt(code) + 1) % 1_000_000)
    }

    private Object login(String passwort) {
        def request = new AuthenticationRequest(EMAIL, passwort, DEVICE)
        abgefangen { authenticationService.authenticate(request, new BeanPropertyBindingResult(request, 'request')) }
    }

    /**
     * Führt {@code erster} in Transaktion 1 aus und hält sie offen, startet {@code zweiter} (eigene Transaktion), wartet,
     * bis dieser auf eine Sperre wartet, und committet dann 1. Liefert beide Ergebnisse; eine Exception ist das Ergebnis.
     * (Wie in AuthenticationServiceCommitIntegrationSpec.)
     */
    private List overlapping(Closure erster, Closure zweiter) {
        def ersterAusgefuehrt = new CountDownLatch(1)
        def commitFreigabe = new CountDownLatch(1)
        def pool = Executors.newFixedThreadPool(2)
        try {
            def t1 = pool.submit({
                abgefangen {
                    transaction.execute {
                        def ergebnis = erster.call()
                        ersterAusgefuehrt.countDown()
                        assert commitFreigabe.await(TIMEOUT, TimeUnit.SECONDS)
                        ergebnis
                    }
                }
            } as Callable)
            assert ersterAusgefuehrt.await(TIMEOUT, TimeUnit.SECONDS)
            def t2 = pool.submit({ abgefangen(zweiter) } as Callable)
            new PollingConditions(timeout: TIMEOUT).eventually {
                assert wartendAufSperre() == 1
            }
            commitFreigabe.countDown()
            [t1.get(TIMEOUT, TimeUnit.SECONDS), t2.get(TIMEOUT, TimeUnit.SECONDS)]
        } finally {
            commitFreigabe.countDown()
            pool.shutdownNow()
        }
    }

    private static Object abgefangen(Closure aufruf) {
        try {
            aufruf.call()
        } catch (Exception e) {
            e
        }
    }

    private static String name(Object ergebnis) {
        ergebnis == null ? 'ok (void)' : ergebnis.class.simpleName
    }

    private int wartendAufSperre() {
        jdbcTemplate.queryForObject(
                "select count(*) from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
                Integer)
    }

    private int fehlversuche(Long userId) {
        jdbcTemplate.queryForObject('select failed_attempts from password_reset_code where user_id = ?', Integer, userId)
    }

    private String passwortHash(Long userId) {
        jdbcTemplate.queryForObject('select password from user_details where id = ?', String, userId)
    }

    private List<Long> aktiveSessions(Long userId) {
        jdbcTemplate.queryForList('select id from auth_session where user_id = ? and revoked_at is null order by id',
                Long, userId)
    }

    private List<String> widerrufsgruende(Long userId) {
        jdbcTemplate.queryForList(
                'select revoke_reason from auth_session where user_id = ? and revoked_at is not null order by id',
                String, userId)
    }
}
