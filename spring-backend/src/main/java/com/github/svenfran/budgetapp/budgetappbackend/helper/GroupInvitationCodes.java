package com.github.svenfran.budgetapp.budgetappbackend.helper;

import com.github.svenfran.budgetapp.budgetappbackend.exceptions.GroupInvitationDecryptionException;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import javax.crypto.Cipher;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.HexFormat;
import java.util.Locale;
import java.util.Optional;
import java.util.Random;
import java.util.regex.Pattern;

/**
 * Einladungscodes für Gruppen (DIV-125): erzeugt sie, normalisiert Eingaben und leitet Lookup-Hash und verschlüsselten
 * Speicherwert ab.
 *
 * <ul>
 *   <li>Code = 8 Zeichen aus {@value #ALPHABET} (31 Zeichen ohne die verwechselbaren {@code 0 O 1 I L}, ≈ 39,6 Bit),
 *       aus {@link SecureRandom}; Anzeige als {@code XXXX-XXXX}.</li>
 *   <li>Eingabe-Normalisierung: Großschreibung, Whitespace und Bindestriche (auch Unicode-Dashes) entfernen, danach
 *       genau 8 Zeichen des Alphabets – sonst ungültig.</li>
 *   <li>Lookup-Hash = {@code HMAC-SHA256(pepper, normalisierterCode)} als Hex (64 Zeichen); Pepper wie bei
 *       {@link RefreshTokenHasher} aus {@code secret_key} mit eigenem Label abgeleitet.</li>
 *   <li>Speicherwert = AES-256-GCM, Schlüssel ebenfalls aus {@code secret_key} abgeleitet, 12-Byte-Zufalls-IV je
 *       Verschlüsselung, 128-Bit-Tag, Gruppen-ID als AAD (ein Ciphertext lässt sich nicht auf eine andere Gruppe
 *       umhängen). Ergebnis: Base64(IV ‖ Ciphertext ‖ Tag). Damit kann der Admin den Code erneut anzeigen (E1).</li>
 * </ul>
 * Eine Rotation von {@code secret_key} macht Lookup und Entschlüsselung offener Einladungen unbrauchbar (F4).
 * Codes, Hashes und Ciphertexte erscheinen in keiner Exception-Message.
 */
@Component
public class GroupInvitationCodes {

    static final String ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
    static final int CODE_LENGTH = 8;

    private static final String HMAC = "HmacSHA256";
    private static final String LOOKUP_LABEL = "divvy-group-invitation-lookup-v1";
    private static final String ENCRYPTION_LABEL = "divvy-group-invitation-enc-v1";
    private static final String CIPHER = "AES/GCM/NoPadding";
    private static final int IV_BYTES = 12;
    private static final int TAG_BITS = 128;

    /** Whitespace, Unicode-Leerzeichen, Bindestrich, Unicode-Dashes (U+2010–U+2015) und Minus (U+2212). */
    private static final Pattern SEPARATORS = Pattern.compile("[\\s\\p{Z}\\-\\u2010-\\u2015\\u2212]");

    private final Random codeRandom;
    private final SecureRandom ivRandom = new SecureRandom();
    private final byte[] lookupPepper;
    private final SecretKeySpec encryptionKey;

    @Autowired
    public GroupInvitationCodes(@Value("${secret_key}") String secretKey) {
        this(secretKey, new SecureRandom());
    }

    /** Mit wählbarer Zufallsquelle für die Codes (Tests); die IVs kommen immer aus {@link SecureRandom}. */
    GroupInvitationCodes(String secretKey, Random codeRandom) {
        if (secretKey == null || secretKey.isBlank()) {
            throw new IllegalStateException("secret_key must be set (used to derive the group invitation keys)");
        }
        var secret = secretKey.getBytes(StandardCharsets.UTF_8);
        this.codeRandom = codeRandom;
        this.lookupPepper = hmac(secret, LOOKUP_LABEL);
        this.encryptionKey = new SecretKeySpec(hmac(secret, ENCRYPTION_LABEL), "AES");
    }

