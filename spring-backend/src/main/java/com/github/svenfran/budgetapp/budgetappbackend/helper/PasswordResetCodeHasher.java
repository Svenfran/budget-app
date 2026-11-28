package com.github.svenfran.budgetapp.budgetappbackend.helper;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.HexFormat;
import java.util.Locale;
import java.util.Random;
import java.util.regex.Pattern;

/**
 * Einmal-Codes des Passwort-Resets (DIV-121): erzeugt sie und ihren Speicher-Hash.
 *
 * <ul>
 *   <li>Code = 6 Dezimalziffern aus {@link SecureRandom}, führende Nullen erlaubt.</li>
 *   <li>Hash = {@code HMAC-SHA256(pepper, "<userId>:<code>")} als Hex (64 Zeichen). Die User-Id im Hash verhindert,
 *       dass gleiche Codes verschiedener Nutzer gleiche Hashes ergeben. Gegen Durchprobieren der 10⁶ Codes schützen
 *       Pepper, Versuchslimit je Code und Rate-Limit, nicht der Hash.</li>
 *   <li>Pepper = {@code HMAC-SHA256(secret_key, "divvy-password-reset-code-v1")} – wie {@link RefreshTokenHasher} aus
 *       dem JWT-Secret abgeleitet, mit eigenem Label. Eine Rotation des Secrets macht offene Codes ungültig.</li>
 * </ul>
 */
@Component
public class PasswordResetCodeHasher {

    private static final String HMAC = "HmacSHA256";
    private static final String PEPPER_LABEL = "divvy-password-reset-code-v1";
    private static final int CODE_RANGE = 1_000_000;
    /** Genau 6 ASCII-Ziffern ({@code \d} ist in Java ohne UNICODE_CHARACTER_CLASS nur [0-9]). */
    private static final Pattern CODE_FORMAT = Pattern.compile("\\d{6}");

    private final Random random;
    private final byte[] pepper;

    @Autowired
    public PasswordResetCodeHasher(@Value("${secret_key}") String secretKey) {
        this(secretKey, new SecureRandom());
    }

    /** Mit wählbarer Zufallsquelle (Tests). */
    PasswordResetCodeHasher(String secretKey, Random random) {
        if (secretKey == null || secretKey.isBlank()) {
            throw new IllegalStateException("secret_key must be set (used to derive the password reset code pepper)");
        }
        this.random = random;
        this.pepper = hmac(secretKey.getBytes(StandardCharsets.UTF_8), PEPPER_LABEL);
    }

    /** Neuer zufälliger Code (6 Ziffern). */
    public String newCode() {
        return format(random.nextInt(CODE_RANGE));
    }

    /**
     * Neuer Code für den Nutzer, dessen Hash sich von {@code replacedHash} unterscheidet: Ein zufällig gleich gezogener
     * Code würde den gerade ersetzten wieder gültig machen (Wahrscheinlichkeit 1:10⁶), daher dann neu ziehen.
     */
    public String newCode(Long userId, String replacedHash) {
        String code;
        do {
            code = newCode();
        } while (replacedHash != null && matches(replacedHash, userId, code));
        return code;
    }

    /**
     * Zahl 0…999999 als 6-stelliger Code mit führenden Nullen. {@link Locale#ROOT}: sonst ergäbe eine JVM-Locale mit
     * eigenen Ziffern (z. B. ar-EG) Codes, die {@link #isWellFormed} und die App ablehnen.
     */
    public static String format(int value) {
        if (value < 0 || value >= CODE_RANGE) {
            throw new IllegalArgumentException("code value out of range");
        }
        return String.format(Locale.ROOT, "%06d", value);
    }

    /** Formal gültig = genau 6 Ziffern 0–9. */
    public static boolean isWellFormed(String code) {
        return code != null && CODE_FORMAT.matcher(code).matches();
    }

    /** Speicher-Hash des Codes für den Nutzer (Hex, 64 Zeichen). */
    public String hash(Long userId, String code) {
        return HexFormat.of().formatHex(hmac(pepper, userId + ":" + code));
    }

    /** Prüft in konstanter Zeit, ob {@code code} zum gespeicherten Hash passt; formal ungültige Codes passen nie. */
    public boolean matches(String storedHash, Long userId, String code) {
        if (!isWellFormed(code) || storedHash == null) {
            return false;
        }
        return MessageDigest.isEqual(storedHash.getBytes(StandardCharsets.US_ASCII),
                hash(userId, code).getBytes(StandardCharsets.US_ASCII));
    }

    private static byte[] hmac(byte[] key, String message) {
        try {
            var mac = Mac.getInstance(HMAC);
            mac.init(new SecretKeySpec(key, HMAC));
            return mac.doFinal(message.getBytes(StandardCharsets.UTF_8));
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("HmacSHA256 not available", e);
        }
    }
}
