import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';
import { loadCredentials, parseEnvFile, CredentialsError } from '../src/credentials.mjs';

const FULL_ENV = {
    DEMO_BEN_EMAIL: 'ben@example.test', DEMO_BEN_PASSWORD: 'pw-ben-123',
    DEMO_ANNA_EMAIL: 'anna@example.test', DEMO_ANNA_PASSWORD: 'pw-anna-123',
    DEMO_CLARA_EMAIL: 'clara@example.test', DEMO_CLARA_PASSWORD: 'pw-clara-123'
};

function tempEnvFile(content) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-data-cred-'));
    const file = path.join(dir, '.env.local');
    fs.writeFileSync(file, content);
    return file;
}

describe('Zugangsdaten', () => {
    test('vollständig aus der Umgebung', () => {
        const creds = loadCredentials({ env: FULL_ENV });
        assert.equal(creds.anna.email, 'anna@example.test');
        assert.equal(creds.clara.password, 'pw-clara-123');
    });

    test('fehlende Werte → Abbruch mit Variablennamen, ohne Werte', () => {
        const env = { ...FULL_ENV };
        delete env.DEMO_ANNA_PASSWORD;
        env.DEMO_CLARA_EMAIL = '';
        assert.throws(() => loadCredentials({ env }), e => {
            assert.ok(e instanceof CredentialsError);
            assert.deepEqual(e.missing, ['DEMO_ANNA_PASSWORD', 'DEMO_CLARA_EMAIL']);
            assert.ok(!e.message.includes('pw-ben-123'));
            assert.ok(!e.message.includes('@example.test'));
            return true;
        });
    });

    test('ohne jede Quelle fehlen alle sechs Werte', () => {
        assert.throws(() => loadCredentials({ env: {} }), e => e.missing.length === 6);
    });

    test('.env.local ergänzt, Umgebung hat Vorrang', () => {
        const file = tempEnvFile([
            '# Kommentar',
            'DEMO_BEN_EMAIL=ben-file@example.test',
            'DEMO_BEN_PASSWORD="pw with spaces"',
            "DEMO_ANNA_EMAIL='anna-file@example.test'",
            'DEMO_ANNA_PASSWORD=pw-anna-file',
            'DEMO_CLARA_EMAIL=clara-file@example.test',
            'DEMO_CLARA_PASSWORD=pw-clara-file'
        ].join('\n'));
        const creds = loadCredentials({ env: { DEMO_BEN_EMAIL: 'ben-env@example.test' }, envFile: file });
        assert.equal(creds.ben.email, 'ben-env@example.test');
        assert.equal(creds.ben.password, 'pw with spaces');
        assert.equal(creds.anna.email, 'anna-file@example.test');
    });

    test('nicht vorhandene .env.local ist kein Fehler, solange die Umgebung reicht', () => {
        assert.doesNotThrow(() => loadCredentials({ env: FULL_ENV, envFile: path.join(os.tmpdir(), 'gibt-es-nicht.env') }));
    });

    test('Ausgabe per inspect, String und JSON verrät keine Werte', () => {
        const creds = loadCredentials({ env: FULL_ENV });
        const printed = [inspect(creds), String(creds.ben), JSON.stringify(creds)].join('\n');
        for (const secret of Object.values(FULL_ENV)) assert.ok(!printed.includes(secret), secret);
    });

    test('parseEnvFile ignoriert Leerzeilen, Kommentare und Zeilen ohne =', () => {
        assert.deepEqual(parseEnvFile('\n# x=1\nA=1\nkaputt\nB = 2 \r\n'), { A: '1', B: '2' });
    });
});
