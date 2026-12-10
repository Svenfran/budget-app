import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { loadDataset, text, textKey } from '../src/dataset.mjs';
import { EXIT } from '../src/cli.mjs';
import { manifestKey } from '../src/verify.mjs';
import { newWorld } from './apply-helpers.mjs';

const { dataset, i18n } = loadDataset();
const household = dataset.groups.find(g => g.key === 'household');
const recurring = household.carts.filter(c => c.recurrence !== 'NONE');
// "Internet" heißt in allen Sprachen gleich: kein Update, die Vorlage bleibt
const renamedSeries = recurring.filter(c => new Set(['de', 'en', 'es'].map(l => text(i18n, l, textKey.cart(c)))).size > 1);
const [streaming, electricity] = renamedSeries;
const CREATE_PATHS = ['/api/groups/add', '/api/carts/add', '/api/groups/category/add', '/api/groups/shopping-list/add',
    '/api/groups/shopping-list/add-items', '/api/invitations/accept'];

const switchTo = (world, lang, deps) => world.cli(['apply', '--lang', lang], deps);

/** Sprachneutraler Zustand: Ids, Zahler, Beträge, Daten, Kategorien, Artikelstatus, Listen-Reihenfolge. */
function neutralState(fake) {
    return JSON.stringify({
        groups: fake.state.groups.map(g => [g.id, g.currencyCode, g.startDate, g.ownerId, [...g.memberIds]]),
        carts: fake.state.carts.map(c => [c.id, c.groupId, c.userId, c.amountCents, c.date, c.categoryId, c.recurrenceType]),
        categories: fake.state.categories.map(c => [c.id, c.groupId, c.settlement]),
        lists: fake.state.lists.map(l => [l.id, l.groupId, l.items.map(i => [i.id, i.completed])])
    });
}

async function deWorld() {
    const world = newWorld();
    assert.equal((await world.apply()).code, EXIT.OK);
    return world;
}

