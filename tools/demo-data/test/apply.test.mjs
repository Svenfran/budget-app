import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { loadDataset, text, textKey } from '../src/dataset.mjs';
import { EXIT } from '../src/cli.mjs';
import { newWorld, groupsNamed } from './apply-helpers.mjs';

const { dataset, i18n } = loadDataset();
const NAMES = Object.fromEntries(dataset.groups.map(g => [g.key, text(i18n, 'de', textKey.group(g))]));
const nonGetWrites = world => world.writes();

/** Prüft den Endzustand: je Demo-Gruppe genau eine Gruppe, Mitglieder ab Gruppenbeginn, Kategorien wie im Datensatz. */
function assertFinalState(world) {
    const { fake } = world;
    for (const group of dataset.groups) {
        const found = groupsNamed(fake, NAMES[group.key]);
        assert.equal(found.length, 1, `${group.key}: ${found.length} Gruppen`);
        const g = found[0];
        assert.equal(g.ownerId, fake.user(group.owner).id, group.key);
        assert.deepEqual([...g.memberIds].sort(), group.members.map(k => fake.user(k).id).sort(), group.key);
        for (const m of group.members) {
            const rows = fake.state.history.filter(h => h.groupId === g.id && h.userId === fake.user(m).id);
            assert.deepEqual(rows.map(r => r.start), [group.startDate], `${group.key}/${m}`);
        }
        const cats = fake.state.categories.filter(c => c.groupId === g.id).map(c => c.name).sort();
        assert.deepEqual(cats, group.categories.map(c => text(i18n, 'de', textKey.category(c))).sort(), group.key);
        assert.ok(fake.state.invitations.filter(i => i.groupId === g.id).every(i => !i.active), `${group.key}: Einladung offen`);
    }
}

