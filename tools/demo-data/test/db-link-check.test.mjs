import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { checkDbLink, buildLinkQuery, DbLinkError, dockerPsqlExecutor } from '../src/db-link-check.mjs';

const SESSIONS = [
    { userKey: 'ben', userId: 11, sessionId: 501, expectedName: 'Ben' },
    { userKey: 'anna', userId: 12, sessionId: 502, expectedName: 'Anna' },
    { userKey: 'clara', userId: 13, sessionId: 503, expectedName: 'Clara' }
];

/** Fake-Datenbank: wertet die Query nicht aus, sondern antwortet aus einer Tabelle wie psql -At. */
function fakeDb(rows) {
    const calls = [];
    const executor = async sql => {
        calls.push(sql);
        return rows.map(r => `${r.userId}|${r.count}|${r.name}`).join('\n') + '\n';
    };
    return { executor, calls };
}

function capture() {
    const lines = [];
    return { log: { info: l => lines.push(l), warn: l => lines.push(l), error: l => lines.push(l), debug: l => lines.push(l) }, lines };
}

const matching = () => [
    { userId: 11, count: 1, name: 'Ben' }, { userId: 12, count: 1, name: 'Anna' }, { userId: 13, count: 1, name: 'Clara' }
];

describe('DB-Zuordnungsprüfung', () => {
    test('passende Sessions → ok', async () => {
        const { executor } = fakeDb(matching());
        const { log, lines } = capture();
        await checkDbLink({ sessions: SESSIONS, executor, log });
        assert.match(lines.join('\n'), /DB-Zuordnung ok/);
    });

    for (const [why, patch] of [
        ['fremde oder fehlende Session', rows => { rows[1].count = 0; }],
        ['widerrufene/abgelaufene Session (zählt nicht)', rows => { rows[2].count = 0; }],
        ['abweichender Nutzername', rows => { rows[0].name = 'Sven'; }],
        ['Nutzer fehlt in der Datenbank', rows => { rows[0].name = ''; }],
        ['Zeile fehlt', rows => { rows.pop(); }]
    ]) {
        test(`${why} → Abbruch`, async () => {
            const rows = matching();
            patch(rows);
            const { executor } = fakeDb(rows);
            await assert.rejects(checkDbLink({ sessions: SESSIONS, executor, log: capture().log }), DbLinkError);
        });
    }

    test('Query ist lesend, prüft sid/user/device/revoked und enthält nur validierte Ids', () => {
        const sql = buildLinkQuery(SESSIONS);
        assert.match(sql, /^SET default_transaction_read_only = on;/);
        assert.doesNotMatch(sql, /\b(UPDATE|INSERT|DELETE|DROP|ALTER)\b/i);
        assert.match(sql, /s\.id = 501 AND s\.user_id = 11 AND s\.device_id = 'divvy-demo-data-ben' AND s\.revoked_at IS NULL/);
        assert.throws(() => buildLinkQuery([{ ...SESSIONS[0], sessionId: '501 OR 1=1' }]), DbLinkError);
        assert.throws(() => buildLinkQuery([{ ...SESSIONS[0], userId: -1 }]), DbLinkError);
    });

    test('sid erscheint weder im Log noch in Fehlermeldungen', async () => {
        const rows = matching();
        rows[0].count = 0;
        const { executor } = fakeDb(rows);
        const { log, lines } = capture();
        const error = await checkDbLink({ sessions: SESSIONS, executor, log }).catch(e => e);
        const ok = capture();
        await checkDbLink({ sessions: SESSIONS, executor: fakeDb(matching()).executor, log: ok.log });
        for (const text of [error.message, ...lines, ...ok.lines]) {
            for (const sid of ['501', '502', '503']) assert.ok(!text.includes(sid), text);
        }
    });

    test('ungültiger Containername wird abgelehnt, bevor docker gestartet wird', () => {
        assert.throws(() => dockerPsqlExecutor('x; rm -rf /'), DbLinkError);
    });
});
