-- DIV-132: Gruppenbeginn start_date und technischer Zeitpunkt created_at (Changeset 20261208120000-1).
-- Wird auch von GroupStartDateMigrationIntegrationSpec ausgeführt – als ein einziger Befehl (DO-Block), daher keine
-- Semikolon-Aufteilung. Erst prüfen, dann schreiben; jeder Abbruch rollt das ganze Changeset zurück (DIV-131 V0-2:
-- keine Ersatzregel, Einzelfallentscheidung).
--
-- start_date = frühester Tag aus Erstellung der Gruppe, Mitgliedschaftsbeginn (offene und beendete Zeilen) und Kaufdatum
-- (alle Carts inkl. Ausgleichszahlungen und gelöschter). least() ignoriert NULL; nur wenn alle drei fehlen, bleibt NULL.
-- Die Zeitstempel sind ohne Zeitzone gespeichert (JVM in UTC), der Cast nimmt den gespeicherten Tag. Verglichen wird mit
-- dem UTC-Tag der Migration, unabhängig von der Session-Zeitzone. Meldungen nur mit Anzahlen und IDs.
DO $$
DECLARE
    anzahl integer;
    ids text;
BEGIN
    -- 1. Backfill ohne gültigen Wert (NULL oder nach dem UTC-Tag der Migration)
    SELECT count(*), string_agg(x.id::text, ',' ORDER BY x.id) INTO anzahl, ids
      FROM (SELECT g.id,
                   least(cast(g.date_created AS date),
                         (SELECT min(cast(h.membership_start AS date))
                            FROM group_membership_history h WHERE h.group_id = g.id),
                         (SELECT min(c.date_purchased) FROM cart c WHERE c.group_id = g.id)) AS s
              FROM group_details g) x
     WHERE x.s IS NULL OR x.s > cast(now() AT TIME ZONE 'UTC' AS date);
    IF anzahl > 0 THEN
        RAISE EXCEPTION 'DIV-132: % Gruppen ohne gültigen Gruppenbeginn (NULL oder in der Zukunft): Gruppen %', anzahl, ids;
    END IF;

    -- 2. Historienzeilen ohne Beginn (created_at NOT NULL wäre nicht befüllbar, V0-3)
    SELECT count(*), string_agg(id::text, ',' ORDER BY id) INTO anzahl, ids
      FROM group_membership_history WHERE membership_start IS NULL;
    IF anzahl > 0 THEN
        RAISE EXCEPTION 'DIV-132: % Historienzeilen ohne membership_start: Zeilen %', anzahl, ids;
    END IF;

    UPDATE group_details g
       SET start_date = least(
               cast(g.date_created AS date),
               (SELECT min(cast(h.membership_start AS date)) FROM group_membership_history h WHERE h.group_id = g.id),
               (SELECT min(c.date_purchased) FROM cart c WHERE c.group_id = g.id));

    UPDATE group_membership_history SET created_at = membership_start;
END $$;
