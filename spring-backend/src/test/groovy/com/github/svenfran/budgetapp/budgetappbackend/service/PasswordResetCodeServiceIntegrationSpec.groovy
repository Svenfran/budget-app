package com.github.svenfran.budgetapp.budgetappbackend.service

import com.github.svenfran.budgetapp.budgetappbackend.constants.SessionRevokeReason
import com.github.svenfran.budgetapp.budgetappbackend.dto.UserDto
import com.github.svenfran.budgetapp.budgetappbackend.entity.PasswordResetCode
import com.github.svenfran.budgetapp.budgetappbackend.entity.User
import com.github.svenfran.budgetapp.budgetappbackend.helper.PasswordResetCodeHasher
import com.github.svenfran.budgetapp.budgetappbackend.repository.PasswordResetCodeRepository
import com.github.svenfran.budgetapp.budgetappbackend.repository.UserRepository
import com.github.svenfran.budgetapp.budgetappbackend.service.PasswordResetCodeService.IssueOutcome
import com.github.svenfran.budgetapp.budgetappbackend.service.auth.PasswordResetResult
import com.github.svenfran.budgetapp.budgetappbackend.service.auth.PasswordResetResult.Reason
import com.github.svenfran.budgetapp.budgetappbackend.testsupport.IntegrationSpec
import org.slf4j.Logger
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.security.crypto.password.PasswordEncoder
import org.springframework.validation.BeanPropertyBindingResult

import java.time.Duration
import java.time.LocalDateTime
import java.time.ZoneOffset

/**
 * Einmal-Codes des Passwort-Resets (DIV-121) gegen die Datenbank: ausstellen (AC1), bestätigen (AC2), ablehnen (AC3),
 * Code-Sperre (D-002), Verwerfen bei Kontolöschung und E-Mail-Änderung (Review 1, F-001/F-002) und Aufräumen.
 * Rollback-Spec; den Code liest der Test aus der gemockten Mail.
 */
class PasswordResetCodeServiceIntegrationSpec extends IntegrationSpec {

    private static final Logger LOG = LoggerFactory.getLogger(PasswordResetCodeServiceIntegrationSpec)

    private static final String NEU = 'neues-passwort'

    @Autowired PasswordResetCodeService codeService
    @Autowired PasswordResetCodeRepository codeRepository
    @Autowired PasswordResetCodeHasher hasher
    @Autowired UserRepository userRepository
    @Autowired UserProfileService userProfileService
    @Autowired AuthSessionService authSessionService
    @Autowired PasswordEncoder passwordEncoder

    /** Gesendete Mails [empfaenger, body, betreff] in Reihenfolge. */
    List<List<String>> mails = []

    def setup() {
        emailSenderService.sendEmail(*_) >> { String to, String body, String subject -> mails << [to, body, subject] }
    }

    def "Anfordern für eine bekannte Adresse: Code gemailt, nur der Hash gespeichert, Passwort und Sessions unverändert (AC1, AC6)"() {
        given:
        def max = maxMitSessions(2)
        def passwortHash = max.password
        LOG.info('Szenario: Nutzer {} (max@example.de) mit 2 Sessions fordert einen Code an', max.id)

        when:
        def result = codeService.issueCode('max@example.de')
        flushAndClear()
        def code = codeAusMail()
        def zeile = codeRepository.findByUserId(max.id).orElseThrow()
        LOG.info('issueCode(max@example.de) -> {}, Mails an {}, Zeile {}', result.outcome(), mails*.get(0), zeile)

        then:
        result.outcome() == IssueOutcome.ISSUED
        mails.size() == 1
        mails[0][0] == 'max@example.de'
        code ==~ /\d{6}/
        zeile.codeHash ==~ /[0-9a-f]{64}/
        zeile.codeHash != code
        zeile.codeHash == hasher.hash(max.id, code)
        zeile.expiresAt == zeile.createdAt + Duration.ofMinutes(15)
        zeile.usedAt == null
        zeile.failedAttempts == 0
        userRepository.findById(max.id).orElseThrow().password == passwortHash
        aktiveSessions(max) == 2
    }

    def "Anfordern mit '#eingabe' findet den Nutzer und schreibt an die gespeicherte Adresse (Regression E-Mail-Normalisierung)"() {
        given:
        def max = fixtures.user(email: 'max@example.de')
        LOG.info('Szenario: Nutzer {} gespeichert als max@example.de, Anforderung mit \'{}\'', max.id, eingabe)

        when:
        def result = codeService.issueCode(eingabe)
        LOG.info('issueCode -> {}, Mails an {}', result.outcome(), mails*.get(0))

        then:
        result.outcome() == IssueOutcome.ISSUED
        mails*.get(0) == ['max@example.de']

        where:
        eingabe << ['MAX@example.de', ' Max@Example.DE ']
    }