describe('apply: Gruppen, Mitgliedschaften, Kategorien; Wiederaufnahme über alle Schreibzugriffe', () => {
    test('Erstlauf legt an und prüft; private Gruppe bleibt unverändert; kein GET …/invitation', async () => {
        const world = newWorld();
        const before = JSON.stringify({ g: world.privateGroup, c: world.fake.state.categories });
        const { code, out } = await world.apply();
        assert.equal(code, EXIT.OK, out);
        assert.match(out, /verify ok \(de\)/);
        assertFinalState(world);
        assert.equal(JSON.stringify({ g: world.privateGroup, c: world.fake.state.categories.filter(c => c.groupId === world.privateGroup.id) }),
            JSON.stringify({ g: JSON.parse(before).g, c: JSON.parse(before).c }));
        assert.ok(!world.fake.state.requests.some(r => r.method === 'GET' && /\/invitation$/.test(r.path)));
        assert.equal(world.manifest().state.language, 'de');
        assert.match(out, /Lokale DB-Anpassung \(SQL im Container\)/);
    });

    test('Zweitlauf: keine Schreib-Requests, kein schreibendes SQL', async () => {
        const world = newWorld();
        await world.apply();
        const writesBefore = nonGetWrites(world).length;
        const sqlBefore = world.fake.state.sqlCalls.length;
        const { code, out } = await world.apply();
        assert.equal(code, EXIT.OK, out);
        assert.equal(nonGetWrites(world).length, writesBefore);
        assert.deepEqual(world.fake.state.sqlCalls.slice(sqlBefore).map(c => c.kind), ['link']);
        assert.match(out, /apply \(de\): 0 Schreibzugriff/);
    });

    test('Teilfehler nach jedem Schreib-Request (vor/nach Verarbeitung) → Wiederaufnahme ohne Duplikate', async () => {
        const reference = newWorld();
        await reference.apply();
        const total = nonGetWrites(reference).length;
        assert.ok(total > 40);
        const cases = [];
        for (let at = 1; at <= total; at++) for (const mode of ['before', 'after']) cases.push({ at, mode });
        // unabhängige Welten (eigenes Fake, eigenes State-Verzeichnis) → parallel, um die Laufzeit zu begrenzen
        await Promise.all(cases.map(async ({ at, mode }) => {
            {
                const world = newWorld();
                world.fake.state.fail = { at, mode };
                const first = await world.apply();
                assert.equal(first.code, EXIT.FAILED, `at ${at}/${mode}`);
                world.fake.state.fail = null;
                const pendingGroup = world.manifest().pending().find(e => e.op === 'create' && e.key.startsWith('group.'));
                if (pendingGroup) {
                    // Gruppenanlage offen → immer Abbruch, egal ob die Gruppe angekommen ist
                    const requestsBefore = world.fake.state.requests.length;
                    const blocked = await world.apply();
                    assert.equal(blocked.code, EXIT.FAILED);
                    assert.match(blocked.out, /Offene Gruppenanlage im Journal/);
                    assert.equal(world.fake.state.requests.length, requestsBefore, 'Abbruch vor jedem Request');
                    // manuelle Klärung: angekommene Gruppe in der App löschen, dann Eintrag verwerfen
                    world.fake.state.groups = world.fake.state.groups.filter(g => g.name !== pendingGroup.target.name);
                    const discarded = await world.cli(['apply', '--discard-pending', pendingGroup.key]);
                    assert.equal(discarded.code, EXIT.OK, discarded.out);
                    assert.equal(world.fake.state.requests.length, requestsBefore, '--discard-pending sendet nichts');
                }
                const resumed = await world.apply();
                assert.equal(resumed.code, EXIT.OK, `at ${at}/${mode}:\n${resumed.out}`);
                assertFinalState(world);
                assert.deepEqual(world.manifest().pending(), []);
            }
        }));
    });

    test('kein Manifest, aber Gruppe mit Demo-Namen → Abbruch ohne Schreibzugriff', async () => {
        const world = newWorld();
        const ben = world.fake.user('ben');
        world.fake.state.groups.push({ id: 4711, name: 'Vacation in Spain ☀️', currencyCode: 'EUR', startDate: '2026-08-01',
            dateCreated: '2026-12-01T00:00:00Z', ownerId: ben.id, memberIds: new Set() });
        const { code, out } = await world.apply();
        assert.equal(code, EXIT.FAILED);
        assert.match(out, /"Vacation in Spain ☀️" \(Id 4711\), die nicht aus diesem Werkzeug stammt/);
        assert.deepEqual(nonGetWrites(world), []);
    });

    test('--discard-pending gilt nur für offene Gruppenanlagen', async () => {
        const world = newWorld();
        world.fake.state.fail = { at: 6, mode: 'before' };
        await world.apply();
        const open = world.manifest().pending()[0];
        assert.ok(!open.key.startsWith('group.'));
        const { code, out } = await world.cli(['apply', '--discard-pending', open.key]);
        assert.equal(code, EXIT.FAILED);
        assert.match(out, /nur für offene Gruppenanlagen/);
    });
});

describe('Einladung/Beitritt/Widerruf (Plan 3.6)', () => {
    const acceptRequests = world => world.fake.state.requests.filter(r => r.path === '/api/invitations/accept');

    test('accept → 403 MEMBER_ALREADY_EXISTS wird als Beitritt gewertet', async () => {
        const world = newWorld();
        const { fake } = world;
        fake.state.intercept = ({ path, body }) => {
            if (path !== '/api/invitations/accept') return undefined;
            const inv = fake.state.invitations.find(i => i.code === body.code);
            const g = fake.state.groups.find(x => x.id === inv.groupId);
            const anna = fake.user('anna');
            if (!g.memberIds.has(anna.id) && g.name === NAMES.household) {
                g.memberIds.add(anna.id);
                fake.state.history.push({ groupId: g.id, userId: anna.id, type: 'MEMBER', start: fake.state.today, end: null });
                return new Response(JSON.stringify({ code: 'MEMBER_ALREADY_EXISTS' }), { status: 403 });
            }
            return undefined;
        };
        const { code, out } = await world.apply();
        assert.equal(code, EXIT.OK, out);
        assertFinalState(world);
    });

    for (const [status, errorCode] of [[404, 'INVITATION_INVALID'], [410, 'INVITATION_EXPIRED']]) {
        test(`accept → ${status} ${errorCode} → Abbruch, Eintrag bleibt offen`, async () => {
            const world = newWorld();
            world.fake.state.intercept = ({ path }) => (path === '/api/invitations/accept'
                ? new Response(JSON.stringify({ code: errorCode }), { status }) : undefined);
            const { code, out } = await world.apply();
            assert.equal(code, EXIT.FAILED);
            assert.match(out, new RegExp(errorCode));
            assert.equal(acceptRequests(world).length, 1);
            assert.deepEqual(world.manifest().pending().map(e => e.op), ['join']);
        });
    }

    test('Mitglied ohne Journal-Eintrag → Abbruch', async () => {
        const world = newWorld();
        await world.apply();
        const m = world.manifest();
        delete m.state.objects['member.household.anna'];
        m.save();
        const { code, out } = await world.apply();
        assert.equal(code, EXIT.FAILED);
        assert.match(out, /anna ist Mitglied, ohne dass ein Beitritt im Journal steht/);
    });
});

