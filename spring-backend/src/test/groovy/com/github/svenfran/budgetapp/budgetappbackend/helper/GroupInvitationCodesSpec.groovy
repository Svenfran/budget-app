package com.github.svenfran.budgetapp.budgetappbackend.helper

import com.github.svenfran.budgetapp.budgetappbackend.exceptions.GroupInvitationDecryptionException
import spock.lang.Shared
import spock.lang.Specification

/** Einladungscodes für Gruppen (DIV-125): Erzeugung, Normalisierung, Lookup-Hash und AES-GCM. Nur Dummy-Secrets. */
class GroupInvitationCodesSpec extends Specification {

    private static final String SECRET = 'dummy-secret-for-unit-tests'
    private static final String CODE = 'K7MX9P4R'

    /** Zustandslos bis auf die Zufallsquellen; @Shared, weil die where-Closures sie verwenden. */
    @Shared
    def codes = new GroupInvitationCodes(SECRET)

    def "Neue Codes haben 8 Zeichen aus dem Alphabet ohne verwechselbare Zeichen"() {
        when:
        def neue = (1..500).collect { codes.newCode() }

        then:
        neue.every { it.length() == 8 }
        neue.every { code -> code.every { GroupInvitationCodes.ALPHABET.contains(it) } }
        neue.every { code -> !code.any { it in ['0', 'O', '1', 'I', 'L'] } }
        neue.toSet().size() > 490
    }

    def "Neuer Code kommt aus der Zufallsquelle"() {
        given:
        def random = Mock(Random)
        def gestubbt = new GroupInvitationCodes(SECRET, random)

        when:
        def code = gestubbt.newCode()

        then:
        8 * random.nextInt(31) >>> [0, 1, 2, 3, 28, 29, 30, 30]
        code == '2345XYZZ'
    }

    def "Eingabe (#fall) wird normalisiert"() {
        expect:
        GroupInvitationCodes.normalize(eingabe) == Optional.of(erwartet)

        where:
        fall                                 | eingabe              || erwartet
        'bereits normalisiert'               | 'K7MX9P4R'           || CODE
        'mit Bindestrich'                    | 'K7MX-9P4R'          || CODE
        'Kleinschreibung'                    | 'k7mx-9p4r'          || CODE
        'Leerzeichen innen und außen'        | ' K7MX 9P4R '        || CODE
        'Halbgeviertstrich (U+2013)'         | 'K7MX–9P4R'     || CODE
        'Geviertstrich, Leerzeichen und Tab' | 'K7MX— 9P4R\t'  || CODE
        'geschütztes Leerzeichen, Striche'   | 'K7 MX-9P-4R'   || CODE
    }

    def "Ungültige Eingabe (#fall) wird nicht normalisiert"() {
        expect:
        GroupInvitationCodes.normalize(eingabe) == Optional.empty()

        where:
        fall                      | eingabe
        'null'                    | null
        'leer'                    | ''
        'nur Trennzeichen'        | ' - '
        'zu kurz'                 | 'K7MX9P4'
        'zu lang'                 | 'K7MX9P4RA'
        'Null statt Buchstabe'    | 'K7MX9P40'
        'O'                       | 'K7MX9P4O'
        'Eins'                    | 'K7MX9P41'
        'I'                       | 'K7MX9P4I'
        'L'                       | 'K7MX9P4L'
        'Sonderzeichen'           | 'K7MX_P4R'
        'Umlaut'                  | 'K7MX9P4Ä'
    }

    def "Anzeigeformat sind zwei Viererblöcke mit Bindestrich"() {
        expect:
        GroupInvitationCodes.format(CODE) == 'K7MX-9P4R'
    }

    def "Anzeigeformat lehnt nicht normalisierte Codes ab"() {
        when:
        GroupInvitationCodes.format('K7MX-9P4R')

        then:
        thrown(IllegalArgumentException)
    }

    def "Lookup-Hash ist deterministisch, 64 Hex-Zeichen und hängt vom Secret ab"() {
        when:
        def hash = codes.hash(CODE)

        then:
        hash ==~ /[0-9a-f]{64}/
        codes.hash(CODE) == hash
        new GroupInvitationCodes(SECRET).hash(CODE) == hash
        codes.hash('K7MX9P4S') != hash
        new GroupInvitationCodes('anderes-dummy-secret').hash(CODE) != hash
    }

    def "Verschlüsselter Code lässt sich für dieselbe Gruppe wieder entschlüsseln"() {
        when:
        def verschluesselt = codes.encrypt(13L, CODE)

        then:
        !verschluesselt.contains(CODE)
        verschluesselt.length() <= 128
        codes.decrypt(13L, verschluesselt) == CODE
        new GroupInvitationCodes(SECRET).decrypt(13L, verschluesselt) == CODE
    }

    def "Zwei Verschlüsselungen desselben Codes unterscheiden sich (Zufalls-IV)"() {
        expect:
        codes.encrypt(13L, CODE) != codes.encrypt(13L, CODE)
    }

    def "Entschlüsselung scheitert ohne Code in der Meldung (#fall)"() {
        given:
        def verschluesselt = codes.encrypt(13L, CODE)

        when:
        entschluesseln(verschluesselt)

        then:
        def e = thrown(GroupInvitationDecryptionException)
        !e.message.contains(CODE)
        !e.message.contains(verschluesselt)

        where:
        fall                     | entschluesseln
        'andere Gruppe (AAD)'    | { String v -> codes.decrypt(14L, v) }
        'anderes Secret'         | { String v -> new GroupInvitationCodes('anderes-dummy-secret').decrypt(13L, v) }
        'manipulierter Wert'     | { String v -> codes.decrypt(13L, manipuliert(v)) }
        'kein Base64'            | { String v -> codes.decrypt(13L, '!!kein-base64!!') }
        'zu kurz'                | { String v -> codes.decrypt(13L, Base64.encoder.encodeToString(new byte[10])) }
        'null'                   | { String v -> codes.decrypt(13L, null) }
    }

    def "Leerer secret_key wird abgelehnt (#fall)"() {
        when:
        new GroupInvitationCodes(secret)

        then:
        thrown(IllegalStateException)

        where:
        fall    | secret
        'null'  | null
        'leer'  | '  '
    }

    private static String manipuliert(String verschluesselt) {
        def bytes = Base64.decoder.decode(verschluesselt)
        bytes[bytes.length - 1] = (byte) (bytes[bytes.length - 1] ^ 0x01)
        Base64.encoder.encodeToString(bytes)
    }
}
