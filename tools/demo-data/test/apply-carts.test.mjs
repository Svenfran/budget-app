import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { loadDataset } from '../src/dataset.mjs';
import { EXIT } from '../src/cli.mjs';
import { ApiClient, ApiError } from '../src/api-client.mjs';
import { manifestKey } from '../src/verify.mjs';
import { newWorld } from './apply-helpers.mjs';

const { dataset } = loadDataset();
const group = key => dataset.groups.find(g => g.key === key);
const quiet = { info() {}, warn() {}, error() {}, debug() {} };

function writeIndex(path) {
    return async () => {
        const reference = newWorld();
        await reference.apply();
        return reference.writes().findIndex(r => r.path === path) + 1;
    };
}

async function interrupted(path, mode) {
    const at = await writeIndex(path)();
    const world = newWorld();
    world.fake.state.fail = { at, mode };
    assert.equal((await world.apply()).code, EXIT.FAILED);
    world.fake.state.fail = null;
    return world;
}

describe('apply: Ausgaben', () => {
    test('39/12 Ausgaben, jede mit dem Zahler aus dem Datensatz; verify grün', async () => {
        const world = newWorld();
        const { code, out } = await world.apply();
        assert.equal(code, EXIT.OK, out);
        const m = world.manifest();
        for (const key of ['household', 'spain', 'london', 'friends']) {
            const gid = m.objectId(`group.${key}`);
            assert.equal(world.fake.state.carts.filter(c => c.groupId === gid).length, group(key).carts.length, key);
            for (const c of group(key).carts) {
                const cart = world.fake.state.carts.find(x => x.id === m.objectId(manifestKey.cart(c)));
                assert.equal(cart.userId, world.fake.user(c.payer).id, c.key);
                assert.equal(cart.date, c.date);
                assert.equal(cart.amountCents, c.amountCents);
            }
        }
        // jede Ausgabe ging als ihr Zahler raus (Bearer des Zahlers), nicht als Ben
        const adds = world.fake.state.requests.filter(r => r.path === '/api/carts/add');
        assert.equal(adds.length, 51);
        assert.equal(adds.filter(r => r.headers.deviceid === 'divvy-demo-data-anna').length,
            dataset.groups.flatMap(g => g.carts).filter(c => c.payer === 'anna').length);
        // Rückdatierung vor der ersten Ausgabe von Anna/Clara
        assert.ok(out.indexOf('Mitgliedschaftsbeginn von anna in household') < out.indexOf('anlegen als anna'));
    });

    test('Fake lehnt eine Ausgabe vor dem Mitgliedschaftsbeginn ab (Regressionsschutz E1)', async () => {
        const world = newWorld();
        await world.apply();
        const gid = world.manifest().objectId('group.household');
        world.fake.state.history.find(h => h.groupId === gid && h.userId === world.fake.user('anna').id).start = '2026-12-10';
        const anna = new ApiClient({ baseUrl: 'http://localhost:9090', userKey: 'anna', credential: { email: 'anna@example.test', password: 'pw-anna' },
            expectedName: 'Anna', fetchImpl: world.fake.fetch, log: quiet, allowWrites: true });
        await anna.login();
        const catId = world.manifest().objectId('cat.household.groceries');
        await assert.rejects(anna.call('cartAdd', { body: { title: 'x', description: '', amount: 10, datePurchased: '2026-09-03', groupId: gid,
            categoryDto: { id: catId, groupId: gid }, recurrenceType: 'NONE' } }), e => e instanceof ApiError && e.code === 'DATE_NOT_WITHIN_MEMBERSHIP');
    });

    for (const [today, expected] of [
        ['2026-12-10', { streaming: '2026-12-28', internet: '2027-01-05', electricity: '2027-01-08' }],
        ['2027-02-01', { streaming: '2027-02-28', internet: '2027-02-05', electricity: '2027-02-08' }]
    ]) {
        test(`genau 3 Vorlagen, nächster Termin nach dem Anlagetag (Anlage am ${today})`, async () => {
            const world = newWorld();
            world.fake.state.today = today;
            const { code, out } = await world.apply([], { now: new Date(`${today}T12:00:00Z`) });
            assert.equal(code, EXIT.OK, out);
            const templates = world.fake.state.carts.filter(c => c.templateId !== null);
            assert.equal(templates.length, 3);
            const m = world.manifest();
            for (const c of group('household').carts.filter(x => x.recurrence === 'MONTHLY')) {
                const cart = world.fake.state.carts.find(x => x.id === m.objectId(manifestKey.cart(c)));
                assert.equal(cart.nextExecutionDate, expected[c.title], c.key);
                assert.equal(m.object(manifestKey.template(c)).id, cart.templateId);
                assert.equal(m.object(manifestKey.cart(c)).createdOn, today);
            }
        });
    }

    test('Scheduler erzeugt zwischen apply und verify eine Folge-Ausgabe → gesondert gemeldet, verify schlägt fehl', async () => {
        const world = newWorld();
        assert.equal((await world.apply()).code, EXIT.OK);
        const generated = world.fake.runScheduler('2026-12-28');
        assert.equal(generated.length, 1);
        const { code, out } = await world.cli(['verify', '--lang', 'de']);
        assert.equal(code, EXIT.FAILED);
        assert.match(out, /Scheduler-Ausgabe: Gruppe household, "Streaming-Abo" vom 2026-12-28/);
        assert.match(out, /1 vom Scheduler erzeugte Ausgabe/);
        assert.doesNotMatch(out, /fremde Ausgabe/);
    });

    test('zwei gleiche Kandidaten ohne done (Antwort verloren) → Abbruch "unklare Zuordnung"', async () => {
        const world = await interrupted('/api/carts/add', 'after');
        const pending = world.manifest().pending()[0];
        assert.equal(pending.op, 'create');
        const original = world.fake.state.carts.at(-1);
        world.fake.state.carts.push({ ...original, id: world.fake.nextId() });
        const { code, out } = await world.apply();
        assert.equal(code, EXIT.FAILED);
        assert.match(out, /unklare Zuordnung \(2 gleiche Ausgaben ohne Journal\)/);
    });

    test('Antwort einer Ausgabe verloren, genau ein Kandidat → übernommen, keine Dublette', async () => {
        const world = await interrupted('/api/carts/add', 'after');
        const count = world.fake.state.carts.length;
        const { code, out } = await world.apply();
        assert.equal(code, EXIT.OK, out);
        assert.match(out, /wurde bereits angelegt, übernommen/);
        assert.equal(world.fake.state.carts.length, count + 50);
    });

    test('gleiche Ausgabe ohne Journal-Eintrag → Abbruch', async () => {
        const world = newWorld();
        await world.apply();
        const m = world.manifest();
        const c = group('household').carts[0];
        delete m.state.objects[manifestKey.cart(c)];
        m.save();
        const { code, out } = await world.apply();
        assert.equal(code, EXIT.FAILED);
        assert.match(out, /existiert ohne Journal-Eintrag – unklare Zuordnung/);
    });
});