    /** Neuer zufälliger Code, normalisiert (8 Zeichen, ohne Trennstrich). */
    public String newCode() {
        var code = new StringBuilder(CODE_LENGTH);
        for (int i = 0; i < CODE_LENGTH; i++) {
            code.append(ALPHABET.charAt(codeRandom.nextInt(ALPHABET.length())));
        }
        return code.toString();
    }

    /** Normalisierte Eingabe oder leer, wenn sie danach nicht genau 8 Zeichen des Alphabets enthält. */
    public static Optional<String> normalize(String input) {
        if (input == null) {
            return Optional.empty();
        }
        var normalized = SEPARATORS.matcher(input.toUpperCase(Locale.ROOT)).replaceAll("");
        return isWellFormed(normalized) ? Optional.of(normalized) : Optional.empty();
    }

    /** Anzeigeformat {@code XXXX-XXXX} eines normalisierten Codes. */
    public static String format(String normalized) {
        if (!isWellFormed(normalized)) {
            throw new IllegalArgumentException("not a normalized invitation code");
        }
        return normalized.substring(0, CODE_LENGTH / 2) + "-" + normalized.substring(CODE_LENGTH / 2);
    }

    /** Lookup-Hash eines normalisierten Codes (Hex, 64 Zeichen). */
    public String hash(String normalized) {
        return HexFormat.of().formatHex(hmac(lookupPepper, normalized));
    }

    /** Verschlüsselter Speicherwert eines normalisierten Codes, gebunden an die Gruppe. */
    public String encrypt(long groupId, String normalized) {
        try {
            var iv = new byte[IV_BYTES];
            ivRandom.nextBytes(iv);
            var cipher = Cipher.getInstance(CIPHER);
            cipher.init(Cipher.ENCRYPT_MODE, encryptionKey, new GCMParameterSpec(TAG_BITS, iv));
            cipher.updateAAD(aad(groupId));
            var encrypted = cipher.doFinal(normalized.getBytes(StandardCharsets.US_ASCII));
            return Base64.getEncoder().encodeToString(ByteBuffer.allocate(iv.length + encrypted.length)
                    .put(iv).put(encrypted).array());
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("AES-GCM not available", e);
        }
    }

    /**
     * Entschlüsselt den Speicherwert der Gruppe.
     *
     * @throws GroupInvitationDecryptionException bei anderem Schlüssel, manipuliertem oder beschädigtem Wert, falscher
     *                                            Gruppe oder einem Klartext, der kein gültiger Code ist
     */
    public String decrypt(long groupId, String encrypted) {
        byte[] bytes;
        try {
            bytes = Base64.getDecoder().decode(encrypted);
        } catch (IllegalArgumentException | NullPointerException e) {
            throw new GroupInvitationDecryptionException();
        }
        if (bytes.length < IV_BYTES + TAG_BITS / 8) {
            throw new GroupInvitationDecryptionException();
        }
        try {
            var cipher = Cipher.getInstance(CIPHER);
            cipher.init(Cipher.DECRYPT_MODE, encryptionKey, new GCMParameterSpec(TAG_BITS, bytes, 0, IV_BYTES));
            cipher.updateAAD(aad(groupId));
            var plain = new String(cipher.doFinal(bytes, IV_BYTES, bytes.length - IV_BYTES), StandardCharsets.US_ASCII);
            if (!isWellFormed(plain)) {
                throw new GroupInvitationDecryptionException();
            }
            return plain;
        } catch (GeneralSecurityException e) {
            throw new GroupInvitationDecryptionException(e);
        }
    }

    private static boolean isWellFormed(String normalized) {
        if (normalized == null || normalized.length() != CODE_LENGTH) {
            return false;
        }
        for (int i = 0; i < normalized.length(); i++) {
            if (ALPHABET.indexOf(normalized.charAt(i)) < 0) {
                return false;
            }
        }
        return true;
    }

    private static byte[] aad(long groupId) {
        return ("group:" + groupId).getBytes(StandardCharsets.US_ASCII);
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
