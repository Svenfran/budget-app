package com.github.svenfran.budgetapp.budgetappbackend.helper

import spock.lang.Specification

/** Reset-Codes und ihr HMAC-Hash (DIV-121). Nur Dummy-Secrets; Zufall über einen gestubbten Random. */
class PasswordResetCodeHasherSpec extends Specification {

    private static final String SECRET = 'dummy-secret-for-unit-tests'

    def hasher = new PasswordResetCodeHasher(SECRET)

    def "Wert #wert wird zum Code '#code' (führende Nullen)"() {
        expect:
        PasswordResetCodeHasher.format(wert) == code

        where:
        wert   || code
        0      || '000000'
        7      || '000007'
        42917  || '042917'
        999999 || '999999'
    }

    // Regression Codex-Review 2, F-004: Locale mit eigenen Ziffern darf keine Codes erzeugen, die isWellFormed ablehnt
    def "Code besteht unabhängig von der JVM-Locale aus ASCII-Ziffern"() {
        given:
        def vorher = Locale.getDefault()
        Locale.setDefault(Locale.forLanguageTag('ar-EG-u-nu-arab'))

        when:
        def code = PasswordResetCodeHasher.format(42917)

        then:
        code == '042917'
        PasswordResetCodeHasher.isWellFormed(code)

        cleanup:
        Locale.setDefault(vorher)
    }

    def "Wert außerhalb 0…999999 (#wert) ist kein Code"() {
        when:
        PasswordResetCodeHasher.format(wert)

        then:
        thrown(IllegalArgumentException)

        where:
        wert << [-1, 1_000_000]
    }

    def "Neuer Code kommt aus der Zufallsquelle (Bereich 0…999999) und behält führende Nullen"() {
        given:
        def random = Mock(Random)
        def gestubbt = new PasswordResetCodeHasher(SECRET, random)

        when:
        def code = gestubbt.newCode()

        then:
        1 * random.nextInt(1_000_000) >> 7
        code == '000007'
    }

    def "Neuer Code gleich dem ersetzten wird verworfen und neu gezogen (Review 2, F-002)"() {
        given:
        def random = Mock(Random)
        def gestubbt = new PasswordResetCodeHasher(SECRET, random)
        def ersetzt = gestubbt.hash(17L, '123456')

        when:
        def code = gestubbt.newCode(17L, ersetzt)

        then:
        2 * random.nextInt(1_000_000) >>> [123456, 654321]
        code == '654321'
    }

    def "Ohne ersetzten Code bzw. bei anderem Nutzer wird nicht neu gezogen"() {
        given:
        def random = Mock(Random)
        def gestubbt = new PasswordResetCodeHasher(SECRET, random)

        when:
        def ohne = gestubbt.newCode(17L, null)
        def andererNutzer = gestubbt.newCode(17L, gestubbt.hash(18L, '123456'))

        then:
        2 * random.nextInt(1_000_000) >> 123456
        ohne == '123456'
        andererNutzer == '123456'
    }

    def "Hash ist deterministisch, 64 Hex-Zeichen, ungleich dem Code und hängt von der User-Id ab"() {
        when:
        def hash = hasher.hash(1L, '042917')

        then:
        hash ==~ /[0-9a-f]{64}/
        hash == hasher.hash(1L, '042917')
        hash != '042917'
        hash != hasher.hash(2L, '042917')
        hash != hasher.hash(1L, '042918')
    }

    def "Anderes Secret (Pepper) ergibt einen anderen Hash"() {
        expect:
        new PasswordResetCodeHasher('anderes-dummy-secret').hash(1L, '042917') != hasher.hash(1L, '042917')
    }

    def "Fehlendes Secret verhindert den Start"() {
        when:
        new PasswordResetCodeHasher(secret)

        then:
        thrown(IllegalStateException)

        where:
        secret << [null, '', '  ']
    }

    def "Passender Code wird erkannt"() {
        expect:
        hasher.matches(hasher.hash(1L, '042917'), 1L, '042917')
    }

    def "Code '#code' passt nicht (#fall)"() {
        given:
        def gespeichert = hasher.hash(1L, '042917')

        expect:
        !hasher.matches(gespeichert, 1L, code)

        where:
        fall                        | code
        'anderer Code'              | '042918'
        'ohne führende Null'        | '42917'
        'mit Leerzeichen'           | ' 042917'
        'sieben Ziffern'            | '0429170'
        'keine Ziffern'             | 'abcdef'
        'arabisch-indische Ziffern' | '٠٤٢٩١٧'
        'leer'                      | ''
        'null'                      | null
    }

    def "Ohne gespeicherten Hash passt kein Code"() {
        expect:
        !hasher.matches(null, 1L, '042917')
    }
}
