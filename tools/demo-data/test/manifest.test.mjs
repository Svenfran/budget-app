import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Manifest, manifestPath, journaled, ManifestError, RENAME_ATTEMPTS } from '../src/manifest.mjs';

const tempFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'demo-data-manifest-')), 'localhost_9090.json');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));

describe('Manifest und Journal', () => {
    test('Pfad je Port, unabhängig vom Loopback-Host', () => {
        assert.equal(path.basename(manifestPath({ host: '127.0.0.1', port: 9091 }, '/x')), 'localhost_9091.json');
    });

    test('fehlende Datei → leeres Manifest, ohne Datei anzulegen', () => {
        const file = tempFile();
        const m = Manifest.load(file);
        assert.deepEqual(m.state.objects, {});
        assert.equal(fs.existsSync(file), false);
    });

    test('pending wird vor dem Request geschrieben, done danach mit Server-Id', async () => {
        const file = tempFile();
        const m = Manifest.load(file);
        let seenDuringRequest;
        await journaled(m, { key: 'group.spain', op: 'create', target: { lang: 'de' } }, async () => {
            seenDuringRequest = readJson(file).journal.at(-1);
            return { id: 77 };
        }, res => ({ id: res.id }));
        assert.equal(seenDuringRequest.status, 'pending');
        assert.equal(seenDuringRequest.key, 'group.spain');
        const saved = readJson(file);
        assert.equal(saved.journal.at(-1).status, 'done');
        assert.deepEqual(saved.objects['group.spain'], { id: 77 });
        assert.equal(Manifest.load(file).objectId('group.spain'), 77);
    });

    test('Fehler im Request → Eintrag bleibt pending, kein Objekt', async () => {
        const file = tempFile();
        const m = Manifest.load(file);
        await assert.rejects(journaled(m, { key: 'cart.x', op: 'create' }, async () => { throw new Error('Netz weg'); }));
        const reloaded = Manifest.load(file);
        assert.deepEqual(reloaded.pending().map(e => e.key), ['cart.x']);
        assert.equal(reloaded.hasObject('cart.x'), false);
    });

    test('atomares Schreiben: scheitert das Umbenennen, bleibt die alte Datei unverändert und keine Temp-Datei zurück', () => {
        const file = tempFile();
        const m = Manifest.load(file);
        m.state.objects.a = { id: 1 };
        m.save();
        const before = fs.readFileSync(file, 'utf8');
        const failingFs = { ...fs, renameSync: () => { throw new Error('rename kaputt'); } };
        const broken = Manifest.load(file, { fsImpl: failingFs });
        broken.state.objects.b = { id: 2 };
        assert.throws(() => broken.save(), /rename kaputt/);
        assert.equal(fs.readFileSync(file, 'utf8'), before);
        assert.deepEqual(fs.readdirSync(path.dirname(file)), ['localhost_9090.json']);
    });

    test('kurze Windows-Sperre beim Umbenennen (EPERM) wird mit Wiederholung überbrückt; dauerhafte nicht', () => {
        const file = tempFile();
        const lockedFs = failures => ({
            ...fs,
            renameSync(from, to) {
                if (failures-- > 0) throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
                return fs.renameSync(from, to);
            }
        });
        const m = Manifest.load(file, { fsImpl: lockedFs(2) });
        m.begin({ key: 'k', op: 'create' });
        assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).journal.length, 1);

        const stuck = Manifest.load(file, { fsImpl: lockedFs(RENAME_ATTEMPTS) });
        assert.throws(() => stuck.begin({ key: 'k2', op: 'create' }), /EPERM/);
        assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).journal.length, 1);
        assert.deepEqual(fs.readdirSync(path.dirname(file)), [path.basename(file)]);
    });

    test('discard verwirft nur offene Einträge des Schlüssels', () => {
        const m = Manifest.load(tempFile());
        m.begin({ key: 'group.spain', op: 'create' });
        m.begin({ key: 'group.london', op: 'create' });
        m.discard('group.spain');
        assert.deepEqual(m.pending().map(e => e.key), ['group.london']);
        assert.throws(() => m.discard('group.spain'), ManifestError);
    });

    test('complete eines nicht offenen Eintrags wird abgelehnt', () => {
        const m = Manifest.load(tempFile());
        const e = m.begin({ key: 'k', op: 'create' });
        m.complete(e.seq, { object: { id: 1 } });
        assert.throws(() => m.complete(e.seq), ManifestError);
    });

    test('unbekannte Manifest-Version wird abgelehnt', () => {
        const file = tempFile();
        fs.writeFileSync(file, JSON.stringify({ version: 99 }));
        assert.throws(() => Manifest.load(file), /Version 99/);
    });
});