describe('Löschen ungenutzter Standardkategorien (Wiederaufnahme)', () => {
    async function interruptedDelete(mode) {
        const reference = newWorld();
        await reference.apply();
        const at = nonGetWrites(reference).findIndex(r => r.path === '/api/groups/category/delete') + 1;
        const world = newWorld();
        world.fake.state.fail = { at, mode };
        await world.apply();
        world.fake.state.fail = null;
        const pending = world.manifest().pending();
        assert.equal(pending.length, 1);
        assert.equal(pending[0].op, 'delete');
        return { world, entry: pending[0] };
    }

    test('Id fehlt (Löschen kam an) → done ohne erneuten Request', async () => {
        const { world } = await interruptedDelete('after');
        const deletesBefore = world.fake.state.requests.filter(r => r.path === '/api/groups/category/delete').length;
        const { code, out } = await world.apply();
        assert.equal(code, EXIT.OK, out);
        assert.match(out, /ist bereits gelöscht/);
        assert.equal(world.fake.state.requests.filter(r => r.path === '/api/groups/category/delete').length, deletesBefore + 2);
    });

    test('unverändert vorhanden → Request wird wiederholt', async () => {
        const { world, entry } = await interruptedDelete('before');
        const { code, out } = await world.apply();
        assert.equal(code, EXIT.OK, out);
        assert.ok(!world.fake.state.categories.some(c => c.id === entry.target.id));
    });

    test('inzwischen umbenannt → Abbruch', async () => {
        const { world, entry } = await interruptedDelete('before');
        world.fake.state.categories.find(c => c.id === entry.target.id).name = 'Ferienhaus';
        const { code, out } = await world.apply();
        assert.equal(code, EXIT.FAILED);
        assert.match(out, /inzwischen umbenannt/);
    });

    test('inzwischen genutzt → Abbruch', async () => {
        const { world, entry } = await interruptedDelete('before');
        const cat = world.fake.state.categories.find(c => c.id === entry.target.id);
        world.fake.state.carts.push({ id: 1, groupId: cat.groupId, userId: world.fake.user('ben').id, title: 'x', amountCents: 100,
            date: '2026-08-02', categoryId: cat.id, recurrenceType: 'NONE', hasActiveTemplate: false });
        const { code, out } = await world.apply();
        assert.equal(code, EXIT.FAILED);
        assert.match(out, /inzwischen von Ausgaben genutzt/);
    });
});

