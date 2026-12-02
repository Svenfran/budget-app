package com.github.svenfran.budgetapp.budgetappbackend.helper.export;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * Personennamen im Export einer Gruppe (DIV-124): Anzeigenamen sind nicht eindeutig, daher bekommen gleichnamige
 * Personen den Zusatz {@code " (#<userId>)"}. Dieselbe Regel und dieselbe Testmatrix hat das Frontend in
 * {@code ionic-frontend/src/app/service/member-label.ts} – Änderungen immer auf beiden Seiten.
 * <ol>
 *   <li>Schlüssel eines Namens: Leerraum am Rand nach {@link #EDGE_WHITESPACE} entfernt, dann ohne Locale klein
 *       geschrieben ({@link Locale#ROOT}). Leerraum innerhalb des Namens zählt mit.</li>
 *   <li>Haben mindestens zwei IDs denselben Schlüssel, bekommen alle den Zusatz, sonst bleibt der Name unverändert.</li>
 *   <li>Haben danach noch mindestens zwei IDs denselben Label-Schlüssel (ein Name sieht selbst wie ein Label aus,
 *       z. B. „Anna (#17)“), bekommen alle Beteiligten ein weiteres {@code " (#<userId>)"}, bis alle Labels eindeutig
 *       sind. Das endet, weil jede Runde die kollidierenden Labels um ihre jeweils eigene, verschiedene ID verlängert.</li>
 * </ol>
 */
public final class ExportUserNames {

    /**
     * Leerraum am Rand als feste, ausgeschriebene Zeichenmenge – identisch zu {@code member-label.ts} im Frontend (dort
     * dieselbe Klasse). Bewusst weder {@link String#trim()} (nur bis U+0020) noch {@code \p{IsWhite_Space}} (enthält
     * U+0085, aber nicht U+FEFF): U+0085 (NEL) gehört nicht dazu.
     */
    static final String WHITESPACE_CLASS =
            "[\\u0009-\\u000D\\u0020\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF]";
    private static final Pattern EDGE_WHITESPACE =
            Pattern.compile("^" + WHITESPACE_CLASS + "+|" + WHITESPACE_CLASS + "+$");

    private ExportUserNames() {
    }

    /**
     * @param displayNamesById Anzeigename je User-ID (gelöschte Nutzer bereits übersetzt); die Reihenfolge bleibt erhalten
     * @return Label je User-ID in derselben Reihenfolge
     */
    public static Map<Long, String> labels(Map<Long, String> displayNamesById) {
        Map<Long, String> labels = new LinkedHashMap<>();
        Map<String, List<Long>> byKey = groupByKey(displayNamesById);
        displayNamesById.forEach((id, name) ->
                labels.put(id, byKey.get(key(name)).size() > 1 ? withSuffix(name, id) : name));

        Map<String, List<Long>> collisions = collisionsOf(labels);
        while (!collisions.isEmpty()) {
            collisions.values().forEach(ids -> ids.forEach(id -> labels.put(id, withSuffix(labels.get(id), id))));
            collisions = collisionsOf(labels);
        }
        return labels;
    }

    /** Kollisionsschlüssel (Schritt 1); paketweit sichtbar für die Spec. */
    static String key(String name) {
        return EDGE_WHITESPACE.matcher(name == null ? "" : name).replaceAll("").toLowerCase(Locale.ROOT);
    }

    private static Map<String, List<Long>> collisionsOf(Map<Long, String> labels) {
        Map<String, List<Long>> collisions = new HashMap<>();
        groupByKey(labels).forEach((key, ids) -> {
            if (ids.size() > 1) {
                collisions.put(key, ids);
            }
        });
        return collisions;
    }

    private static Map<String, List<Long>> groupByKey(Map<Long, String> namesById) {
        Map<String, List<Long>> byKey = new HashMap<>();
        namesById.forEach((id, name) -> byKey.computeIfAbsent(key(name), k -> new ArrayList<>()).add(id));
        return byKey;
    }

    private static String withSuffix(String label, Long id) {
        return label + " (#" + id + ")";
    }
}
