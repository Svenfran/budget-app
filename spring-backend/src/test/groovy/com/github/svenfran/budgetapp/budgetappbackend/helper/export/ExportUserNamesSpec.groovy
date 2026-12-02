package com.github.svenfran.budgetapp.budgetappbackend.helper.export

import spock.lang.Specification

/**
 * Personennamen im Export (DIV-124): Zusatz „(#id)“ nur bei Namensgleichheit. Gemeinsame Testmatrix mit
 * {@code ionic-frontend/src/app/service/member-label.spec.ts} – Fälle und Erwartungen auf beiden Seiten identisch halten.
 */
class ExportUserNamesSpec extends Specification {

    def "Ohne Kollision bleiben die Namen unverändert, die Reihenfolge bleibt erhalten"() {
        expect:
        ExportUserNames.labels([3L: 'Cleo', 1L: 'Anna', 2L: 'Ben']) == [3L: 'Cleo', 1L: 'Anna', 2L: 'Ben']
        ExportUserNames.labels([3L: 'Cleo', 1L: 'Anna', 2L: 'Ben']).keySet().toList() == [3L, 1L, 2L]
    }

    def "Leere Eingabe ergibt ein leeres Ergebnis"() {
        expect:
        ExportUserNames.labels([:]) == [:]
    }

    def "Zwei gleiche Namen bekommen beide ihre ID, ein anderer Name bleibt ohne Zusatz"() {
        expect:
        ExportUserNames.labels([17L: 'Anna', 18L: 'Anna', 20L: 'Ben']) ==
                [17L: 'Anna (#17)', 18L: 'Anna (#18)', 20L: 'Ben']
    }

    def "Drei gleichnamige IDs bekommen jeweils ihre eigene ID"() {
        expect:
        ExportUserNames.labels([17L: 'Anna', 18L: 'Anna', 19L: 'Anna']) ==
                [17L: 'Anna (#17)', 18L: 'Anna (#18)', 19L: 'Anna (#19)']
    }

    def "Groß-/Kleinschreibung und Leerraum am Rand zählen nicht (#fall): Kollision mit 'Anna'"() {
        when:
        def labels = ExportUserNames.labels([1L: 'Anna', 2L: zweiter])

        then:
        labels == [1L: 'Anna (#1)', 2L: "${zweiter} (#2)".toString()]

        where:
        fall                     | zweiter
        'klein mit Leerzeichen'  | 'anna '
        'NBSP an beiden Rändern' | ' Anna '
        'Em Space vorn'          | ' Anna'
        'BOM vorn'               | '﻿Anna'
        'Tab und Zeilenumbruch'  | '\tAnna\n'
    }

    def "Keine Kollision bei innerem Leerraum oder NEL am Rand (#fall)"() {
        expect:
        ExportUserNames.labels([1L: 'Anna', 2L: zweiter]) == [1L: 'Anna', 2L: zweiter]

        where:
        fall                  | zweiter
        'Leerzeichen innen'   | 'An na'
        'NEL U+0085 am Rand'  | '\u0085Anna\u0085'
    }

    def "Kleinschreibung ohne Locale: #fall kollidiert: #kollision"() {
        when:
        def labels = ExportUserNames.labels([1L: erster, 2L: zweiter])

        then:
        (labels[1L] != erster) == kollision
        (labels[2L] != zweiter) == kollision

        where:
        fall                     | erster   | zweiter || kollision
        "'I' / 'i'"              | 'I'      | 'i'     || true
        "U+0130 (İ) / 'i'"       | 'İ' | 'i'     || false
    }

    def "Ein Name, der wie ein Label aussieht, wird trotzdem unterscheidbar"() {
        expect:
        ExportUserNames.labels([17L: 'Anna', 18L: 'Anna', 19L: 'Anna (#17)']) ==
                [17L: 'Anna (#17) (#17)', 18L: 'Anna (#18)', 19L: 'Anna (#17) (#19)']
    }

    def "Zwei gelöschte Nutzer (gleiches übersetztes Label) bekommen beide ihre ID"() {
        expect:
        ExportUserNames.labels([5L: 'Nutzer gelöscht', 6L: 'Nutzer gelöscht', 7L: 'Anna']) ==
                [5L: 'Nutzer gelöscht (#5)', 6L: 'Nutzer gelöscht (#6)', 7L: 'Anna']
    }

    def "Alle Labels sind eindeutig – auch bei mehrfach verschachtelten Label-Namen"() {
        when:
        def labels = ExportUserNames.labels([1L: 'A', 2L: 'A', 3L: 'A (#1)', 4L: 'A (#1) (#1)', 5L: 'a (#1) (#3)'])

        then:
        labels.values().collect { ExportUserNames.key(it) }.toSet().size() == 5
    }
}
