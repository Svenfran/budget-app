import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { buildBackdateSql, backdateMembership, BackdateError } from '../src/membership-backdate.mjs';
import { dockerPsqlExecutor } from '../src/db-link-check.mjs';

const VALID = { groupId: 101, ownerId: 16, userId: 15, startDate: '2026-08-01' };

describe('SQL-Schritt Mitgliedschaftsbeginn', () => {
    test('eine Transaktion: erst Gruppensperre FOR UPDATE, dann bedingtes UPDATE, COMMIT nur bei genau einer Zeile', () => {
        const sql = buildBackdateSql(VALID);
        const begin = sql.indexOf('BEGIN;');
        const lock = sql.indexOf('FOR UPDATE');
        const update = sql.indexOf('UPDATE group_membership_history');
        const commit = sql.indexOf('COMMIT;');
        assert.ok(begin === 0 && begin < lock && lock < update && update < commit);
        assert.match(sql, /FROM group_details WHERE id = 101 AND owner_id = 16 AND start_date = '2026-08-01' AND name = :'name' FOR UPDATE/);
        assert.match(sql, /SET membership_start = '2026-08-01 00:00:00' WHERE group_id = 101 AND user_id = 15 AND type = 'MEMBER' AND membership_end IS NULL AND membership_start > '2026-08-01'/);
        assert.match(sql, /NOT EXISTS \(SELECT 1 FROM cart WHERE group_id = 101 AND user_id = 15\)/);
        assert.match(sql, /\(SELECT count\(\*\) FROM group_membership_history WHERE group_id = 101 AND user_id = 15\) = 1/);
        assert.match(sql, /count\(\*\) = 1 AS row_updated/);
        // ROLLBACK in beiden Fehlerzweigen, COMMIT nur im Erfolgszweig
        assert.equal((sql.match(/ROLLBACK;/g) ?? []).length, 2);
        assert.equal((sql.match(/COMMIT;/g) ?? []).length, 1);
    });

    test('nur validierte Werte: Ids positiv ganzzahlig, Datum YYYY-MM-DD', () => {
        for (const bad of [{ groupId: '101; DROP TABLE x' }, { ownerId: 0 }, { userId: 1.5 }, { startDate: "2026-08-01' OR '1'='1" }, { startDate: '01.08.2026' }]) {
            assert.throws(() => buildBackdateSql({ ...VALID, ...bad }), BackdateError, JSON.stringify(bad));
        }
    });

    test('der Gruppenname geht nur als psql-Variable an den Executor', async () => {
        let seen;
        await backdateMembership({ ...VALID, groupName: "Urlaub in Spanien ☀️'; DROP TABLE cart; --",
            executor: async (sql, vars) => { seen = { sql, vars }; return 'RESULT updated\n'; } });
        assert.ok(!seen.sql.includes('Urlaub'));
        assert.deepEqual(seen.vars, { name: "Urlaub in Spanien ☀️'; DROP TABLE cart; --" });
    });

    for (const [output, pattern] of [
        ['RESULT group-mismatch\n', /Owner, Gruppenbeginn oder Name abweichend\) – ROLLBACK/],
        ['RESULT rowcount\n', /keine eindeutige offene MEMBER-Zeile .* ROLLBACK/],
        ['', /unerwartete Ausgabe/]
    ]) {
        test(`Ergebnis "${output.trim() || '(leer)'}" → Abbruch`, async () => {
            await assert.rejects(backdateMembership({ ...VALID, groupName: 'X', executor: async () => output }), pattern);
        });
    }

    test('fehlender Gruppenname → Abbruch vor dem Executor', async () => {
        await assert.rejects(backdateMembership({ ...VALID, groupName: '', executor: () => assert.fail('Executor aufgerufen') }), BackdateError);
    });

    test('docker-Executor lehnt ungültige Variablennamen ab', async () => {
        const exec = dockerPsqlExecutor('budgetapp_dev_db');
        await assert.rejects(exec('SELECT 1;', { 'name; rm -rf /': 'x' }), /ungültiger Variablenname/);
    });
});
