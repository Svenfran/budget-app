package com.github.svenfran.budgetapp.budgetappbackend.service;

import com.github.svenfran.budgetapp.budgetappbackend.constants.SessionRevokeReason;
import com.github.svenfran.budgetapp.budgetappbackend.constants.UserEnum;
import com.github.svenfran.budgetapp.budgetappbackend.entity.PasswordResetCode;
import com.github.svenfran.budgetapp.budgetappbackend.entity.User;
import com.github.svenfran.budgetapp.budgetappbackend.helper.EmailUtils;
import com.github.svenfran.budgetapp.budgetappbackend.helper.PasswordResetCodeHasher;
import com.github.svenfran.budgetapp.budgetappbackend.helper.Translator;
import com.github.svenfran.budgetapp.budgetappbackend.repository.PasswordResetCodeRepository;
import com.github.svenfran.budgetapp.budgetappbackend.repository.UserRepository;
import com.github.svenfran.budgetapp.budgetappbackend.service.auth.PasswordResetResult;
import com.github.svenfran.budgetapp.budgetappbackend.service.auth.PasswordResetResult.Reason;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.convert.DurationStyle;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.util.HtmlUtils;

import java.time.Clock;
import java.time.Duration;
import java.time.LocalDateTime;
import java.time.ZoneOffset;

/**
 * Einmal-Codes des Passwort-Resets (DIV-121): ausstellen, bestätigen, verwerfen, aufräumen. Aufgerufen über die
 * nicht transaktionale Fassade {@link PasswordResetService}.
 *
 * <ul>
 *   <li>Jede Methode sperrt zuerst die Nutzerzeile (Reihenfolge Nutzer vor Code-Zeile und Sessions, wie DIV-65).
 *       Parallele Anforderungen und Bestätigungen desselben Nutzers laufen so nacheinander: Ein Code wird höchstens
 *       einmal verwendet, kein Fehlversuch geht verloren, ein paralleler Login prüft danach das neue Passwort.</li>
 *   <li>{@link #confirm} wirft bei Ablehnung keine Exception, sondern liefert {@link PasswordResetResult}: Der gezählte
 *       Fehlversuch muss committen.</li>
 *   <li>Gelöschte (anonymisierte) Nutzer werden wie unbekannte Adressen behandelt.</li>
 * </ul>
 */
@Service
public class PasswordResetCodeService {

    private static final Logger LOG = LoggerFactory.getLogger(PasswordResetCodeService.class);

    /** Wie lange abgelaufene bzw. verwendete Codes bis zum Aufräumen stehen bleiben. */
    static final Duration CLEANUP_RETENTION = Duration.ofDays(1);

    private final UserRepository userRepository;
    private final PasswordResetCodeRepository codeRepository;
    private final PasswordResetCodeHasher hasher;
    private final EmailSenderService senderService;
    private final Translator translator;
    private final PasswordEncoder passwordEncoder;
    private final AuthSessionService authSessionService;
    private final Clock clock;
    private final Duration codeValidity;
    private final int maxCodeAttempts;

    @Autowired
    public PasswordResetCodeService(UserRepository userRepository, PasswordResetCodeRepository codeRepository,
                                    PasswordResetCodeHasher hasher, EmailSenderService senderService,
                                    Translator translator, PasswordEncoder passwordEncoder,
                                    AuthSessionService authSessionService, Clock clock,
                                    @Value("${app.security.password-reset.code-validity}") String codeValidity,
                                    @Value("${app.security.password-reset.max-code-attempts}") int maxCodeAttempts) {
        this.userRepository = userRepository;
        this.codeRepository = codeRepository;
        this.hasher = hasher;
        this.senderService = senderService;
        this.translator = translator;
        this.passwordEncoder = passwordEncoder;
        this.authSessionService = authSessionService;
        this.clock = clock;
        this.codeValidity = parseValidity(codeValidity);
        if (maxCodeAttempts < 1) {
            throw new IllegalStateException("app.security.password-reset.max-code-attempts must be >= 1 but was " + maxCodeAttempts);
        }
        this.maxCodeAttempts = maxCodeAttempts;
    }

