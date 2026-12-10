import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadDataset } from '../src/dataset.mjs';
import { ApiClient, withSessions } from '../src/api-client.mjs';
import { Manifest } from '../src/manifest.mjs';
import { verifyDemo, manifestKey } from '../src/verify.mjs';
import { createFakeBackend, addDemoUsers, demoCredentials, seedDemoState } from './fake-backend.mjs';

const { dataset, i18n } = loadDataset();
const quiet = { info() {}, warn() {}, error() {}, debug() {} };
const group = key => dataset.groups.find(g => g.key === key);
const cartOf = (fake, manifest, cartKey) => {
    const id = manifest.objectId(`cart.${cartKey}`);
    return fake.state.carts.find(c => c.id === id);
};

async function run({ lang = 'de', seed = true, mutate = () => {}, userIds } = {}) {
    const fake = createFakeBackend();
    addDemoUsers(fake, userIds);
    const manifest = Manifest.load(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'demo-data-verify-')), 'm.json'));
    if (seed) seedDemoState(fake, manifest, { dataset, i18n, lang: 'de' });
    mutate(fake, manifest);
    const creds = demoCredentials(fake);
    const clients = Object.fromEntries(['ben', 'anna', 'clara'].map(k => [k, new ApiClient({
        baseUrl: 'http://localhost:9090', userKey: k, credential: creds[k], expectedName: dataset.users[k].displayName,
        lang, fetchImpl: fake.fetch, log: quiet
    })]));
    const result = await withSessions(Object.values(clients), () => verifyDemo({
        clients, manifest, dataset, i18n, lang, referenceDate: dataset.referenceDate, log: quiet
    }));
    return { result, fake };
}

const expectFailure = (result, pattern) => {
    assert.equal(result.status, 'failed');
    assert.ok(result.problems.some(p => pattern.test(p)), `keine Meldung ${pattern} in:\n${result.problems.join('\n')}`);
};