describe('apply: Einkaufslisten', () => {
    test('5 Listen in Reihenfolge, Artikel und Status wie im Datensatz', async () => {
        const world = newWorld();
        assert.equal((await world.apply()).code, EXIT.OK);
        const gid = world.manifest().objectId('group.household');
        const lists = world.fake.state.lists.filter(l => l.groupId === gid);
        assert.deepEqual(lists.map(l => l.name), ['Wocheneinkauf 🛒', 'Drogerie 🧴', 'Wochenmarkt 🥕', 'Haushalt 🏡', 'Weihnachten 🎄']);
        assert.deepEqual(lists.flatMap(l => l.items.filter(i => i.completed).map(i => i.name)), ['Frisches Brot 🥖', 'Eier 🥚', 'Bananen 🍌']);
        assert.equal(lists.flatMap(l => l.items).length, 22);
        assert.equal(world.fake.state.requests.filter(r => r.path === '/api/groups/shopping-list/add-items').length, 5);
    });

    test('add-items mit verlorener Antwort, alle Artikel vorhanden → übernommen', async () => {
        const world = await interrupted('/api/groups/shopping-list/add-items', 'after');
        const { code, out } = await world.apply();
        assert.equal(code, EXIT.OK, out);
        assert.match(out, /Artikel wurden bereits angelegt, übernommen/);
        assert.equal(world.fake.state.lists.flatMap(l => l.items).length, 22);
    });

    test('add-items nicht angekommen, keiner vorhanden → Wiederholung', async () => {
        const world = await interrupted('/api/groups/shopping-list/add-items', 'before');
        const { code, out } = await world.apply();
        assert.equal(code, EXIT.OK, out);
        assert.equal(world.fake.state.lists.flatMap(l => l.items).length, 22);
    });

    test('add-items: nur ein Teil vorhanden → Abbruch', async () => {
        const world = await interrupted('/api/groups/shopping-list/add-items', 'after');
        const list = world.fake.state.lists.find(l => l.items.length > 0);
        list.items.pop();
        const { code, out } = await world.apply();
        assert.equal(code, EXIT.FAILED);
        assert.match(out, /unklare Zuordnung der Artikel/);
    });

    test('add-items: ein Name doppelt → Abbruch', async () => {
        const world = await interrupted('/api/groups/shopping-list/add-items', 'after');
        const list = world.fake.state.lists.find(l => l.items.length > 0);
        list.items.push({ ...list.items[0], id: world.fake.nextId(), completed: true });
        const { code, out } = await world.apply();
        assert.equal(code, EXIT.FAILED);
        assert.match(out, /unklare Zuordnung der Artikel/);
    });

    test('Statusänderung verloren → Zweitlauf erkennt erreichten Status ohne erneuten Request', async () => {
        const world = await interrupted('/api/groups/shopping-list/update-item', 'after');
        const before = world.fake.state.requests.filter(r => r.path === '/api/groups/shopping-list/update-item').length;
        const { code, out } = await world.apply();
        assert.equal(code, EXIT.OK, out);
        assert.match(out, /hat bereits den Status/);
        assert.equal(world.fake.state.requests.filter(r => r.path === '/api/groups/shopping-list/update-item').length, before + 2);
    });
});

describe('apply --dry-run nach Phase-3-Stand', () => {
    test('Gruppen und Kategorien vorhanden, Ausgaben/Listen fehlen → nur geplant', async () => {
        const at = await writeIndex('/api/carts/add')();
        const world = newWorld();
        world.fake.state.fail = { at, mode: 'before' };
        await world.apply();
        world.fake.state.fail = null;
        const m = world.manifest();
        // offenen Cart-Eintrag verwerfen wäre nur für Gruppen erlaubt – der Dry-run muss ihn trotzdem planen können
        const writes = world.writes().length;
        const text = world.manifestText();
        const { code, out } = await world.apply(['--dry-run']);
        assert.equal(code, EXIT.OK, out);
        assert.equal(world.writes().length, writes);
        assert.equal(world.manifestText(), text);
        assert.match(out, /\[dry-run\] Gruppe household, Ausgabe household\.2026-09-01\.rent: anlegen als ben/);
        assert.match(out, /\[dry-run\] Gruppe household: Liste weekly_shop "Wocheneinkauf 🛒" anlegen/);
        assert.ok(m.pending().length === 1);
    });
});
