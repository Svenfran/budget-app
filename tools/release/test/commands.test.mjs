import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runCheck, runSet } from '../src/commands.mjs';
import { createRepo, read, snapshot, cleanup, POM, packageJson, packageLock } from './fixtures.mjs';

function withRepo(options, fn) {
    const root = createRepo(options);
    try {
        return fn(root);
    } finally {
        cleanup(root);
    }
}

describe('check', () => {
    test('alles synchron → ok', () => withRepo({ version: '0.1.0', fe: '0.1.0', pom: POM.replace('0.0.1-SNAPSHOT', '0.1.0') }, root => {
        const result = runCheck(root);
        assert.equal(result.ok, true, result.lines.join('\n'));
        assert.equal(result.lines.filter(l => l.startsWith('OK')).length, 4);
    }));

    const synced = { version: '0.1.0', fe: '0.1.0', pom: POM.replace('0.0.1-SNAPSHOT', '0.1.0') };
    const cases = [
        ['FE package.json', { ...synced, fe: '0.0.9', lockRoot: '0.1.0', lockPkg: '0.1.0' }, 'ionic-frontend/package.json:'],
        ['Lockfile Root', { ...synced, lockRoot: '0.0.9', lockPkg: '0.1.0' }, 'package-lock.json (version)'],
        ['Lockfile packages[""]', { ...synced, lockRoot: '0.1.0', lockPkg: '0.0.9' }, 'packages[""].version'],
        ['BE pom.xml', { ...synced, pom: POM.replace('0.0.1-SNAPSHOT', '0.1.0-SNAPSHOT') }, 'pom.xml (Projekt-<version>)']
    ];
    for (const [label, options, expected] of cases) {
        test(`Abweichung ${label} wird erkannt und als einzige genannt`, () => withRepo(options, root => {
            const result = runCheck(root);
            assert.equal(result.ok, false);
            const deviations = result.lines.filter(l => l.startsWith('ABWEICHUNG'));
            assert.equal(deviations.length, 1, deviations.join('\n'));
            assert.ok(deviations[0].includes(expected), deviations[0]);
        }));
    }

    test('fehlendes Ziel wird als Fehler gemeldet, die übrigen weiter geprüft', () => withRepo(synced, root => {
        fs.rmSync(path.join(root, 'spring-backend/pom.xml'));
        const result = runCheck(root);
        assert.equal(result.ok, false);
        assert.ok(result.lines.some(l => l.startsWith('FEHLER') && l.includes('pom.xml fehlt')));
        assert.equal(result.lines.filter(l => l.startsWith('OK')).length, 3);
    }));

    test('fehlende oder ungültige version.json wirft', () => {
        withRepo({}, root => {
            fs.rmSync(path.join(root, 'version.json'));
            assert.throws(() => runCheck(root), /version.json fehlt/);
        });
        withRepo({ versionJson: '{"version":"0.1.0-SNAPSHOT","androidVersionCode":10}' }, root => {
            assert.throws(() => runCheck(root), /Ungültige Version/);
        });
    });
});

describe('set', () => {
    for (const eol of ['\n', '\r\n']) {
        test(`synchronisiert alle Ziele und ändert sonst nichts (${JSON.stringify(eol)})`, () => withRepo({ version: '0.0.1', code: 10, eol }, root => {
            runSet(root, '0.1.0');
            assert.equal(read(root, 'version.json'), `{${eol}  "version": "0.1.0",${eol}  "androidVersionCode": 10${eol}}${eol}`);
            assert.equal(read(root, 'ionic-frontend/package.json'), packageJson('0.1.0').replace(/\n/g, eol));
            assert.equal(read(root, 'ionic-frontend/package-lock.json'), packageLock('0.1.0').replace(/\n/g, eol));
            const pom = read(root, 'spring-backend/pom.xml');
            assert.equal(pom, POM.replace('<version>0.0.1-SNAPSHOT</version>', '<version>0.1.0</version>').replace(/\n/g, eol));
            assert.ok(pom.includes('<version>2.7.3</version>'), 'Parent-Version bleibt');
            assert.ok(pom.includes('<version>0.11.5</version>'), 'Abhängigkeits-Version bleibt');
            assert.equal(runCheck(root).ok, true);
        }));
    }

    test('--bump-code erhöht den Code um genau 1', () => withRepo({ code: 10 }, root => {
        runSet(root, '0.2.0', { bumpCode: true });
        assert.deepEqual(JSON.parse(read(root, 'version.json')), { version: '0.2.0', androidVersionCode: 11 });
    }));

    test('ohne --bump-code bleibt der Code', () => withRepo({ code: 10 }, root => {
        runSet(root, '0.1.1');
        assert.equal(JSON.parse(read(root, 'version.json')).androidVersionCode, 10);
    }));

    test('--bump-code über die Obergrenze wird abgelehnt, nichts wird geschrieben', () => withRepo({ code: 2_100_000_000 }, root => {
        const before = snapshot(root);
        assert.throws(() => runSet(root, '0.2.0', { bumpCode: true }), /androidVersionCode/);
        assert.deepEqual(snapshot(root), before);
    }));

    for (const version of ['abc', '0.1.0-SNAPSHOT', '1.0']) {
        test(`ungültige Version ${version} wird abgelehnt, nichts wird geschrieben`, () => withRepo({}, root => {
            const before = snapshot(root);
            assert.throws(() => runSet(root, version), /Ungültige Version/);
            assert.deepEqual(snapshot(root), before);
        }));
    }

    test('ein unlesbares Ziel verhindert jedes Schreiben', () => withRepo({}, root => {
        fs.writeFileSync(path.join(root, 'ionic-frontend/package-lock.json'), '{ kaputt');
        const before = snapshot(root);
        assert.throws(() => runSet(root, '0.2.0'), /package-lock.json: kein gültiges JSON/);
        assert.deepEqual(snapshot(root), before);
    }));
});