    def "Bestätigen mit abweichender Schreibweise der Adresse setzt das Passwort (Regression E-Mail-Normalisierung)"() {
        given:
        def max = fixtures.user(email: 'max@example.de', password: passwordEncoder.encode('alt'))
        def code = anfordern(' MAX@Example.de')
        LOG.info('Szenario: Nutzer {}, Code angefordert; Bestätigung mit \' MAX@Example.de\'', max.id)

        when:
        def result = codeService.confirm(' MAX@Example.de', code, NEU)
        flushAndClear()
        LOG.info('confirm -> {}', result)

        then:
        result instanceof PasswordResetResult.Success
        passwordEncoder.matches(NEU, userRepository.findById(max.id).orElseThrow().password)
    }

    def "Anfordern für #fall: kein Code, keine Mail"() {
        given:
        def max = fixtures.user(email: 'max@example.de')
        if (geloescht) {
            loginAs(max)
            userProfileService.deleteUserProfile(max.id)
            flushAndClear()
        }
        def adresse = geloescht ? "deleted_${max.id}@example.com".toString() : 'niemand@example.de'
        LOG.info('Szenario: Anforderung für {} ({})', adresse, fall)

        when:
        def result = codeService.issueCode(adresse)
        flushAndClear()
        LOG.info('issueCode -> {}, Mails {}', result.outcome(), mails.size())

        then:
        result.outcome() == IssueOutcome.UNKNOWN_ACCOUNT
        mails.empty
        codeRepository.findByUserId(max.id).empty

        where:
        fall                                    | geloescht
        'eine unbekannte Adresse'               | false
        'ein gelöschtes (anonymisiertes) Konto' | true
    }

    def "Zweite Anforderung ersetzt den ersten Code: der erste ist danach ungültig, der zweite gilt"() {
        given:
        def max = fixtures.user(email: 'max@example.de', password: passwordEncoder.encode('alt'))
        def erster = anfordern('max@example.de')
        def zweiter = anfordern('max@example.de')
        LOG.info('Szenario: Nutzer {} fordert zweimal einen Code an (Codes verschieden: {})', max.id, erster != zweiter)

        when:
        def mitErstem = codeService.confirm('max@example.de', erster, NEU)
        def mitZweitem = codeService.confirm('max@example.de', zweiter, NEU)
        LOG.info('confirm(erster) -> {}, confirm(zweiter) -> {}', mitErstem, mitZweitem)

        then:
        erster != zweiter
        mitErstem == new PasswordResetResult.Invalid(Reason.WRONG_CODE, 1)
        mitZweitem instanceof PasswordResetResult.Success
    }

    def "Scheitert die Code-Mail, wird nichts gespeichert und ein vorheriger Code bleibt gültig (D-003)"() {
        given:
        def max = fixtures.user(email: 'max@example.de', password: passwordEncoder.encode('alt'))
        def vorher = anfordern('max@example.de')
        def zeileVorher = codeRepository.findByUserId(max.id).orElseThrow().codeHash
        LOG.info('Szenario: Nutzer {} hat einen gültigen Code; die nächste Code-Mail scheitert', max.id)

        when:
        def result = codeService.issueCode('max@example.de')
        flushAndClear()
        def zeileNachher = codeRepository.findByUserId(max.id).orElseThrow().codeHash
        def bestaetigt = codeService.confirm('max@example.de', vorher, NEU)
        LOG.info('issueCode -> {} ({}), Hash unverändert {}, confirm(vorheriger Code) -> {}', result.outcome(),
                result.mailError(), zeileNachher == zeileVorher, bestaetigt)

        then:
        1 * emailSenderService.sendEmail(*_) >> { throw new Exception('Brevo nicht erreichbar') }
        result.outcome() == IssueOutcome.MAIL_FAILED
        result.mailError() == 'java.lang.Exception'
        zeileNachher == zeileVorher
        bestaetigt instanceof PasswordResetResult.Success
    }

    def "Scheitert die erste Code-Mail, entsteht keine Zeile"() {
        given:
        def max = fixtures.user(email: 'max@example.de')
        LOG.info('Szenario: Nutzer {} ohne Code; die Code-Mail scheitert', max.id)

        when:
        def result = codeService.issueCode('max@example.de')
        flushAndClear()
        LOG.info('issueCode -> {}', result.outcome())

        then:
        1 * emailSenderService.sendEmail(*_) >> { throw new Exception('Brevo nicht erreichbar') }
        result.outcome() == IssueOutcome.MAIL_FAILED
        codeRepository.findByUserId(max.id).empty
    }

