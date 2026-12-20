import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { main, EXIT } from '../version.mjs';
import { createRepo, read, cleanup, POM } from './fixtures.mjs';

function run(args) {
    const out = [];
    const err = [];
    const code = main(args, { out: l => out.push(l), err: l => err.push(l) });
    return { code, out: out.join('\n'), err: err.join('\n') };
}

describe('CLI', () => {
    test('check: synchron → 0, Abweichung → 1', () => {
        const root = createRepo({ version: '0.1.0', fe: '0.1.0', pom: POM.replace('0.0.1-SNAPSHOT', '0.1.0') });
        try {
            assert.equal(run(['check', '--root', root]).code, EXIT.OK);
        } finally {
            cleanup(root);
        }
        const drifted = createRepo({ version: '0.1.0', fe: '0.0.9' });
        try {
            const result = run(['check', '--root', drifted]);
            assert.equal(result.code, EXIT.FAILED);
            assert.match(result.err, /ABWEICHUNG/);
        } finally {
            cleanup(drifted);
        }
    });

    test('set mit --bump-code schreibt und meldet 0', () => {
        const root = createRepo({ version: '0.1.0', code: 10 });
        try {
            const result = run(['set', '0.2.0', '--bump-code', '--root', root]);
            assert.equal(result.code, EXIT.OK, result.err);
            assert.deepEqual(JSON.parse(read(root, 'version.json')), { version: '0.2.0', androidVersionCode: 11 });
            assert.equal(run(['check', '--root', root]).code, EXIT.OK);
        } finally {
            cleanup(root);
        }
    });

    test('Fehler in version.json → 1 mit Meldung', () => {
        const root = createRepo({ versionJson: '{' });
        try {
            const result = run(['check', '--root', root]);
            assert.equal(result.code, EXIT.FAILED);
            assert.match(result.err, /FEHLER: version.json: kein gültiges JSON/);
        } finally {
            cleanup(root);
        }
    });

    for (const args of [[], ['deploy'], ['set'], ['set', '1.0.0', '2.0.0'], ['check', 'extra'], ['check', '--bump-code'], ['check', '--unbekannt']]) {
        test(`Aufruffehler ${JSON.stringify(args)} → 2`, () => {
            assert.equal(run(args).code, EXIT.USAGE);
        });
    }
});
