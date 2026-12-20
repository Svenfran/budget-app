import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runReleaseCheck, predecessorProblems, ReleaseError } from '../src/release.mjs';
import { main, EXIT } from '../version.mjs';
import { createGitSetup, commitVersion, tagAnnotated, push, cloneOrigin, removeSetup, g } from './git-repos.mjs';

const pre = (root, apk = true) => runReleaseCheck(root, { mode: 'pre-release', apk });
const rel = (root, apk = true) => runReleaseCheck(root, { mode: 'release', apk });
const errors = result => result.lines.filter(l => l.startsWith('FEHLER'));

function assertOk(result) {
    assert.equal(result.ok, true, result.lines.join('\n'));
}

function assertFails(result, pattern) {
    assert.equal(result.ok, false, result.lines.join('\n'));
    assert.ok(errors(result).some(l => pattern.test(l)), `erwartet ${pattern}, bekommen:\n${errors(result).join('\n')}`);
}

/** Vorgänger v0.1.0 (Code 10) als annotiertes Tag im Remote; danach liegt main auf diesem Stand. */
function releasePredecessor(setup) {
    tagAnnotated(setup.work, 'v0.1.0');
    push(setup.work, 'v0.1.0');
}

/** Neuer Stand auf main, gepusht (wie nach dem Merge des Version-Bump-PRs). */
function bumpAndPush(setup, version, options) {
    commitVersion(setup.work, version, options);
    push(setup.work, 'main');
}

describe('Vorgängerregel (rein)', () => {
    const releases = [{ tag: 'v0.1.0', version: '0.1.0', androidVersionCode: 10 }, { tag: 'v0.2.0', version: '0.2.0', androidVersionCode: 11 }];

    test('erster Release ohne Vorgänger: kein Vergleich', () => {
        assert.deepEqual(predecessorProblems({ version: '0.0.1', androidVersionCode: 1 }, [], true), []);
        assert.deepEqual(predecessorProblems({ version: '0.0.1', androidVersionCode: 1 }, [], false), []);
    });

    test('Höchstwerte über alle Vorgänger, unabhängig von der Reihenfolge', () => {
        assert.deepEqual(predecessorProblems({ version: '0.3.0', androidVersionCode: 12 }, [...releases].reverse(), true), []);
        assert.deepEqual(predecessorProblems({ version: '0.3.0', androidVersionCode: 11 }, releases, false), []);
    });
});