    def "Gültiger Code: neues Passwort gilt, alle Sessions widerrufen (PASSWORD_RESET), Code verbraucht (AC2)"() {
        given:
        def max = maxMitSessions(2)
        def code = anfordern('max@example.de')
        LOG.info('Szenario: Nutzer {} mit 2 aktiven Sessions bestätigt seinen Code', max.id)

        when:
        def result = codeService.confirm('max@example.de', code, NEU)
        flushAndClear()
        def gespeichert = userRepository.findById(max.id).orElseThrow()
        def zeile = codeRepository.findByUserId(max.id).orElseThrow()
        LOG.info('confirm -> {}; Widerrufsgründe {}, Zeile {}', result, widerrufsgruende(max), zeile)

        then:
        result == new PasswordResetResult.Success(max.id, max.name, 'max@example.de')
        passwordEncoder.matches(NEU, gespeichert.password)
        !passwordEncoder.matches('alt', gespeichert.password)
        widerrufsgruende(max) == [SessionRevokeReason.PASSWORD_RESET, SessionRevokeReason.PASSWORD_RESET]
        aktiveSessions(max) == 0
        zeile.usedAt != null
    }

    def "Abgelehnt (#grund): Passwort und Sessions unverändert, Fehlversuche #versuche (AC3)"() {
        given:
        def max = maxMitSessions(1)
        def code = anfordern('max@example.de')
        vorbereitung.call(this, code)
        // Vergleichsstand erst nach der Vorbereitung ("bereits verwendet" setzt selbst schon ein Passwort)
        flushAndClear()
        def passwortHash = userRepository.findById(max.id).orElseThrow().password
        def sessionsVorher = aktiveSessions(max)
        def eingabe = eingabeCode == 'RICHTIG' ? code : (eingabeCode == 'FALSCH' ? anderer(code) : eingabeCode)
        LOG.info('Szenario: Nutzer {}, {}; Bestätigung mit {}', max.id, grund, eingabeCode)

        when:
        def result = codeService.confirm('max@example.de', eingabe, NEU)
        flushAndClear()
        LOG.info('confirm -> {}', result)

        then:
        result instanceof PasswordResetResult.Invalid
        result.reason() == erwarteterGrund
        result.failedAttempts() == versuche
        userRepository.findById(max.id).orElseThrow().password == passwortHash
        aktiveSessions(max) == sessionsVorher

        where:
        grund                         | eingabeCode | erwarteterGrund   | versuche | vorbereitung
        'falscher Code'               | 'FALSCH'    | Reason.WRONG_CODE | 1        | { s, c -> }
        'leerer Code'                 | ''          | Reason.WRONG_CODE | 1        | { s, c -> }
        'fehlender Code (null)'       | null        | Reason.WRONG_CODE | 1        | { s, c -> }
        'formal ungültiger Code'      | '12a456'    | Reason.WRONG_CODE | 1        | { s, c -> }
        'abgelaufen (16 min)'         | 'RICHTIG'   | Reason.EXPIRED    | 0        | { s, c -> s.testClock.advance(Duration.ofMinutes(16)) }
        'abgelaufen (genau 15 min)'   | 'RICHTIG'   | Reason.EXPIRED    | 0        | { s, c -> s.testClock.advance(Duration.ofMinutes(15)) }
        'bereits verwendet'           | 'RICHTIG'   | Reason.USED       | 0        | { s, c -> s.codeService.confirm('max@example.de', c, 'erstes-neues') }
    }

    def "Kurz vor Ablauf (15 min minus 1 µs) ist der Code noch gültig"() {
        given:
        maxMitSessions(0)
        def code = anfordern('max@example.de')
        testClock.advance(Duration.ofMinutes(15) - Duration.ofNanos(1000))
        LOG.info('Szenario: Bestätigung 1 µs vor Ablauf')

        when:
        def result = codeService.confirm('max@example.de', code, NEU)
        LOG.info('confirm -> {}', result)

        then:
        result instanceof PasswordResetResult.Success
    }

