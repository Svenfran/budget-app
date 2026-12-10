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

    test('gültiger Preflight meldet Erfolg, danach erst der erste Request', async () => {
        const offline = async () => { throw new Error('kein Netz im Test'); };
        const stateDir = (await import('node:fs')).mkdtempSync((await import('node:path')).join((await import('node:os')).tmpdir(), 'demo-data-pre-'));
        const { code, out } = await run(['apply', '--lang', 'es'], { fetchImpl: offline, stateDir });
        assert.equal(code, EXIT.FAILED);
        assert.match(out, /kein Netz im Test/);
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

describe('CLI verify gegen Fake (ohne Netzwerk, ohne Docker)', async () => {
    const { createFakeBackend, addDemoUsers, demoCredentials, seedDemoState } = await import('./fake-backend.mjs');
    const { Manifest, manifestPath } = await import('../src/manifest.mjs');
    const { loadDataset } = await import('../src/dataset.mjs');
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');

    function setup({ seed = false } = {}) {
        const fake = createFakeBackend();
        addDemoUsers(fake);
        const creds = demoCredentials(fake);
        const env = Object.fromEntries(['ben', 'anna', 'clara'].flatMap(k => [
            [`DEMO_${k.toUpperCase()}_EMAIL`, creds[k].email], [`DEMO_${k.toUpperCase()}_PASSWORD`, creds[k].password]
        ]));
        const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-data-cli-'));
        const manifest = Manifest.load(manifestPath({ port: 9090 }, stateDir));
        const { privateGroupId } = seed
            ? seedDemoState(fake, manifest, { ...loadDataset(), lang: 'de' })
            : { privateGroupId: null };
        if (seed) manifest.save();
        // Fake-Datenbank für die Zuordnungsprüfung: beantwortet die Query aus den Sessions des Fakes
        const executor = async sql => fake.state.users.filter(u => sql.includes(`SELECT ${u.id} AS user_id`)).map(u => {
            const ok = [...fake.state.sessions.values()].some(s => s.userId === u.id && !s.revoked
                && sql.includes(`s.id = ${s.id} AND s.user_id = ${u.id}`));
            return `${u.id}|${ok ? 1 : 0}|${u.name}`;
        }).join('\n');
        return { fake, env, stateDir, executor, privateGroupId };
    }

    test('verify ohne Demo-Daten: "Demo-Daten fehlen", Exit 1, nur Login/GET/Logout, alle abgemeldet', async () => {
        const { fake, env, stateDir, executor } = setup();
        const { code, out } = await run(['verify', '--lang', 'de'], { env, fetchImpl: fake.fetch, executor, stateDir });
        assert.equal(code, EXIT.FAILED);
        assert.match(out, /DB-Zuordnung ok/);
        assert.match(out, /Demo-Daten fehlen/);
        const writes = fake.state.requests.filter(r => r.method !== 'GET' && !r.path.startsWith('/api/auth/'));
        assert.deepEqual(writes, []);
        assert.ok([...fake.state.sessions.values()].every(s => s.revoked));
        assert.equal(fs.existsSync(path.join(stateDir, 'localhost_9090.json')), false, 'verify legt kein Manifest an');
    });

    test('verify mit vollständigem Stand → Exit 0', async () => {
        const { fake, env, stateDir, executor } = setup({ seed: true });
        const { code, out } = await run(['verify', '--lang', 'de'], { env, fetchImpl: fake.fetch, executor, stateDir });
        assert.equal(code, EXIT.OK, out);
        assert.match(out, /verify ok \(de\)/);
    });

    test('verify bricht ab, wenn die Sessions nicht in der Container-Datenbank stehen', async () => {
        const { fake, env, stateDir } = setup({ seed: true });
        const otherDb = async sql => ['ben', 'anna', 'clara'].map(k => fake.user(k))
            .filter(u => sql.includes(`SELECT ${u.id} AS user_id`)).map(u => `${u.id}|0|${u.name}`).join('\n');
        const { code, out } = await run(['verify', '--lang', 'de'], { env, fetchImpl: fake.fetch, executor: otherDb, stateDir });
        assert.equal(code, EXIT.FAILED);
        assert.match(out, /DB-Zuordnungsprüfung fehlgeschlagen/);
        assert.ok([...fake.state.sessions.values()].every(s => s.revoked));
    });

    test('verify --contract-only: nur Ben, Gruppe außerhalb des Manifests, gezielter Refresh, Nachweisliste', async () => {
        const { fake, env, stateDir, executor, privateGroupId } = setup({ seed: true });
        const { code, out } = await run(['verify', '--contract-only'], { env, fetchImpl: fake.fetch, executor, stateDir });
        assert.equal(code, EXIT.OK, out);
        assert.match(out, new RegExp(`Vertragslauf an Bens Gruppe Id ${privateGroupId}`));
        const paths = fake.state.requests.map(r => r.path);
        assert.ok(paths.indexOf('/api/auth/refresh') < paths.lastIndexOf('/api/groups/sidenav'), 'GET nach dem Refresh');
        assert.equal(new Set(fake.state.requests.filter(r => r.path === '/api/auth/authenticate').map(r => r.body.deviceId)).size, 1);
        assert.match(out, /refresh\s+200\s+Elementfelder beobachtet/);
        assert.match(out, /logout\s+200\s+Elementfelder beobachtet/);
        assert.match(out, /shoppingLists\s+200\s+ausgeführt – offen: \$\[\]/);
        assert.ok(fake.state.requests.every(r => r.method === 'GET' || r.path.startsWith('/api/auth/')));
    });
});
