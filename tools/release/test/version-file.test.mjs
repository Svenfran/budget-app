import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { parseVersionJson, compareVersions, formatVersionJson, VersionError, MAX_VERSION_CODE } from '../src/version-file.mjs';

const json = (version, androidVersionCode) => JSON.stringify({ version, androidVersionCode });

describe('version.json', () => {
    test('gültige Werte werden gelesen', () => {
        assert.deepEqual(parseVersionJson(json('0.1.0', 10)), { version: '0.1.0', androidVersionCode: 10 });
        assert.deepEqual(parseVersionJson(json('12.0.345', MAX_VERSION_CODE)), { version: '12.0.345', androidVersionCode: MAX_VERSION_CODE });
    });

    for (const version of ['abc', '1.0', '1.0.0.0', '1.0.0-SNAPSHOT', '1.0.0+build', '01.0.0', 'v1.0.0', ' 1.0.0', '', 100]) {
        test(`ungültige Version ${JSON.stringify(version)} wird abgelehnt`, () => {
            assert.throws(() => parseVersionJson(json(version, 10)), VersionError);
        });
    }

    for (const code of [0, -1, 1.5, MAX_VERSION_CODE + 1, '10', null]) {
        test(`ungültiger androidVersionCode ${JSON.stringify(code)} wird abgelehnt`, () => {
            assert.throws(() => parseVersionJson(json('0.1.0', code)), /androidVersionCode/);
        });
    }

    test('fehlender oder unbekannter Schlüssel, kein Objekt, kaputtes JSON', () => {
        assert.throws(() => parseVersionJson('{"version":"0.1.0"}'), /androidVersionCode fehlt/);
        assert.throws(() => parseVersionJson('{"version":"0.1.0","androidVersionCode":10,"versionCode":10}'), /unbekannte Schlüssel versionCode/);
        assert.throws(() => parseVersionJson('[1]'), /JSON-Objekt/);
        assert.throws(() => parseVersionJson('{"version":'), /kein gültiges JSON/);
    });

    test('Versionen werden numerisch verglichen', () => {
        assert.ok(compareVersions('0.10.0', '0.9.9') > 0);
        assert.ok(compareVersions('1.0.0', '0.99.99') > 0);
        assert.ok(compareVersions('0.1.0', '0.1.1') < 0);
        assert.equal(compareVersions('2.3.4', '2.3.4'), 0);
    });

    test('Format: zwei Leerzeichen, abschließender Umbruch, Zeilenende wählbar', () => {
        assert.equal(formatVersionJson({ version: '0.1.0', androidVersionCode: 10 }), '{\n  "version": "0.1.0",\n  "androidVersionCode": 10\n}\n');
        assert.equal(formatVersionJson({ version: '0.1.0', androidVersionCode: 10 }, '\r\n'), '{\r\n  "version": "0.1.0",\r\n  "androidVersionCode": 10\r\n}\r\n');
    });
});
