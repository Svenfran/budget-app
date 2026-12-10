import { test, describe, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { main, parseCli, UsageError, EXIT } from '../src/cli.mjs';

const ENV = {
    DEMO_BEN_EMAIL: 'ben@example.test', DEMO_BEN_PASSWORD: 'pw-ben',
    DEMO_ANNA_EMAIL: 'anna@example.test', DEMO_ANNA_PASSWORD: 'pw-anna',
    DEMO_CLARA_EMAIL: 'clara@example.test', DEMO_CLARA_PASSWORD: 'pw-clara'
};
const NOW = new Date('2026-12-10T12:00:00Z');

function run(argv, deps = {}) {
    const lines = [];
    const log = { info: l => lines.push(`INFO ${l}`), warn: l => lines.push(`WARN ${l}`), error: l => lines.push(`ERROR ${l}`), debug() {} };
    return main(argv, { log, env: ENV, now: NOW, envFile: null, ...deps }).then(code => ({ code, out: lines.join('\n') }));
}

describe('CLI-Preflight ohne Netzwerkzugriff', () => {
    afterEach(() => mock.restoreAll());

    test('unzulässiges Ziel bricht ab, bevor irgendein Request gesendet wird', async () => {
        const fetchSpy = mock.method(globalThis, 'fetch', async () => { throw new Error('darf nicht aufgerufen werden'); });
        for (const target of ['https://x.up.railway.app', 'http://192.168.0.10:9090']) {
            const { code, out } = await run(['apply', '--lang', 'de', '--target', target]);
            assert.equal(code, EXIT.FAILED);
            assert.match(out, /Ziel nicht erlaubt/);
        }
        assert.equal(fetchSpy.mock.callCount(), 0);
    });

    test('unzulässiges Ziel bricht vor der Prüfung der Zugangsdaten ab', async () => {
        const { code, out } = await run(['apply', '--lang', 'de', '--target', 'http://10.0.0.1:9090'], { env: {} });
        assert.equal(code, EXIT.FAILED);
        assert.match(out, /Ziel nicht erlaubt/);
        assert.doesNotMatch(out, /Zugangsdaten fehlen/);
    });

    test('fehlende Zugangsdaten brechen ab und nennen nur Variablennamen', async () => {
        const { code, out } = await run(['verify', '--lang', 'en'], { env: { DEMO_BEN_EMAIL: 'ben@example.test' } });
        assert.equal(code, EXIT.FAILED);
        assert.match(out, /DEMO_BEN_PASSWORD/);
        assert.doesNotMatch(out, /ben@example\.test/);
    });

    test('heute vor dem Referenzdatum bricht ab', async () => {
        const { code, out } = await run(['apply', '--lang', 'de'], { now: new Date('2026-12-09T22:00:00Z') });
        assert.equal(code, EXIT.FAILED);
        assert.match(out, /Zukunft/);
    });

    test('gültiger Preflight meldet Erfolg; Befehl selbst folgt in späteren Phasen', async () => {
        const { code, out } = await run(['apply', '--lang', 'es']);
        assert.equal(code, EXIT.NOT_IMPLEMENTED);
        assert.match(out, /Preflight ok: Ziel http:\/\/localhost:9090/);
        for (const secret of Object.values(ENV)) assert.ok(!out.includes(secret), secret);
    });
});

describe('Argumente', () => {
    test('Befehl und Sprache sind Pflicht', () => {
        assert.throws(() => parseCli([]), UsageError);
        assert.throws(() => parseCli(['reset']), UsageError);
        assert.throws(() => parseCli(['apply']), /--lang/);
        assert.throws(() => parseCli(['apply', '--lang', 'fr']), /--lang/);
    });

    test('Optionen nur beim passenden Befehl', () => {
        assert.throws(() => parseCli(['verify', '--lang', 'de', '--dry-run']), /--dry-run/);
        assert.throws(() => parseCli(['apply', '--lang', 'de', '--contract-only']), /--contract-only/);
        assert.throws(() => parseCli(['verify', '--discard-pending', 'group.spain']), /--discard-pending/);
    });

    test('verify --contract-only und apply --discard-pending brauchen keine Sprache', () => {
        assert.equal(parseCli(['verify', '--contract-only']).contractOnly, true);
        assert.equal(parseCli(['apply', '--discard-pending', 'group.spain']).discardPending, 'group.spain');
    });

    test('unbekannte Option und ungültiger Containername werden abgelehnt', () => {
        assert.throws(() => parseCli(['apply', '--lang', 'de', '--adopt']));
        assert.throws(() => parseCli(['apply', '--lang', 'de', '--db-container', 'x; rm -rf /']), /Containername/);
    });

    test('Defaults', () => {
        const o = parseCli(['apply', '--lang', 'de']);
        assert.equal(o.target, 'http://localhost:9090');
        assert.equal(o.dbContainer, 'budgetapp_dev_db');
        assert.equal(o.dryRun, false);
    });

    test('Usage-Fehler liefert Exit 2 und Hilfe', async () => {
        const { code, out } = await run(['apply']);
        assert.equal(code, EXIT.USAGE);
        assert.match(out, /Aufruf:/);
    });
});