    def "Bestätigen ohne angeforderten Code bzw. für #fall: abgelehnt, nichts gezählt"() {
        given:
        def max = fixtures.user(email: 'max@example.de', password: passwordEncoder.encode('alt'))
        LOG.info('Szenario: Nutzer {} ohne Code; Bestätigung für {}', max.id, adresse)

        when:
        def result = codeService.confirm(adresse, '123456', NEU)
        LOG.info('confirm -> {}', result)

        then:
        result == new PasswordResetResult.Invalid(erwartet, 0)

        where:
        fall                 | adresse              || erwartet
        'kein Code'          | 'max@example.de'     || Reason.NO_CODE
        'unbekannte Adresse' | 'niemand@example.de' || Reason.UNKNOWN_ACCOUNT
    }

    def "Code-Sperre (D-002): nach 5 Fehlversuchen ist auch der richtige Code gesperrt, Retry-After = Restlaufzeit"() {
        given:
        def max = maxMitSessions(1)
        def passwortHash = max.password
        def code = anfordern('max@example.de')
        LOG.info('Szenario: Nutzer {}; 5 falsche Codes, nach 10 Minuten der richtige', max.id)

        when:
        def fehlversuche = (1..5).collect { codeService.confirm('max@example.de', anderer(code), NEU) }
        testClock.advance(Duration.ofMinutes(10))
        def gesperrt = codeService.confirm('max@example.de', code, NEU)
        def nochmal = codeService.confirm('max@example.de', anderer(code), NEU)
        flushAndClear()
        def zeile = codeRepository.findByUserId(max.id).orElseThrow()
        LOG.info('Fehlversuche -> {}; richtiger Code -> {}; weiterer -> {}; Zeile {}', fehlversuche, gesperrt, nochmal, zeile)

        then:
        fehlversuche == (1..5).collect { new PasswordResetResult.Invalid(Reason.WRONG_CODE, it) }
        gesperrt == new PasswordResetResult.Locked(300, 5)
        nochmal == new PasswordResetResult.Locked(300, 5)
        zeile.failedAttempts == 5
        userRepository.findById(max.id).orElseThrow().password == passwortHash
        aktiveSessions(max) == 1
    }

    def "Gesperrter Code nach Ablauf: abgelehnt als abgelaufen, ein neuer Code setzt die Sperre zurück"() {
        given:
        maxMitSessions(0)
        def erster = anfordern('max@example.de')
        5.times { codeService.confirm('max@example.de', anderer(erster), NEU) }
        testClock.advance(Duration.ofMinutes(15))
        LOG.info('Szenario: gesperrter Code ist abgelaufen; danach neuer Code')

        when:
        def abgelaufen = codeService.confirm('max@example.de', erster, NEU)
        def neuer = anfordern('max@example.de')
        def bestaetigt = codeService.confirm('max@example.de', neuer, NEU)
        LOG.info('alter Code -> {}, neuer Code -> {}', abgelaufen, bestaetigt)

        then:
        abgelaufen == new PasswordResetResult.Invalid(Reason.EXPIRED, 5)
        bestaetigt instanceof PasswordResetResult.Success
    }

    def "Kontolöschung verwirft den offenen Code: keine Bestätigung über alte oder Ersatzadresse (Review 1, F-001)"() {
        given:
        def max = fixtures.user(email: 'max@example.de', password: passwordEncoder.encode('alt'))
        def code = anfordern('max@example.de')
        loginAs(max)
        LOG.info('Szenario: Nutzer {} mit offenem Code löscht sein Konto', max.id)

        when:
        userProfileService.deleteUserProfile(max.id)
        flushAndClear()
        def zeile = codeRepository.findByUserId(max.id)
        def passwortHash = userRepository.findById(max.id).orElseThrow().password
        def alteAdresse = codeService.confirm('max@example.de', code, NEU)
        def ersatzAdresse = codeService.confirm("deleted_${max.id}@example.com".toString(), code, NEU)
        flushAndClear()
        LOG.info('Code-Zeile vorhanden {}; confirm(alte Adresse) -> {}, confirm(Ersatzadresse) -> {}', zeile.present,
                alteAdresse, ersatzAdresse)

        then:
        zeile.empty
        alteAdresse == new PasswordResetResult.Invalid(Reason.UNKNOWN_ACCOUNT, 0)
        ersatzAdresse == new PasswordResetResult.Invalid(Reason.UNKNOWN_ACCOUNT, 0)
        userRepository.findById(max.id).orElseThrow().password == passwortHash
    }

