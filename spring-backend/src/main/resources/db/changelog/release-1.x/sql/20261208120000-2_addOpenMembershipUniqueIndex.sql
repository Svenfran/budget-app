-- DIV-132: höchstens eine offene Historienzeile je (Gruppe, Nutzer) (Changeset 20261208120000-2, DIV-131 V0-1).
-- Wird auch von OpenMembershipUniqueIndexIntegrationSpec ausgeführt – als ein einziger Befehl (DO-Block), daher keine
-- Semikolon-Aufteilung. Erst prüfen, dann den Index anlegen: Ohne die Prüfung bräche Postgres beim Anlegen ebenfalls ab,
-- aber ohne fachliche Meldung. Zeilen ohne Gruppe (group_id NULL, Kontolöschung des Owners) zählen nicht, der Index
-- erfasst sie wegen der NULL-Semantik ohnehin nicht. Meldung nur mit Anzahl und IDs.
DO $$
DECLARE
    anzahl integer;
    paare text;
BEGIN
    SELECT count(*), string_agg(x.group_id || ':' || x.user_id, ',' ORDER BY x.group_id, x.user_id) INTO anzahl, paare
      FROM (SELECT group_id, user_id
              FROM group_membership_history
             WHERE membership_end IS NULL AND group_id IS NOT NULL
             GROUP BY group_id, user_id
            HAVING count(*) > 1) x;
    IF anzahl > 0 THEN
        RAISE EXCEPTION 'DIV-132: % (Gruppe, Nutzer)-Paare mit mehr als einer offenen Historienzeile: %', anzahl, paare;
    END IF;

    CREATE UNIQUE INDEX uq_group_membership_history_open ON group_membership_history (group_id, user_id)
        WHERE membership_end IS NULL;
END $$;
