// Lokaler SQL-Schritt (DIV-147, Plan 3.3, Entscheidung E1): setzt den Beginn der offenen MEMBER-Mitgliedschaft von
// Anna/Clara in einer Demo-Gruppe auf den Gruppenbeginn. Eine Transaktion: erst die Gruppenzeile sperren (FOR UPDATE,
// Owner/Gruppenbeginn/Name müssen stimmen), dann ein atomar bedingtes UPDATE mit Rowcount genau 1, sonst ROLLBACK.
// Nur nach erfolgreicher DB-Zuordnungsprüfung (db-link-check) und nur auf dem lokalen Container.

export class BackdateError extends Error {
    constructor(message) {
        super(`Mitgliedschaftsbeginn nicht gesetzt: ${message}`);
        this.name = 'BackdateError';
    }
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function id(value, what) {
    if (!Number.isInteger(value) || value <= 0) throw new BackdateError(`${what} ist keine gültige Id`);
    return value;
}

/**
 * SQL-Skript (psql) aus validierten Werten. Der Gruppenname steht nur als psql-Variable :'name' im Skript.
 * Ergebniszeile: "RESULT updated" | "RESULT group-mismatch" | "RESULT rowcount".
 */
export function buildBackdateSql({ groupId, ownerId, userId, startDate }) {
    id(groupId, 'Gruppen-Id');
    id(ownerId, 'Owner-Id');
    id(userId, 'User-Id');
    if (typeof startDate !== 'string' || !ISO_DATE.test(startDate)) throw new BackdateError('Gruppenbeginn ist kein Datum');
    return [
        'BEGIN;',
        `SELECT count(*) = 1 AS group_locked FROM (SELECT id FROM group_details WHERE id = ${groupId} AND owner_id = ${ownerId} `
            + `AND start_date = '${startDate}' AND name = :'name' FOR UPDATE) locked \\gset`,
        '\\if :group_locked',
        `  WITH updated AS (UPDATE group_membership_history SET membership_start = '${startDate} 00:00:00' `
            + `WHERE group_id = ${groupId} AND user_id = ${userId} AND type = 'MEMBER' AND membership_end IS NULL `
            + `AND membership_start > '${startDate}' `
            + `AND NOT EXISTS (SELECT 1 FROM cart WHERE group_id = ${groupId} AND user_id = ${userId}) `
            + `AND (SELECT count(*) FROM group_membership_history WHERE group_id = ${groupId} AND user_id = ${userId}) = 1 `
            + 'RETURNING 1) SELECT count(*) = 1 AS row_updated FROM updated \\gset',
        '  \\if :row_updated',
        '    COMMIT;',
        '    \\echo RESULT updated',
        '  \\else',
        '    ROLLBACK;',
        '    \\echo RESULT rowcount',
        '  \\endif',
        '\\else',
        '  ROLLBACK;',
        '  \\echo RESULT group-mismatch',
        '\\endif',
        ''
    ].join('\n');
}

/**
 * Führt den Schritt aus und prüft das Ergebnis.
 * @param {{ executor: (sql: string, vars: Record<string,string>) => Promise<string>, groupId: number, ownerId: number,
 *   userId: number, startDate: string, groupName: string }} options
 */
export async function backdateMembership({ executor, groupId, ownerId, userId, startDate, groupName }) {
    if (typeof groupName !== 'string' || groupName === '') throw new BackdateError('Gruppenname fehlt');
    const sql = buildBackdateSql({ groupId, ownerId, userId, startDate });
    const output = await executor(sql, { name: groupName });
    const result = output.split(/\r?\n/).map(l => l.trim()).filter(l => l.startsWith('RESULT ')).at(-1);
    switch (result) {
        case 'RESULT updated': return;
        case 'RESULT group-mismatch':
            throw new BackdateError(`Gruppe ${groupId} passt nicht (Owner, Gruppenbeginn oder Name abweichend) – ROLLBACK`);
        case 'RESULT rowcount':
            throw new BackdateError(`keine eindeutige offene MEMBER-Zeile ohne Ausgaben für Nutzer ${userId} in Gruppe ${groupId} – ROLLBACK`);
        default:
            throw new BackdateError('unerwartete Ausgabe von psql');
    }
}