describe('Release-Checks mit echten Git-Repos', () => {
    let setup;
    beforeEach(() => { setup = createGitSetup(); });
    afterEach(() => removeSetup(setup));

    describe('pre-release', () => {
        test('erster Release ohne Vorgänger: mit und ohne APK ok; legacy-Tag wird ignoriert', () => {
            g(setup.work, 'tag', 'legacy-ionic-frontend');
            push(setup.work, 'legacy-ionic-frontend');
            const result = pre(setup.work, true);
            assertOk(result);
            assert.ok(result.lines.some(l => l.includes('erster Release')));
            assertOk(pre(setup.work, false));
        });

        test('--apk mit größerem Code ok, mit gleichem Code Fehler', () => {
            releasePredecessor(setup);
            bumpAndPush(setup, '0.2.0', { bumpCode: true });
            assertOk(pre(setup.work, true));

            const other = createGitSetup();
            try {
                releasePredecessor(other);
                bumpAndPush(other, '0.2.0');
                assertFails(pre(other.work, true), /--apk: androidVersionCode 10 muss größer sein als der höchste Vorgänger-Code 10/);
            } finally {
                removeSetup(other);
            }
        });

        test('--apk mit kleinerem Code: Fehler', () => {
            releasePredecessor(setup);
            fs.writeFileSync(path.join(setup.work, 'version.json'), '{\n  "version": "0.1.0",\n  "androidVersionCode": 9\n}\n');
            g(setup.work, 'commit', '-q', '-am', 'code 9');
            bumpAndPush(setup, '0.2.0');
            assertFails(pre(setup.work, true), /androidVersionCode 9 muss größer sein/);
        });

        test('--no-apk mit gleichem Code ok, mit abweichendem Code Fehler', () => {
            releasePredecessor(setup);
            bumpAndPush(setup, '0.1.1');
            assertOk(pre(setup.work, false));

            bumpAndPush(setup, '0.1.2', { bumpCode: true });
            assertFails(pre(setup.work, false), /--no-apk: androidVersionCode 11 muss gleich dem höchsten Vorgänger-Code 10 sein/);
        });

        test('Version nicht größer als der Vorgänger: Fehler', () => {
            releasePredecessor(setup);
            bumpAndPush(setup, '0.0.9', { bumpCode: true });
            assertFails(pre(setup.work, true), /Version 0.0.9 ist nicht größer als die höchste Vorgängerversion 0.1.0/);
        });

        test('höherer Tag auf einem nicht erreichbaren Seitenzweig wird berücksichtigt', () => {
            g(setup.work, 'checkout', '-q', '-b', 'seitenzweig');
            commitVersion(setup.work, '0.5.0', { bumpCode: true });
            tagAnnotated(setup.work, 'v0.5.0');
            push(setup.work, 'v0.5.0');
            g(setup.work, 'checkout', '-q', 'main');
            bumpAndPush(setup, '0.2.0', { bumpCode: true });

            const result = pre(setup.work, true);
            assertFails(result, /Version 0.2.0 ist nicht größer als die höchste Vorgängerversion 0.5.0/);
            assertFails(result, /androidVersionCode 11 muss größer sein als der höchste Vorgänger-Code 11/);
        });

        test('ungültiger v*-Tag und v*-Tag ohne version.json sind Fehler', () => {
            g(setup.work, 'tag', '-a', 'v1.0', '-m', 'ungültig');
            const orphan = g(setup.work, 'commit-tree', g(setup.work, 'mktree'), '-m', 'leer');
            g(setup.work, 'tag', '-a', 'v0.0.5', '-m', 'ohne version.json', orphan);
            const result = pre(setup.work, true);
            assertFails(result, /Tag v1.0: keine gültige Version/);
            assertFails(result, /Tag v0.0.5: version.json fehlt im Tag-Commit/);
        });

        test('v*-Tag, dessen version.json eine andere Version nennt, ist ein Fehler', () => {
            tagAnnotated(setup.work, 'v0.0.7');
            bumpAndPush(setup, '0.2.0', { bumpCode: true });
            assertFails(pre(setup.work, true), /Tag v0.0.7: version.json nennt 0.1.0/);
        });

        test('unsauberes Arbeitsverzeichnis: Fehler', () => {
            fs.writeFileSync(path.join(setup.work, 'notiz.txt'), 'x');
            assertFails(pre(setup.work, true), /Arbeitsverzeichnis nicht sauber/);
        });

        test('HEAD ≠ origin/main (lokaler Commit nicht gepusht): Fehler', () => {
            commitVersion(setup.work, '0.2.0', { bumpCode: true });
            assertFails(pre(setup.work, true), /HEAD ist nicht origin\/main/);
        });

        test('Tag existiert schon lokal: Fehler', () => {
            tagAnnotated(setup.work, 'v0.1.0');
            assertFails(pre(setup.work, true), /Tag v0.1.0 existiert bereits lokal/);
        });

        test('Tag existiert nur im Remote: Fehler (nach dem Fetch auch lokal)', () => {
            const other = cloneOrigin(setup, 'other');
            tagAnnotated(other, 'v0.1.0');
            push(other, 'v0.1.0');
            assertFails(pre(setup.work, true), /Tag v0.1.0 existiert bereits im Remote/);
        });
    });

    describe('release', () => {
        test('annotierter Tag auf HEAD, nicht im Remote: ok', () => {
            tagAnnotated(setup.work, 'v0.1.0');
            assertOk(rel(setup.work, true));
            assertOk(rel(setup.work, false));
        });

        test('Tag fehlt: Fehler', () => {
            assertFails(rel(setup.work, true), /Tag v0.1.0 fehlt/);
        });

        test('leichtgewichtiger Tag: Fehler', () => {
            g(setup.work, 'tag', 'v0.1.0');
            assertFails(rel(setup.work, true), /Tag v0.1.0 ist nicht annotiert/);
        });

        test('Tag zeigt nicht auf HEAD: Fehler', () => {
            tagAnnotated(setup.work, 'v0.1.0');
            g(setup.work, 'commit', '-q', '--allow-empty', '-m', 'danach');
            assertFails(rel(setup.work, true), /Tag v0.1.0 zeigt nicht auf HEAD/);
        });

        test('gleichnamiger Tag schon im Remote: Fehler', () => {
            tagAnnotated(setup.work, 'v0.1.0');
            push(setup.work, 'v0.1.0');
            assertFails(rel(setup.work, true), /Tag v0.1.0 existiert bereits im Remote/);
        });

        test('Vorgängerregel gilt auch hier, der eigene Tag bleibt außen vor', () => {
            releasePredecessor(setup);
            bumpAndPush(setup, '0.2.0');
            tagAnnotated(setup.work, 'v0.2.0');
            const result = rel(setup.work, false);
            assertOk(result);
            assert.ok(result.lines.some(l => l.includes('Vorgänger: v0.1.0 (10)')), result.lines.join('\n'));
            assertFails(rel(setup.work, true), /--apk: androidVersionCode 10 muss größer sein/);
        });
    });

    describe('Remote-Fälle', () => {
        test('veralteter Tracking-Branch: main ist im Remote weitergezogen → nach dem Fetch HEAD ≠ origin/main', () => {
            const other = cloneOrigin(setup, 'other');
            g(other, 'commit', '-q', '--allow-empty', '-m', 'woanders gemergt');
            push(other, 'main');
            assert.equal(g(setup.work, 'rev-parse', 'origin/main'), g(setup.work, 'rev-parse', 'HEAD'), 'vor dem Check lokal scheinbar aktuell');
            assertFails(pre(setup.work, true), /HEAD ist nicht origin\/main/);
        });

        test('höherer v*-Tag nur im Remote wird nach dem Fetch berücksichtigt', () => {
            const other = cloneOrigin(setup, 'other');
            g(other, 'checkout', '-q', '-b', 'hotfix');
            commitVersion(other, '0.9.0', { bumpCode: true });
            tagAnnotated(other, 'v0.9.0');
            push(other, 'v0.9.0');
            bumpAndPush(setup, '0.2.0', { bumpCode: true });
            assertFails(pre(setup.work, true), /Version 0.2.0 ist nicht größer als die höchste Vorgängerversion 0.9.0/);
        });

        test('Remote nicht erreichbar: Abbruch', () => {
            fs.rmSync(setup.origin, { recursive: true, force: true });
            assert.throws(() => pre(setup.work, true), err => err instanceof ReleaseError && /Remote origin nicht erreichbar/.test(err.message));
        });

        test('flacher Klon: Abbruch', () => {
            g(setup.work, 'commit', '-q', '--allow-empty', '-m', 'zweiter');
            push(setup.work, 'main');
            const shallow = cloneOrigin(setup, 'shallow', '--depth', '1');
            assert.throws(() => pre(shallow, true), err => err instanceof ReleaseError && /Flacher Klon/.test(err.message));
        });

        test('lokaler und Remote-Tag gleichen Namens mit verschiedenen Objekten: Fehler', () => {
            const other = cloneOrigin(setup, 'other');
            tagAnnotated(other, 'v0.0.1');
            push(other, 'v0.0.1');
            g(setup.work, 'tag', '-a', 'v0.0.1', '-m', 'anderer Inhalt');
            assertFails(pre(setup.work, true), /Tag v0.0.1 zeigt lokal und im Remote auf verschiedene Objekte/);
        });
    });

    describe('CLI', () => {
        const run = args => {
            const lines = [];
            const code = main(args, { out: l => lines.push(l), err: l => lines.push(l) });
            return { code, text: lines.join('\n') };
        };

        test('--pre-release --no-apk: 0; Fehler: 1', () => {
            assert.equal(run(['check', '--pre-release', '--no-apk', '--root', setup.work]).code, EXIT.OK);
            tagAnnotated(setup.work, 'v0.1.0');
            assert.equal(run(['check', '--pre-release', '--no-apk', '--root', setup.work]).code, EXIT.FAILED);
            assert.equal(run(['check', '--release', '--no-apk', '--root', setup.work]).code, EXIT.OK);
        });

        test('Abbruch (Remote weg): 1 mit Meldung', () => {
            fs.rmSync(setup.origin, { recursive: true, force: true });
            const result = run(['check', '--pre-release', '--apk', '--root', setup.work]);
            assert.equal(result.code, EXIT.FAILED);
            assert.match(result.text, /FEHLER: Remote origin nicht erreichbar/);
        });
    });
});

describe('CLI: Release-Optionen', () => {
    const usage = args => main(args, { out: () => undefined, err: () => undefined });

    for (const args of [
        ['check', '--pre-release'], ['check', '--release'], ['check', '--pre-release', '--apk', '--no-apk'],
        ['check', '--apk'], ['check', '--pre-release', '--release', '--apk'], ['set', '1.0.0', '--apk']
    ]) {
        test(`${JSON.stringify(args)} → 2`, () => assert.equal(usage(args), EXIT.USAGE));
    }
});
