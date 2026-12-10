import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { parseTarget, TargetNotAllowedError } from '../src/target-guard.mjs';

describe('Ziel-Allowlist (nur Loopback)', () => {
    for (const [raw, baseUrl] of [
        ['http://localhost:9090', 'http://localhost:9090'],
        ['http://localhost:9090/', 'http://localhost:9090'],
        ['http://127.0.0.1:9090', 'http://127.0.0.1:9090'],
        ['http://[::1]:9090', 'http://[::1]:9090'],
        ['http://LOCALHOST:9091', 'http://localhost:9091']
    ]) {
        test(`erlaubt ${raw}`, () => {
            assert.equal(parseTarget(raw).baseUrl, baseUrl);
        });
    }

    for (const [raw, why] of [
        ['http://192.168.0.10:9090', 'LAN-IP 192.168/16'],
        ['http://10.0.0.5:9090', 'LAN-IP 10/8'],
        ['http://172.16.3.4:9090', 'LAN-IP 172.16/12'],
        ['http://172.31.255.1:9090', 'LAN-IP 172.16/12 (Ende)'],
        ['http://8.8.8.8:9090', 'öffentliche IP'],
        ['http://127.0.0.2:9090', 'andere Loopback-Adresse außerhalb der Liste'],
        ['http://example.com:9090', 'DNS-Name'],
        ['http://localhost.example.com:9090', 'DNS-Name mit localhost-Präfix'],
        ['https://localhost:9090', 'https'],
        ['https://budget-app-production.up.railway.app', 'Railway'],
        ['http://divvy.up.railway.app:80', 'Railway mit http'],
        ['http://user:pass@localhost:9090', 'Userinfo'],
        ['http://user@localhost:9090', 'Userinfo ohne Passwort'],
        ['http://localhost:9090@evil.example.com:9090', 'Host-Verwechslung per @'],
        ['http://localhost', 'fehlender Port'],
        ['http://localhost:80', 'Standardport wird vom Parser entfernt'],
        ['http://localhost:9090/api', 'Pfad'],
        ['http://localhost:9090?x=1', 'Query'],
        ['http://localhost:9090#frag', 'Fragment'],
        ['http://localhost:9090#', 'leeres Fragment'],
        ['ftp://localhost:9090', 'anderes Protokoll'],
        ['localhost:9090', 'ohne Schema'],
        ['kaputt', 'keine URL'],
        ['', 'leer']
    ]) {
        test(`lehnt ab: ${raw || '(leer)'} – ${why}`, () => {
            assert.throws(() => parseTarget(raw), TargetNotAllowedError);
        });
    }

    test('Meldung nennt die erlaubten Ziele', () => {
        assert.throws(() => parseTarget('http://192.168.0.10:9090'), /nur http:\/\/localhost/);
    });
});
