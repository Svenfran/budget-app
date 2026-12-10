import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createLogger, redact, redactString } from '../src/log.mjs';

function capture() {
    const lines = [];
    return { log: createLogger({ write: l => lines.push(l), debug: true }), lines };
}

describe('Log-Maskierung', () => {
    test('Passwort, Token, Refresh-Token und Authorization werden maskiert', () => {
        const masked = redact({
            email: 'ben@example.test', password: 'geheim', deviceId: 'divvy-demo-data-ben',
            token: 'eyJhbGciOi.payload.sig', refreshToken: 'rt-123', headers: { Authorization: 'Bearer eyJabc' }
        });
        assert.deepEqual(masked, {
            email: '***@***', password: '***', deviceId: 'divvy-demo-data-ben',
            token: '***', refreshToken: '***', headers: { Authorization: '***' }
        });
    });

    test('Einladungscode wird maskiert, Fehlercode bleibt lesbar', () => {
        assert.deepEqual(redact({ code: 'AB2C-DE3F' }), { code: '***' });
        assert.deepEqual(redact({ code: 'MEMBER_ALREADY_EXISTS', message: 'x' }), { code: 'MEMBER_ALREADY_EXISTS', message: 'x' });
    });

    test('Session-Id (sid) wird maskiert', () => {
        assert.deepEqual(redact({ sid: 4711, sessionId: 4711 }), { sid: '***', sessionId: 4711 });
    });

    test('Bearer-Token und E-Mail-Adressen in Freitext werden maskiert', () => {
        assert.equal(redactString('Authorization: Bearer eyJ.abc.def für ben@example.test'),
            'Authorization: Bearer *** für ***@***');
    });

    test('verschachtelte Arrays und Fehlerobjekte werden maskiert', () => {
        const masked = redact([{ nested: { password: 'x' } }, new Error('Login für anna@example.test fehlgeschlagen')]);
        assert.deepEqual(masked, [{ nested: { password: '***' } }, { name: 'Error', message: 'Login für ***@*** fehlgeschlagen' }]);
    });

    test('Logger schreibt keine Secrets, auch nicht auf DEBUG', () => {
        const { log, lines } = capture();
        log.info('Login', { email: 'clara@example.test', password: 'pw-clara', refreshToken: 'rt' });
        log.debug('Antwort', { token: 'eyJ.x.y', code: 'XY7Z-1234' });
        log.error('Fehler mit Bearer abc.def');
        const all = lines.join('\n');
        for (const secret of ['clara@example.test', 'pw-clara', 'eyJ.x.y', 'XY7Z-1234', 'abc.def']) {
            assert.ok(!all.includes(secret), secret);
        }
        assert.equal(lines.length, 3);
    });

    test('DEBUG ist ohne Schalter stumm', () => {
        const lines = [];
        createLogger({ write: l => lines.push(l) }).debug('x');
        assert.deepEqual(lines, []);
    });

    test('zyklische Objekte brechen nicht', () => {
        const a = { name: 'a' };
        a.self = a;
        assert.deepEqual(redact(a), { name: 'a', self: '[zyklisch]' });
    });
});