describe('verify gegen Fake', () => {
    test('korrekter Stand → ok, nur lesende Requests', async () => {
        const { result, fake } = await run();
        assert.deepEqual(result.problems, []);
        assert.equal(result.status, 'ok');
        const writes = fake.state.requests.filter(r => r.method !== 'GET' && !r.path.startsWith('/api/auth/'));
        assert.deepEqual(writes, []);
    });

    test('korrekter Stand auch bei anderer Id-Reihenfolge (Cent-Verteilung)', async () => {
        const { result } = await run({ userIds: { ben: 300, anna: 200, clara: 100 } });
        assert.deepEqual(result.problems, []);
    });

    test('ohne Manifest und ohne Demo-Gruppen → Demo-Daten fehlen', async () => {
        const { result } = await run({ seed: false });
        assert.equal(result.status, 'missing');
        assert.match(result.problems[0], /Demo-Daten fehlen/);
    });

    test('ohne Manifest, aber Gruppe mit Demo-Namen → Abbruch ohne Übernahme', async () => {
        const { result } = await run({
            seed: false,
            mutate: fake => fake.state.groups.push({ id: 5, name: 'Urlaub in Spanien ☀️', currencyCode: 'EUR', startDate: '2026-08-01',
                dateCreated: '2026-12-01T00:00:00Z', ownerId: fake.user('ben').id, memberIds: new Set() })
        });
        expectFailure(result, /Kein Manifest, aber 1 Gruppe/);
    });

    test('falscher Zahler', async () => {
        const { result } = await run({
            mutate: (fake, m) => { cartOf(fake, m, 'household.2026-09-01.rent').userId = fake.user('anna').id; }
        });
        expectFailure(result, /household\.2026-09-01\.rent: Zahler-Id/);
    });

    test('fehlender Cart', async () => {
        const { result } = await run({
            mutate: (fake, m) => {
                const cart = cartOf(fake, m, 'spain.2026-08-14.paella');
                fake.state.carts = fake.state.carts.filter(c => c !== cart);
            }
        });
        expectFailure(result, /spain\.2026-08-14\.paella: fehlt/);
        expectFailure(result, /11 Ausgaben statt 12/);
    });

    test('falsche Sprache (Stand de, geprüft en)', async () => {
        const { result } = await run({ lang: 'en' });
        expectFailure(result, /Gruppe household: Name "Unser Zuhause 🏡" ist de, erwartet en "Our Home 🏡"/);
    });

    test('falscher Artikelstatus', async () => {
        const { result } = await run({
            mutate: (fake, m) => {
                const id = m.objectId(manifestKey.item(group('household'), { key: 'weekly_shop' }, { key: 'eggs' }));
                fake.state.lists.flatMap(l => l.items).find(i => i.id === id).completed = false;
            }
        });
        expectFailure(result, /Artikel eggs ist nicht erledigt/);
    });

    test('Saldo-Abweichung der API', async () => {
        const { result } = await run({
            mutate: fake => { fake.state.tamper.diff = { [fake.user('anna').id]: 1 }; }
        });
        expectFailure(result, /Saldo anna/);
    });

    test('fremder Cart (nicht im Manifest, keine bekannte Vorlage)', async () => {
        const { result } = await run({
            mutate: (fake, m) => {
                const base = cartOf(fake, m, 'household.2026-09-01.rent');
                fake.state.carts.push({ ...base, id: 9999, title: 'Fremd', templateId: null, recurrenceType: 'NONE', hasActiveTemplate: false });
            }
        });
        expectFailure(result, /fremde Ausgabe "Fremd"/);
        assert.deepEqual(result.schedulerCarts, []);
    });

    test('vom Scheduler erzeugter Cart wird gesondert gemeldet und lässt verify fehlschlagen', async () => {
        const { result } = await run({
            mutate: (fake, m) => {
                const base = cartOf(fake, m, 'household.2026-12-05.internet');
                fake.state.carts.push({ ...base, id: 9998, date: '2027-01-05', recurrenceType: 'NONE', hasActiveTemplate: false, nextExecutionDate: null });
            }
        });
        assert.equal(result.schedulerCarts.length, 1);
        assert.equal(result.schedulerCarts[0].datePurchased, '2027-01-05');
        expectFailure(result, /1 vom Scheduler erzeugte Ausgabe/);
        assert.ok(!result.problems.some(p => /fremde Ausgabe/.test(p)));
    });

    test('Scheduler-Cart einer früheren (inaktiven) Vorlage wird ebenfalls erkannt', async () => {
        const { result } = await run({
            mutate: (fake, m) => {
                m.state.objects['template.household.2026-12-05.internet'].inactive = [4242];
                const base = cartOf(fake, m, 'household.2026-12-05.internet');
                fake.state.carts.push({ ...base, id: 9997, date: '2027-01-05', templateId: 4242, recurrenceType: 'NONE', hasActiveTemplate: false });
            }
        });
        assert.equal(result.schedulerCarts.length, 1);
    });

    test('Owner steht nicht in members[] (wie Group.members im Backend); taucht er dort auf, ist das eine Abweichung', async () => {
        const { result } = await run({
            mutate: (fake, m) => {
                const g = fake.state.groups.find(x => x.id === m.objectId('group.household'));
                g.memberIds.add(fake.user('ben').id);
            }
        });
        expectFailure(result, /Gruppe household: Mitglieder .* statt /);
    });

    test('Mitgliedschaft beginnt nicht am Gruppenbeginn', async () => {
        const { result } = await run({
            mutate: (fake, m) => {
                const gid = m.objectId('group.spain');
                fake.state.history.find(h => h.groupId === gid && h.userId === fake.user('clara').id).start = '2026-12-10';
            }
        });
        expectFailure(result, /Mitgliedschaft von clara beginnt 2026-12-10 statt 2026-08-01/);
    });

    test('offener Journal-Eintrag wird gemeldet', async () => {
        const { result } = await run({ mutate: (fake, m) => { m.state.journal.push({ seq: 1, key: 'cart.x', op: 'create', status: 'pending' }); } });
        expectFailure(result, /offener Eintrag cart\.x/);
    });
});