    /** Ausgang von {@link #issueCode}; nur für Logs (nach außen immer dieselbe Antwort). */
    public enum IssueOutcome {
        /** Code gemailt und gespeichert (ältere Codes damit ungültig). */
        ISSUED,
        /** Keine (aktive) Nutzerzeile zur Adresse: nichts gespeichert, keine Mail. */
        UNKNOWN_ACCOUNT,
        /** Versand der Code-Mail gescheitert: nichts gespeichert, ein vorheriger Code bleibt unverändert. */
        MAIL_FAILED
    }

    /** Ergebnis von {@link #issueCode}; {@code mailError} = Klasse der Versand-Exception bei {@code MAIL_FAILED}. */
    public record IssueResult(IssueOutcome outcome, String mailError) {
    }

    /**
     * Stellt für die Adresse einen neuen Code aus, falls ein aktiver Nutzer existiert: erst mailen, dann speichern.
     * Scheitert der Versand, wird nichts gespeichert (sonst gäbe es einen gültigen Code ohne Mail). Passwort und
     * Sessions bleiben unverändert.
     */
    @Transactional
    public IssueResult issueCode(String email) {
        var user = userRepository.findByEmailForUpdate(EmailUtils.normalize(email)).filter(u -> !isDeleted(u));
        if (user.isEmpty()) {
            return new IssueResult(IssueOutcome.UNKNOWN_ACCOUNT, null);
        }
        var userId = user.get().getId();
        var now = now();
        var existing = codeRepository.findByUserId(userId);
        var code = hasher.newCode(userId, existing.map(PasswordResetCode::getCodeHash).orElse(null));
        try {
            sendCodeMail(user.get(), code);
        } catch (Exception e) {
            return new IssueResult(IssueOutcome.MAIL_FAILED, e.getClass().getName());
        }
        var row = existing.orElseGet(PasswordResetCode::new);
        row.setUserId(userId);
        row.setCodeHash(hasher.hash(userId, code));
        row.setCreatedAt(now);
        row.setExpiresAt(now.plus(codeValidity));
        row.setUsedAt(null);
        row.setFailedAttempts(0);
        codeRepository.save(row);
        return new IssueResult(IssueOutcome.ISSUED, null);
    }

    /**
     * Prüft den Code und setzt bei Erfolg das neue Passwort (bereits gegen die Passwortregel geprüft), verbraucht den
     * Code und widerruft alle Sessions ({@code PASSWORD_RESET}). Prüfreihenfolge: Nutzer, Code vorhanden, verwendet,
     * abgelaufen, gesperrt (ohne Vergleich, ohne Zählung), dann Vergleich – ein falscher oder formal ungültiger Code
     * zählt als Fehlversuch.
     */
    @Transactional
    public PasswordResetResult confirm(String email, String code, String newPassword) {
        var user = userRepository.findByEmailForUpdate(EmailUtils.normalize(email)).filter(u -> !isDeleted(u));
        if (user.isEmpty()) {
            return new PasswordResetResult.Invalid(Reason.UNKNOWN_ACCOUNT, 0);
        }
        var row = codeRepository.findByUserId(user.get().getId());
        if (row.isEmpty()) {
            return new PasswordResetResult.Invalid(Reason.NO_CODE, 0);
        }
        var resetCode = row.get();
        var now = now();
        if (resetCode.getUsedAt() != null) {
            return new PasswordResetResult.Invalid(Reason.USED, resetCode.getFailedAttempts());
        }
        if (resetCode.isExpiredAt(now)) {
            return new PasswordResetResult.Invalid(Reason.EXPIRED, resetCode.getFailedAttempts());
        }
        if (resetCode.getFailedAttempts() >= maxCodeAttempts) {
            return new PasswordResetResult.Locked(LoginRateLimiter.retryAfterSeconds(resetCode.getExpiresAt(), now),
                    resetCode.getFailedAttempts());
        }
        if (!hasher.matches(resetCode.getCodeHash(), resetCode.getUserId(), code)) {
            resetCode.setFailedAttempts(resetCode.getFailedAttempts() + 1);
            codeRepository.save(resetCode);
            return new PasswordResetResult.Invalid(Reason.WRONG_CODE, resetCode.getFailedAttempts());
        }
        var account = user.get();
        account.setPassword(passwordEncoder.encode(newPassword));
        userRepository.save(account);
        resetCode.setUsedAt(now);
        codeRepository.save(resetCode);
        authSessionService.revokeAllSessions(account, SessionRevokeReason.PASSWORD_RESET);
        return new PasswordResetResult.Success(account.getId(), account.getName(), account.getEmail());
    }

