package com.github.svenfran.budgetapp.budgetappbackend.helper

import com.github.svenfran.budgetapp.budgetappbackend.helper.InvitationStartRules.InvalidReason
import com.github.svenfran.budgetapp.budgetappbackend.helper.InvitationStartRules.Period
import spock.lang.Specification

import java.time.LocalDate

import static com.github.svenfran.budgetapp.budgetappbackend.constants.InvitationStartResult.*
import static com.github.svenfran.budgetapp.budgetappbackend.helper.InvitationStartRules.InvalidReason.*

/** DIV-134 (E19): Ermittlung des Beteiligungsbeginns, Regeln aus R2 Kap. 8.1; Daten im Jahr 2026, Beitritt am 07.12. */
class InvitationStartRulesSpec extends Specification {

    static final LocalDate GRUPPENBEGINN = tag('01.01.')
    static final LocalDate HEUTE = tag('07.12.')

    /** Anna aus AK2: vier abgeschlossene Zeiträume, letzter Austritt 15.11. */
    static final List<Period> ANNA = [zeitraum('01.01.', '15.02.'), zeitraum('01.03.', '30.04.'),
                                      zeitraum('01.06.', '31.07.'), zeitraum('01.09.', '15.11.')]

    def "AK2 (T10): Anna mit Code #code -> #ergebnis ab #beginn, Bestätigung #bestaetigung"() {
        when:
        def r = InvitationStartRules.resolve(fest, GRUPPENBEGINN, HEUTE, ANNA)

        then:
        !r.isInvalid()
        r.startResult() == ergebnis
        r.effectiveStart() == tag(beginn)
        r.confirmationRequired() == bestaetigung

        where:
        code          | fest          || ergebnis                    | beginn   | bestaetigung
        'ab Beitritt' | null          || JOIN_DATE                   | '07.12.' | false
        'fest 01.12.' | tag('01.12.') || FIXED_DATE                  | '01.12.' | true
        'fest 20.11.' | tag('20.11.') || FIXED_DATE                  | '20.11.' | true
        'fest 15.11.' | tag('15.11.') || FIXED_DATE                  | '15.11.' | true
        'fest 01.11.' | tag('01.11.') || CONFLICT_EARLIER_MEMBERSHIP | '07.12.' | true
        'fest 01.01.' | tag('01.01.') || CONFLICT_EARLIER_MEMBERSHIP | '07.12.' | true
    }

    def "T12: Konflikt beginnt heute, nie am letzten Austritt, und nennt angefordertes Datum und letzten Austritt"() {
        when:
        def r = InvitationStartRules.resolve(tag('01.11.'), GRUPPENBEGINN, HEUTE, ANNA.reverse())

        then:
        r.startResult() == CONFLICT_EARLIER_MEMBERSHIP
        r.effectiveStart() == HEUTE
        r.effectiveStart() != tag('15.11.')
        r.requestedStart() == tag('01.11.')
        r.previousMembershipEnd() == tag('15.11.')
        r.invalidReason() == null
    }

    def "Ohne Konflikt bleiben requestedStart und previousMembershipEnd leer (#ergebnis)"() {
        when:
        def r = InvitationStartRules.resolve(fest, GRUPPENBEGINN, HEUTE, ANNA)

        then:
        r.startResult() == ergebnis
        r.requestedStart() == null
        r.previousMembershipEnd() == null

        where:
        fest          || ergebnis
        null          || JOIN_DATE
        tag('20.11.') || FIXED_DATE
    }

    def "AK3 (T14): wiederverwendbarer Code ab 01.10. für #person -> #ergebnis ab #beginn"() {
        when:
        def r = InvitationStartRules.resolve(tag('01.10.'), GRUPPENBEGINN, HEUTE, zeitraeume)

        then:
        !r.isInvalid()
        r.startResult() == ergebnis
        r.effectiveStart() == tag(beginn)
        r.confirmationRequired()

        where:
        person                   | zeitraeume                       || ergebnis                    | beginn
        'Anna (Austritt 15.11.)' | ANNA                             || CONFLICT_EARLIER_MEMBERSHIP | '07.12.'
        'Ben (nie Mitglied)'     | []                               || FIXED_DATE                  | '01.10.'
        'Clara (Austritt 15.08.)' | [zeitraum('01.03.', '15.08.')]  || FIXED_DATE                  | '01.10.'
        'David (Austritt 01.10.)' | [zeitraum('01.03.', '01.10.')]  || FIXED_DATE                  | '01.10.'
        'Erik (Austritt 20.10.)' | [zeitraum('01.03.', '20.10.')]   || CONFLICT_EARLIER_MEMBERSHIP | '07.12.'
    }

    def "T7/T9: ab Beitritt beim #fall beginnt heute ohne Bestätigung"() {
        when:
        def r = InvitationStartRules.resolve(null, GRUPPENBEGINN, HEUTE, zeitraeume)

        then:
        r.startResult() == JOIN_DATE
        r.effectiveStart() == HEUTE
        !r.confirmationRequired()

        where:
        fall              | zeitraeume
        'Erstbeitritt'    | []
        'Wiedereintritt'  | [zeitraum('01.03.', '15.11.')]
        'Austritt heute'  | [zeitraum('01.03.', '07.12.')]
    }