describe('Sprachwechsel', () => {
    test('de → en → es → de: keine Anlage, nur Updates, verify je Sprache grün, Ids/Beträge/Status unverändert', async () => {
        const world = await deWorld();
        const neutral = neutralState(world.fake);
        const templatesBefore = recurring.map(c => world.manifest().object(manifestKey.template(c)).id);
        for (const lang of ['en', 'es', 'de']) {
            const before = world.writes().length;
            const { code, out } = await switchTo(world, lang);
            assert.equal(code, EXIT.OK, out);
            assert.match(out, new RegExp(`verify ok \\(${lang}\\)`));
            const writes = world.writes().slice(before);
            assert.ok(writes.length > 0, lang);
            assert.deepEqual(writes.filter(r => CREATE_PATHS.includes(r.path)), [], lang);
            assert.ok(writes.every(r => r.method === 'PUT'), lang);
            assert.equal(neutralState(world.fake), neutral, lang);
            const m = world.manifest();
            assert.equal(m.state.language, lang);
            assert.deepEqual(m.pending(), []);
            const g = world.fake.state.groups.find(x => x.id === m.objectId('group.household'));
            assert.equal(g.name, text(i18n, lang, textKey.group(household)));
        }
        // Vorlagen: jede umbenannte Serie hat eine aktive, neue Vorlage (3 Wechsel); die bisherigen stehen als inaktiv
        // im Manifest. "Internet" behält seine Vorlage.
        assert.equal(renamedSeries.length, 2);
        const m = world.manifest();
        recurring.forEach((c, n) => {
            const t = m.object(manifestKey.template(c));
            const cart = world.fake.state.carts.find(x => x.id === m.objectId(manifestKey.cart(c)));
            assert.equal(cart.templateId, t.id);
            assert.equal(world.fake.state.templates.get(t.id).active, true);
            if (renamedSeries.includes(c)) {
                assert.equal(t.inactive.length, 3, c.key);
                assert.equal(t.inactive[0], templatesBefore[n]);
            } else {
                assert.deepEqual(t.inactive, [], c.key);
                assert.equal(t.id, templatesBefore[n]);
            }
            assert.ok(t.inactive.every(id => world.fake.state.templates.get(id).active === false));
        });
        // Zweitlauf in derselben Sprache: keine Schreibzugriffe
        const before = world.writes().length;
        assert.equal((await world.apply()).code, EXIT.OK);
        assert.equal(world.writes().length, before);
    });

    test('Ausgaben werden als ihr Zahler umbenannt, die Serien mit templateUpdateSelected', async () => {
        const world = await deWorld();
        const before = world.writes().length;
        await switchTo(world, 'en');
        const updates = world.writes().slice(before).filter(r => r.path === '/api/carts/update');
        const anna = updates.filter(r => r.headers.deviceid === 'divvy-demo-data-anna');
        assert.ok(anna.length > 0);
        for (const r of anna) {
            assert.equal(world.fake.state.carts.find(c => c.id === r.body.id).userId, world.fake.user('anna').id);
        }
        assert.equal(updates.filter(r => r.body.templateUpdateSelected).length, renamedSeries.length);
        assert.ok(updates.filter(r => r.body.templateUpdateSelected).every(r => r.body.recurrenceType === 'MONTHLY'));
    });

    test('Scheduler-Ausgabe der alten Vorlage wird nicht umbenannt oder übernommen; verify meldet sie', async () => {
        const world = await deWorld();
        const [generated] = world.fake.runScheduler('2026-12-28');
        const { code, out } = await switchTo(world, 'en');
        assert.equal(code, EXIT.FAILED);
        assert.equal(world.fake.state.carts.find(c => c.id === generated.id).title, 'Streaming-Abo');
        assert.match(out, /Scheduler-Ausgabe: Gruppe household, "Streaming-Abo" vom 2026-12-28/);
        assert.doesNotMatch(out, /fremde Ausgabe/);
        assert.deepEqual(world.manifest().pending(), []);
        // die Folgeausgabe der neuen Vorlage wird ebenfalls als Scheduler-Ausgabe erkannt
        world.fake.runScheduler('2027-01-05');
        const again = await switchTo(world, 'en');
        assert.match(again.out, /Scheduler-Ausgabe: Gruppe household, "Internet" vom 2027-01-05/);
        assert.doesNotMatch(again.out, /fremde Ausgabe/);
    });

    test('Teilfehler mitten im Sprachwechsel → erneuter Lauf vervollständigt ohne Neuanlage', async () => {
        const reference = await deWorld();
        const offset = reference.fake.state.writeCount;
        await switchTo(reference, 'en');
        const total = reference.fake.state.writeCount - offset;
        const indices = [...new Set([1, 2, Math.floor(total / 3), Math.floor(total / 2), total - 1, total])];
        for (const n of indices) {
            for (const mode of ['before', 'after']) {
                const world = await deWorld();
                world.fake.state.fail = { at: world.fake.state.writeCount + n, mode };
                assert.equal((await switchTo(world, 'en')).code, EXIT.FAILED, `${n}/${mode}`);
                world.fake.state.fail = null;
                const before = world.writes().length;
                const { code, out } = await switchTo(world, 'en');
                assert.equal(code, EXIT.OK, `${n}/${mode}: ${out}`);
                assert.deepEqual(world.writes().slice(before).filter(r => CREATE_PATHS.includes(r.path)), [], `${n}/${mode}`);
                assert.equal(world.fake.state.carts.length, 51);
                assert.equal(world.fake.state.templates.size, 3 + renamedSeries.length, `${n}/${mode}`);
            }
        }
    });

    test('Vorlagenwechsel: PUT erfolgreich, Antwort verloren → nächster Lauf übernimmt die neue templateId', async () => {
        const world = await deWorld();
        const c = streaming;
        const oldTemplate = world.manifest().object(manifestKey.template(c)).id;
        const cartId = world.manifest().objectId(manifestKey.cart(c));
        // Position des Template-Updates im Sprachwechsel an einer Referenzwelt bestimmen
        const reference = await deWorld();
        const offset = reference.fake.state.writeCount;
        await switchTo(reference, 'en');
        const n = reference.fake.state.requests.filter(r => r.method !== 'GET' && !r.path.startsWith('/api/auth/'))
            .slice(-(reference.fake.state.writeCount - offset)).findIndex(r => r.path === '/api/carts/update' && r.body.templateUpdateSelected
                && r.body.title === text(i18n, 'en', textKey.cart(c))) + 1;
        world.fake.state.fail = { at: world.fake.state.writeCount + n, mode: 'after' };
        assert.equal((await switchTo(world, 'en')).code, EXIT.FAILED);
        world.fake.state.fail = null;
        const pending = world.manifest().pending();
        assert.deepEqual(pending.map(e => [e.key, e.op]), [[manifestKey.cart(c), 'rename']]);
        const newTemplate = world.fake.state.carts.find(x => x.id === cartId).templateId;
        assert.notEqual(newTemplate, oldTemplate);
        const { code, out } = await switchTo(world, 'en');
        assert.equal(code, EXIT.OK, out);
        assert.match(out, new RegExp(`Umbenennung war angekommen, neue Vorlage ${newTemplate} übernommen`));
        const t = world.manifest().object(manifestKey.template(c));
        assert.equal(t.id, newTemplate);
        assert.deepEqual(t.inactive, [oldTemplate]);
        assert.equal(world.fake.state.templates.size, 3 + renamedSeries.length);
    });

    test('Abbruch nach dem PUT, vor dem Manifest-Schreiben → nächster Lauf übernimmt die neue templateId', async () => {
        const world = await deWorld();
        const c = electricity;
        const cartId = world.manifest().objectId(manifestKey.cart(c));
        const oldTemplate = world.manifest().object(manifestKey.template(c)).id;
        const rename = world.fsImpl.renameSync;
        let failed = false;
        const fsImpl = {
            ...world.fsImpl,
            renameSync(from, to) {
                const last = world.fake.state.requests.at(-1);
                if (!failed && last.path === '/api/carts/update' && last.body.id === cartId) {
                    failed = true;
                    throw Object.assign(new Error('Fake: Platte voll'), { code: 'ENOSPC' });
                }
                return rename(from, to);
            }
        };
        assert.equal((await switchTo(world, 'en', { fsImpl })).code, EXIT.FAILED);
        assert.ok(failed);
        assert.deepEqual(world.manifest().pending().map(e => e.key), [manifestKey.cart(c)]);
        const { code, out } = await switchTo(world, 'en');
        assert.equal(code, EXIT.OK, out);
        const t = world.manifest().object(manifestKey.template(c));
        assert.equal(t.id, world.fake.state.carts.find(x => x.id === cartId).templateId);
        assert.deepEqual(t.inactive, [oldTemplate]);
    });

    test('Serie ohne aktive Vorlage → Abbruch', async () => {
        const world = await deWorld();
        const cart = world.fake.state.carts.find(x => x.id === world.manifest().objectId(manifestKey.cart(recurring[2])));
        world.fake.state.templates.get(cart.templateId).active = false;
        const before = world.writes().length;
        const { code, out } = await switchTo(world, 'en');
        assert.equal(code, EXIT.FAILED);
        assert.match(out, /Vorlage ist nicht mehr aktiv – außerhalb des Werkzeugs geändert/);
        assert.ok(world.writes().slice(before).every(r => r.path !== '/api/carts/update' || r.body.id !== cart.id));
    });

    test('fremder Titel einer Ausgabe → Abbruch, kein Überschreiben', async () => {
        const world = await deWorld();
        const cart = world.fake.state.carts.find(x => x.id === world.manifest().objectId(manifestKey.cart(household.carts[5])));
        cart.title = 'Von Hand geändert';
        const { code, out } = await switchTo(world, 'en');
        assert.equal(code, EXIT.FAILED);
        assert.match(out, /Titel "Von Hand geändert" wurde außerhalb des Werkzeugs geändert/);
        assert.equal(cart.title, 'Von Hand geändert');
    });

    test('fremder Gruppen- oder Listenname → Abbruch', async () => {
        const world = await deWorld();
        world.fake.state.lists[0].name = 'Meine Liste';
        const { code, out } = await switchTo(world, 'en');
        assert.equal(code, EXIT.FAILED);
        assert.match(out, /Liste weekly_shop: Name "Meine Liste" wurde außerhalb des Werkzeugs geändert/);

        const other = await deWorld();
        other.fake.state.groups.find(g => g.id === other.manifest().objectId('group.london')).name = 'London!';
        const r = await switchTo(other, 'en');
        assert.equal(r.code, EXIT.FAILED);
        assert.match(r.out, /Gruppe london: Name "London!" wurde außerhalb des Werkzeugs geändert/);
    });

    test('Dry-run eines Sprachwechsels schreibt nichts und listet die Umbenennungen', async () => {
        const world = await deWorld();
        const before = world.writes().length;
        const text = world.manifestText();
        const { code, out } = await world.cli(['apply', '--lang', 'es', '--dry-run']);
        assert.equal(code, EXIT.OK, out);
        assert.equal(world.writes().length, before);
        assert.equal(world.manifestText(), text);
        assert.match(out, /\[dry-run\] Gruppe household: "Unser Zuhause 🏡" → /);
        assert.match(out, /\[dry-run\] .*\(mit neuer Vorlage\)/);
    });
});