    def "E-Mail-Änderung verwirft den offenen Code: alter Code gilt nicht für die neue Adresse (Review 1, F-002)"() {
        given:
        def max = fixtures.user(email: 'max@example.de', password: passwordEncoder.encode('alt'))
        def code = anfordern('max@example.de')
        loginAs(max)
        LOG.info('Szenario: Nutzer {} mit offenem Code ändert seine Adresse auf max.neu@example.de', max.id)

        when:
        aendereEmail(max, 'max.neu@example.de')
        flushAndClear()
        def zeile = codeRepository.findByUserId(max.id)
        def result = codeService.confirm('max.neu@example.de', code, NEU)
        flushAndClear()
        LOG.info('Code-Zeile vorhanden {}; confirm(neue Adresse, alter Code) -> {}', zeile.present, result)

        then:
        zeile.empty
        result == new PasswordResetResult.Invalid(Reason.NO_CODE, 0)
        passwordEncoder.matches('alt', userRepository.findById(max.id).orElseThrow().password)
    }

    def "E-Mail-Änderung nur in der Schreibweise (No-op) lässt den offenen Code gültig"() {
        given:
        def max = fixtures.user(email: 'max@example.de', password: passwordEncoder.encode('alt'))
        def code = anfordern('max@example.de')
        loginAs(max)
        LOG.info('Szenario: Nutzer {} mit offenem Code „ändert“ seine Adresse auf MAX@Example.de', max.id)

        when:
        aendereEmail(max, 'MAX@Example.de')
        flushAndClear()
        def result = codeService.confirm('max@example.de', code, NEU)
        LOG.info('confirm -> {}', result)

        then:
        result instanceof PasswordResetResult.Success
    }

    def "Aufräumen löscht nur Codes, die seit mehr als einem Tag abgelaufen sind (auch verwendete)"() {
        given:
        def alt = fixtures.user()
        def verwendet = fixtures.user()
        def frisch = fixtures.user()
        def jetzt = jetzt()
        speichere(alt, jetzt - Duration.ofDays(1) - Duration.ofMinutes(1), null)
        speichere(verwendet, jetzt - Duration.ofDays(2), jetzt - Duration.ofDays(2) - Duration.ofMinutes(5))
        speichere(frisch, jetzt - Duration.ofHours(23), null)
        flushAndClear()
        LOG.info('Szenario: Code von {} seit 1 Tag + 1 min abgelaufen, von {} verwendet vor 2 Tagen, von {} seit 23 h abgelaufen',
                alt.id, verwendet.id, frisch.id)

        when:
        def geloescht = codeService.deleteExpiredCodes()
        flushAndClear()
        def uebrig = [alt, verwendet, frisch].findAll { codeRepository.findByUserId(it.id).present }*.id
        LOG.info('deleteExpiredCodes() -> {}, übrig {}', geloescht, uebrig)

        then:
        uebrig == [frisch.id]
    }

    private User maxMitSessions(int anzahl) {
        def max = fixtures.user(email: 'max@example.de', password: passwordEncoder.encode('alt'))
        anzahl.times { authSessionService.createSession(max, "device-${it}") }
        flushAndClear()
        userRepository.findById(max.id).orElseThrow()
    }

    /** Fordert einen Code an und liefert ihn aus der zuletzt gesendeten Mail. */
    private String anfordern(String email) {
        assert codeService.issueCode(email).outcome() == IssueOutcome.ISSUED
        codeAusMail()
    }

    private String codeAusMail() {
        def treffer = mails.last()[1] =~ /<b>(\d{6})<\/b>/
        assert treffer.find()
        treffer.group(1)
    }

    /** Ein anderer, formal gültiger Code. */
    private static String anderer(String code) {
        PasswordResetCodeHasher.format((Integer.parseInt(code) + 1) % 1_000_000)
    }

    private void aendereEmail(User user, String email) {
        def dto = new UserDto(id: user.id, userEmail: email)
        userProfileService.changeUserEmail(dto, new BeanPropertyBindingResult(dto, 'dto'))
    }

    private void speichere(User user, LocalDateTime expiresAt, LocalDateTime usedAt) {
        codeRepository.save(new PasswordResetCode(userId: user.id, codeHash: 'a' * 64,
                createdAt: expiresAt - Duration.ofMinutes(15), expiresAt: expiresAt, usedAt: usedAt))
    }

    private LocalDateTime jetzt() {
        LocalDateTime.ofInstant(testClock.instant(), ZoneOffset.UTC)
    }

    private int aktiveSessions(User user) {
        entityManager.createQuery('select count(s) from AuthSession s where s.user.id = :id and s.revokedAt is null', Long)
                .setParameter('id', user.id).singleResult as int
    }

    private List<SessionRevokeReason> widerrufsgruende(User user) {
        entityManager.createQuery('select s.revokeReason from AuthSession s where s.user.id = :id order by s.id', SessionRevokeReason)
                .setParameter('id', user.id).resultList
    }
}