describe('SQL-Schritt in apply', () => {
    test('Zuordnungsprüfung schlägt fehl → kein schreibendes SQL, kein Schreib-Request', async () => {
        const world = newWorld();
        const otherDb = async sql => (sql.includes('auth_session')
            ? ['ben', 'anna', 'clara'].map(k => `${world.fake.user(k).id}|0|${world.fake.user(k).name}`).join('\n')
            : assert.fail('schreibendes SQL nach fehlgeschlagener Zuordnung'));
        const { code, out } = await world.apply([], { executor: otherDb });
        assert.equal(code, EXIT.FAILED);
        assert.match(out, /DB-Zuordnungsprüfung fehlgeschlagen/);
        assert.deepEqual(nonGetWrites(world), []);
    });

    test('REST-Gegenprobe abweichend → Abbruch, Eintrag bleibt offen', async () => {
        const world = newWorld();
        const noop = async sql => (sql.includes('auth_session') ? world.fake.sql(sql) : 'RESULT updated\n');
        const { code, out } = await world.apply([], { executor: noop });
        assert.equal(code, EXIT.FAILED);
        assert.match(out, /REST-Gegenprobe: Mitgliedschaft von anna in household beginnt 2026-12-10 statt 2026-09-01/);
        assert.deepEqual(world.manifest().pending().map(e => e.op), ['backdate']);
    });

    test('psql meldet Rowcount ≠ 1 bzw. fehlende Gruppenzeile → Abbruch', async () => {
        for (const [result, pattern] of [['RESULT rowcount', /keine eindeutige offene MEMBER-Zeile/], ['RESULT group-mismatch', /passt nicht/]]) {
            const world = newWorld();
            const exec = async sql => (sql.includes('auth_session') ? world.fake.sql(sql) : `${result}\n`);
            const { code, out } = await world.apply([], { executor: exec });
            assert.equal(code, EXIT.FAILED);
            assert.match(out, pattern);
        }
    });

    for (const mode of ['before', 'after']) {
        test(`SQL-Verbindung bricht ${mode === 'before' ? 'vor' : 'nach'} der Ausführung ab → Wiederaufnahme`, async () => {
            const world = newWorld();
            world.fake.state.sqlFail = { mode };
            assert.equal((await world.apply()).code, EXIT.FAILED);
            const backdates = () => world.fake.state.sqlCalls.filter(c => c.kind === 'backdate').length;
            const before = backdates();
            const { code, out } = await world.apply();
            assert.equal(code, EXIT.OK, out);
            assertFinalState(world);
            if (mode === 'after') assert.match(out, /Beginn von anna ist bereits 2026-09-01/);
            // 6 Beitritte: household 1, spain 2, london 2, friends 1
            assert.equal(backdates() - before, 6 - (mode === 'after' ? 1 : 0));
        });
    }

    test('Gruppenname geht nur als psql-Variable ins SQL', async () => {
        const world = newWorld();
        await world.apply();
        for (const call of world.fake.state.sqlCalls.filter(c => c.kind === 'backdate')) {
            assert.ok(!call.script.includes(call.vars.name), 'Name im SQL-Text');
            assert.ok(Object.values(NAMES).includes(call.vars.name));
        }
    });
});

describe('apply --dry-run', () => {
    test('leerer Stand: keine Schreib-Requests, kein Journal, nur lesendes SQL; geplante Operationen werden genannt', async () => {
        const world = newWorld();
        const { code, out } = await world.apply(['--dry-run']);
        assert.equal(code, EXIT.OK, out);
        assert.deepEqual(nonGetWrites(world), []);
        assert.equal(world.manifestExists(), false);
        assert.deepEqual(world.fake.state.sqlCalls.map(c => c.kind), ['link']);
        assert.match(out, /\[dry-run\] Gruppe anlegen: spain "Urlaub in Spanien ☀️"/);
        assert.match(out, /\[dry-run\] Lokale DB-Anpassung: Beginn von clara in spain auf 2026-08-01/);
        assert.match(out, /\[dry-run\] Gruppe spain: Standardkategorie home löschen \(nach Anlage\)/);
    });

    test('nach Teilfehler: Dry-run zeigt die offenen Schritte, ändert nichts', async () => {
        const reference = newWorld();
        await reference.apply();
        const at = nonGetWrites(reference).findIndex(r => r.path === '/api/groups/category/add') + 1;
        const world = newWorld();
        world.fake.state.fail = { at, mode: 'before' };
        await world.apply();
        world.fake.state.fail = null;
        const manifestBefore = world.manifestText();
        const writesBefore = nonGetWrites(world).length;
        const { code, out } = await world.apply(['--dry-run']);
        assert.equal(code, EXIT.OK, out);
        assert.equal(nonGetWrites(world).length, writesBefore);
        assert.equal(world.manifestText(), manifestBefore);
        assert.match(out, /\[dry-run\] Gruppe household: Kategorie utilities "Nebenkosten 💡" anlegen/);
    });
});