    def "Festes Datum gleich Gruppenbeginn ohne frühere Mitgliedschaft ist zulässig"() {
        given: 'Gruppenbeginn 01.06., Datum des Codes = Gruppenbeginn'
        def r = InvitationStartRules.resolve(tag('01.06.'), tag('01.06.'), HEUTE, [])

        expect:
        r.startResult() == FIXED_DATE
        r.effectiveStart() == tag('01.06.')
    }

    def "T38: festes Datum #fall -> INVALID(FIXED_OUT_OF_RANGE) ohne Alternative"() {
        when:
        def r = InvitationStartRules.resolve(fest, tag('01.03.'), HEUTE, [])

        then:
        r.isInvalid()
        r.invalidReason() == FIXED_OUT_OF_RANGE
        r.startResult() == null
        r.effectiveStart() == null
        !r.confirmationRequired()

        where:
        fall                  | fest
        'vor Gruppenbeginn'   | tag('28.02.')
        'nach heute (morgen)' | tag('08.12.')
    }

    def "T38: inkonsistente Historie (#fall) ist für #code ungültig: #grund"() {
        when:
        def r = InvitationStartRules.resolve(fest, GRUPPENBEGINN, HEUTE, zeitraeume)

        then:
        r.isInvalid()
        r.invalidReason() == grund
        r.startResult() == null
        r.effectiveStart() == null
        r.requestedStart() == null
        r.previousMembershipEnd() == null

        where:
        [fall, zeitraeume, grund, code, fest] << [
                [['offene Zeile', [zeitraum('01.03.', null)], OPEN_ROW_OF_NON_MEMBER],
                 ['Beginn fehlt', [new Period(null, tag('15.11.'))], START_NULL],
                 ['Ende vor Beginn', [zeitraum('15.11.', '01.11.')], END_BEFORE_START],
                 ['echte Überlappung', [zeitraum('01.03.', '30.04.'), zeitraum('15.04.', '31.05.')], OVERLAP],
                 ['Ende nach heute', [zeitraum('01.03.', '08.12.')], END_AFTER_TODAY]],
                [['ab Beitritt', null], ['fest 01.10.', tag('01.10.')]]
        ].combinations().collect { fallTeil, codeTeil -> fallTeil + codeTeil }
    }

    def "T38: Austritt und Wiedereintritt am selben Tag sind keine Überlappung (#reihenfolge)"() {
        when:
        def r = InvitationStartRules.resolve(tag('20.11.'), GRUPPENBEGINN, HEUTE, zeitraeume)

        then:
        !r.isInvalid()
        r.startResult() == FIXED_DATE
        r.effectiveStart() == tag('20.11.')

        where:
        reihenfolge | zeitraeume
        'sortiert'  | [zeitraum('01.03.', '15.11.'), zeitraum('15.11.', '18.11.')]
        'umgekehrt' | [zeitraum('15.11.', '18.11.'), zeitraum('01.03.', '15.11.')]
    }

    def "T38 (F-001): taggleicher und längerer Zeitraum am selben Starttag nach einem Zeitraum bis zu diesem Tag sind gültig (#reihenfolge)"() {
        when:
        def r = InvitationStartRules.resolve(null, GRUPPENBEGINN, HEUTE, zeitraeume)

        then:
        !r.isInvalid()
        r.startResult() == JOIN_DATE

        where:
        reihenfolge  | zeitraeume
        'aufsteigend' | [zeitraum('01.10.', '10.11.'), zeitraum('10.11.', '10.11.'), zeitraum('10.11.', '20.11.')]
        'umgekehrt'   | [zeitraum('10.11.', '20.11.'), zeitraum('10.11.', '10.11.'), zeitraum('01.10.', '10.11.')]
    }

    def "T38 (F-001): echte Überschneidung (#fall) ist in jeder Reihenfolge ungültig (#reihenfolge)"() {
        when:
        def r = InvitationStartRules.resolve(null, GRUPPENBEGINN, HEUTE, reihenfolge == 'umgekehrt' ? zeitraeume.reverse() : zeitraeume)

        then:
        r.invalidReason() == OVERLAP

        where:
        [fall, zeitraeume, reihenfolge] << [
                [['enthaltener Zeitraum', [zeitraum('01.10.', '30.10.'), zeitraum('15.10.', '20.10.')]],
                 ['gleicher Starttag', [zeitraum('01.10.', '20.10.'), zeitraum('01.10.', '05.10.')]]],
                ['wie geliefert', 'umgekehrt']
        ].combinations().collect { fallTeil, reihenfolge -> fallTeil + [reihenfolge] }
    }

    def "Grund fürs Log: #grund -> #wert"() {
        expect:
        grund.logValue() == wert

        where:
        grund                  || wert
        OPEN_ROW_OF_NON_MEMBER || 'open_row_of_non_member'
        FIXED_OUT_OF_RANGE     || 'fixed_out_of_range'
    }

    private static LocalDate tag(String tagMonat) {
        def (t, m) = tagMonat.tokenize('.')*.toInteger()
        LocalDate.of(2026, m, t)
    }

    private static Period zeitraum(String von, String bis) {
        new Period(tag(von), bis == null ? null : tag(bis))
    }
}