    /**
     * Mailt die Bestätigung eines erfolgreichen Resets (ohne Code, ohne Passwort). Läuft nach dem Commit; Exceptions
     * behandelt der Aufrufer.
     */
    public void sendPasswordChangedMail(PasswordResetResult.Success success) throws Exception {
        var subject = translator.translate("email.reset.changed.subject");
        var body = """
        <html>
          <body style="font-family: Arial, sans-serif; color: #333;">
            <p>%s</p>
            <p>%s</p>
            <p>%s</p>
            <p>%s</p>
          </body>
        </html>
        """.formatted(
                translator.translate("email.reset.changed.greeting", HtmlUtils.htmlEscape(success.userName())),
                translator.translate("email.reset.changed.text"),
                translator.translate("email.reset.changed.warning"),
                translator.translate("email.reset.changed.footer")
        );
        senderService.sendEmail(success.email(), body, subject);
    }

    /** Löscht Codes, die seit mehr als {@link #CLEANUP_RETENTION} abgelaufen sind (auch verwendete). */
    @Scheduled(cron = "${task.passwordResetCleanup.schedule}")
    @Transactional
    public int deleteExpiredCodes() {
        var deleted = codeRepository.deleteExpiredBefore(now().minus(CLEANUP_RETENTION));
        if (deleted > 0) {
            LOG.info("event=password_reset_codes_cleanup count={}", deleted);
        }
        return deleted;
    }

    /** Gültigkeit eines Codes in ganzen Minuten (für Mail; mindestens 1). */
    long codeValidityMinutes() {
        return Math.max(1, codeValidity.toMinutes());
    }

    private void sendCodeMail(User user, String code) throws Exception {
        var subject = translator.translate("email.reset.code.subject");
        var body = """
        <html>
          <body style="font-family: Arial, sans-serif; color: #333;">
            <p>%s</p>
            <p>%s</p>
            <p>%s</p>
            <p>%s</p>
            <p>%s</p>
          </body>
        </html>
        """.formatted(
                translator.translate("email.reset.code.greeting", HtmlUtils.htmlEscape(user.getName())),
                translator.translate("email.reset.code.codeLine", code),
                translator.translate("email.reset.code.validity", codeValidityMinutes()),
                translator.translate("email.reset.code.ignore"),
                translator.translate("email.reset.code.footer")
        );
        senderService.sendEmail(user.getEmail(), body, subject);
    }

    private static boolean isDeleted(User user) {
        return UserEnum.USER_DELETED.getName().equals(user.getName());
    }

    private LocalDateTime now() {
        return LocalDateTime.ofInstant(clock.instant(), ZoneOffset.UTC);
    }

    private static Duration parseValidity(String value) {
        Duration parsed;
        try {
            parsed = DurationStyle.detectAndParse(value);
        } catch (IllegalArgumentException | NullPointerException e) {
            throw new IllegalStateException("app.security.password-reset.code-validity is not a duration: '" + value + "'");
        }
        if (parsed.isNegative() || parsed.isZero()) {
            throw new IllegalStateException("app.security.password-reset.code-validity must be > 0 but was '" + value + "'");
        }
        return parsed;
    }
}
