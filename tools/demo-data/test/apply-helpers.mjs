// Gemeinsame Helfer für die apply-Tests (DIV-147): CLI-Aufruf gegen das Fake-Backend und die Fake-Datenbank.

import os from 'node:os';
import path from 'node:path';
import { main } from '../src/cli.mjs';
import { Manifest, manifestPath } from '../src/manifest.mjs';
import { createFakeBackend, addDemoUsers, demoCredentials } from './fake-backend.mjs';

export const NOW = new Date('2026-12-10T12:00:00Z');

/**
 * In-Memory-Dateisystem für das Manifest in den apply-Tests (atomares Schreiben auf dem echten Dateisystem prüft
 * manifest.test.mjs); vermeidet Hunderte langsamer rename-Aufrufe je Lauf.
 */
export function memoryFs() {
    const files = new Map();
    return {
        files,
        existsSync: p => files.has(p),
        readFileSync: p => { if (!files.has(p)) throw new Error(`ENOENT ${p}`); return files.get(p); },
        writeFileSync: (p, data) => { files.set(p, String(data)); },
        renameSync: (from, to) => { files.set(to, files.get(from)); files.delete(from); },
        rmSync: p => { files.delete(p); },
        mkdirSync: () => {}
    };
}

export function newWorld({ withPrivateGroup = true } = {}) {
    const fake = createFakeBackend();
    addDemoUsers(fake);
    const creds = demoCredentials(fake);
    const env = Object.fromEntries(['ben', 'anna', 'clara'].flatMap(k => [
        [`DEMO_${k.toUpperCase()}_EMAIL`, creds[k].email], [`DEMO_${k.toUpperCase()}_PASSWORD`, creds[k].password]
    ]));
    const stateDir = path.join(os.tmpdir(), 'demo-data-apply-memory');
    const fsImpl = memoryFs();
    let privateGroup = null;
    if (withPrivateGroup) {
        const ben = fake.user('ben');
        privateGroup = { id: fake.nextId(), name: 'Bens Privatgruppe', currencyCode: 'EUR', startDate: '2026-01-01',
            dateCreated: '2026-01-01T10:00:00.000+00:00', ownerId: ben.id, memberIds: new Set() };
        fake.state.groups.push(privateGroup);
        fake.state.history.push({ groupId: privateGroup.id, userId: ben.id, type: 'OWNER', start: '2026-01-01', end: null });
        fake.state.categories.push({ id: fake.nextId(), name: 'Wohnung', groupId: privateGroup.id, settlement: false });
    }
    const world = {
        fake, env, stateDir, privateGroup, fsImpl,
        manifestFile: manifestPath({ port: 9090 }, stateDir),
        manifestExists: () => fsImpl.existsSync(manifestPath({ port: 9090 }, stateDir)),
        manifestText: () => fsImpl.readFileSync(manifestPath({ port: 9090 }, stateDir)),
        manifest: () => Manifest.load(manifestPath({ port: 9090 }, stateDir), { fsImpl }),
        async cli(args, deps = {}) {
            const lines = [];
            const log = { info: l => lines.push(`INFO ${l}`), warn: l => lines.push(`WARN ${l}`), error: l => lines.push(`ERROR ${l}`), debug() {} };
            const code = await main(args, { log, env, now: NOW, envFile: null, fetchImpl: fake.fetch, executor: fake.sql, stateDir, fsImpl, ...deps });
            return { code, out: lines.join('\n') };
        },
        apply(extra = [], deps) { return world.cli(['apply', '--lang', 'de', ...extra], deps); },
        writes: () => fake.state.requests.filter(r => r.method !== 'GET' && !r.path.startsWith('/api/auth/'))
    };
    return world;
}

/** Ben-sichtbare Gruppen eines Namens (Duplikatprüfung). */
export function groupsNamed(fake, name) {
    return fake.state.groups.filter(g => g.name === name);
}
