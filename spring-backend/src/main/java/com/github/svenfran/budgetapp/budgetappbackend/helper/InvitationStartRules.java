package com.github.svenfran.budgetapp.budgetappbackend.helper;

import com.github.svenfran.budgetapp.budgetappbackend.constants.InvitationStartResult;

import java.time.LocalDate;
import java.util.Comparator;
import java.util.List;

/**
 * Ermittelt den Beginn einer neuen Mitgliedschaft beim Beitritt per Code (DIV-134, E19). Rein und ohne Abhängigkeiten;
 * nur für Nicht-Mitglieder aufzurufen (aktive Mitglieder und der Owner werden vorher abgewiesen). Alle Vergleiche auf
 * UTC-Tagen, nie auf Zeitstempeln: ein Beginn am Austrittstag ist zulässig (E2), obwohl er um 00:00 vor dem
 * Austrittszeitpunkt liegt.
 * <ol>
 *   <li>Konsistenz der bisherigen Zeiträume des Nutzers in der Gruppe, für alle Codes (auch „ab Beitritt“): keine
 *       offene Zeile, kein fehlender Beginn, kein Ende vor dem Beginn, keine echte Überlappung, kein Ende nach heute.
 *       Sonst {@link StartResolution#invalid ungültig} ohne Alternative.</li>
 *   <li>Code „ab Beitritt“ ({@code fixed == null}): Beginn heute.</li>
 *   <li>Festes Datum außerhalb {@code [groupStart, today]}: ungültig.</li>
 *   <li>Festes Datum ab {@code max(groupStart, lastEnd)}: dieses Datum, sonst Konflikt mit Beginn heute. Nie auf
 *       {@code lastEnd} anheben.</li>
 * </ol>
 */
public final class InvitationStartRules {

    private InvitationStartRules() {
    }

    /** Ein bisheriger Zeitraum als UTC-Tage; {@code null} ist erlaubt, damit Inkonsistenzen erkannt werden. */
    public record Period(LocalDate start, LocalDate end) {
    }

    /** Grund einer ungültigen Ermittlung, nur fürs Log. */
    public enum InvalidReason {
        OPEN_ROW_OF_NON_MEMBER, START_NULL, END_BEFORE_START, OVERLAP, END_AFTER_TODAY, FIXED_OUT_OF_RANGE;

        /** Wert für {@code reason=} im Log, z. B. {@code open_row_of_non_member}. */
        public String logValue() {
            return name().toLowerCase();
        }
    }

    /**
     * Ergebnis: entweder {@code invalidReason} gesetzt (alle anderen Felder {@code null}), oder {@code startResult} und
     * {@code effectiveStart}; bei {@link InvitationStartResult#CONFLICT_EARLIER_MEMBERSHIP} zusätzlich
     * {@code requestedStart} (Datum des Codes) und {@code previousMembershipEnd}.
     */
    public record StartResolution(InvalidReason invalidReason, InvitationStartResult startResult, LocalDate effectiveStart,
                             LocalDate requestedStart, LocalDate previousMembershipEnd) {

        static StartResolution invalid(InvalidReason reason) {
            return new StartResolution(reason, null, null, null, null);
        }

        public boolean isInvalid() {
            return invalidReason != null;
        }

        /** Bestätigung beim Beitritt nötig: bei jedem festen Datum, also bei {@code FIXED_DATE} und Konflikt. */
        public boolean confirmationRequired() {
            return startResult == InvitationStartResult.FIXED_DATE
                    || startResult == InvitationStartResult.CONFLICT_EARLIER_MEMBERSHIP;
        }
    }

    /**
     * @param fixed     Beteiligungsbeginn des Codes, {@code null} = ab Beitritt
     * @param groupStart {@code group.startDate}
     * @param today     heutiger UTC-Tag
     * @param periods   alle Historienzeilen des Nutzers in der Gruppe, Reihenfolge beliebig
     */
    public static StartResolution resolve(LocalDate fixed, LocalDate groupStart, LocalDate today, List<Period> periods) {
        var invalid = checkConsistency(periods, today);
        if (invalid != null) {
            return StartResolution.invalid(invalid);
        }
        if (fixed == null) {
            return new StartResolution(null, InvitationStartResult.JOIN_DATE, today, null, null);
        }
        if (fixed.isBefore(groupStart) || fixed.isAfter(today)) {
            return StartResolution.invalid(InvalidReason.FIXED_OUT_OF_RANGE);
        }
        var lastEnd = periods.stream().map(Period::end).max(Comparator.naturalOrder()).orElse(null);
        var earliest = lastEnd != null && lastEnd.isAfter(groupStart) ? lastEnd : groupStart;
        if (!fixed.isBefore(earliest)) {
            return new StartResolution(null, InvitationStartResult.FIXED_DATE, fixed, null, null);
        }
        return new StartResolution(null, InvitationStartResult.CONFLICT_EARLIER_MEMBERSHIP, today, fixed, lastEnd);
    }

    private static InvalidReason checkConsistency(List<Period> periods, LocalDate today) {
        if (periods.stream().anyMatch(p -> p.end() == null)) {
            return InvalidReason.OPEN_ROW_OF_NON_MEMBER;
        }
        if (periods.stream().anyMatch(p -> p.start() == null)) {
            return InvalidReason.START_NULL;
        }
        if (periods.stream().anyMatch(p -> p.end().isBefore(p.start()))) {
            return InvalidReason.END_BEFORE_START;
        }
        // Sortiert und gegen das laufende Maximum der Enden: unabhängig von der Lieferreihenfolge, erkennt auch
        // enthaltene Zeiträume; Gleichheit (Austritt und Wiedereintritt am selben Tag) ist keine Überlappung.
        var sorted = periods.stream()
                .sorted(Comparator.comparing(Period::start).thenComparing(Period::end))
                .toList();
        LocalDate maxEnd = null;
        for (var period : sorted) {
            if (maxEnd != null && period.start().isBefore(maxEnd)) {
                return InvalidReason.OVERLAP;
            }
            if (maxEnd == null || period.end().isAfter(maxEnd)) {
                maxEnd = period.end();
            }
        }
        if (periods.stream().anyMatch(p -> p.end().isAfter(today))) {
            return InvalidReason.END_AFTER_TODAY;
        }
        return null;
    }
}
