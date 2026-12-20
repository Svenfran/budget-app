import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { gradleProblems, BUILD_GRADLE } from '../src/gradle.mjs';
import { runCheck } from '../src/commands.mjs';
import { createRepo, cleanup, GRADLE, POM } from './fixtures.mjs';

describe('build.gradle: Struktur', () => {
    test('liest version.json, keine Literale (auskommentierte und versionNameSuffix zählen nicht) → ok', () => {
        assert.deepEqual(gradleProblems(GRADLE), []);
    });

    for (const [label, literal] of [['versionCode 1', 'versionCode 1'], ['versionCode = 1', 'versionCode = 1'], ['versionCode(1)', 'versionCode(1)']]) {
        test(`versionCode-Literal (${label}) → Fehler`, () => {
            assert.deepEqual(gradleProblems(GRADLE.replace('versionCode appVersionCode', literal)), ['enthält ein versionCode-Literal']);
        });
    }

    for (const literal of ['versionName "1.0"', "versionName '1.0'", 'versionName = "1.0"']) {
        test(`versionName-Literal (${literal}) → Fehler`, () => {
            assert.deepEqual(gradleProblems(GRADLE.replace('versionName appVersionName', literal)), ['enthält ein versionName-Literal']);
        });
    }

    test('fehlende Referenz auf version.json → Fehler', () => {
        const withoutReference = GRADLE.replace("rootProject.file('../../version.json')", "file('version.json')");
        assert.deepEqual(gradleProblems(withoutReference), ["liest version.json nicht (rootProject.file('../../version.json') fehlt)"]);
    });

    test('nur auskommentierte Referenz zählt nicht', () => {
        const commented = GRADLE.replace("def versionJsonFile = rootProject.file('../../version.json')", "// def versionJsonFile = rootProject.file('../../version.json')");
        assert.equal(gradleProblems(commented).length, 1);
    });
});

describe('check mit build.gradle', () => {
    const synced = { version: '0.1.0', fe: '0.1.0', pom: POM.replace('0.0.1-SNAPSHOT', '0.1.0') };

    test('Literal in build.gradle macht check rot, obwohl alle Versionen stimmen', () => {
        const root = createRepo({ ...synced, gradle: GRADLE.replace('versionCode appVersionCode', 'versionCode 10') });
        try {
            const result = runCheck(root);
            assert.equal(result.ok, false);
            assert.ok(result.lines.some(l => l.startsWith('FEHLER') && l.includes('versionCode-Literal')));
        } finally {
            cleanup(root);
        }
    });

    test('fehlende build.gradle macht check rot', () => {
        const root = createRepo(synced);
        try {
            fs.rmSync(path.join(root, BUILD_GRADLE));
            const result = runCheck(root);
            assert.equal(result.ok, false);
            assert.ok(result.lines.some(l => l.includes(`${BUILD_GRADLE} fehlt`)));
        } finally {
            cleanup(root);
        }
    });
});
