import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { ApiClient, ApiError, WrongAccountError, WriteNotAllowedError, withSessions, sessionIdFromToken } from '../src/api-client.mjs';
import { ContractError } from '../src/shape-check.mjs';
import { createFakeBackend, addDemoUsers, demoCredentials } from './fake-backend.mjs';

function setup({ expectedName = 'Ben', allowWrites = false } = {}) {
    const fake = createFakeBackend();
    addDemoUsers(fake);
    const lines = [];
    const log = { info: l => lines.push(l), warn: l => lines.push(l), error: l => lines.push(l), debug: l => lines.push(l) };
    const client = new ApiClient({
        baseUrl: 'http://localhost:9090', userKey: 'ben', credential: demoCredentials(fake).ben, expectedName,
        lang: 'en', fetchImpl: fake.fetch, log, allowWrites
    });
    return { fake, client, lines };
}

describe('API-Client', () => {
    test('Login und Header: Accept-Language, X-Error-Format, Authorization, DeviceId, redirect manual', async () => {
        const { fake, client } = setup();
        await client.login();
        await client.call('sidenav');
        const [login, sidenav] = fake.state.requests;
        assert.equal(login.headers['accept-language'], 'en');
        assert.equal(login.headers.authorization, undefined);
        assert.equal(login.body.deviceId, 'divvy-demo-data-ben');
        assert.equal(sidenav.headers['accept-language'], 'en');
        assert.equal(sidenav.headers['x-error-format'], 'json');
        assert.match(sidenav.headers.authorization, /^Bearer \S+\.\S+\.\S+$/);
        assert.equal(sidenav.headers.deviceid, 'divvy-demo-data-ben');
        assert.ok(fake.state.requests.every(r => r.redirect === 'manual'));
        assert.equal(client.userId, fake.user('ben').id);
    });

    test('401 → genau ein Refresh und eine Wiederholung', async () => {
        const { fake, client } = setup();
        await client.login();
        fake.expireAccessTokens();
        await client.call('sidenav');
        assert.deepEqual(fake.state.requests.map(r => r.path), [
            '/api/auth/authenticate', '/api/groups/sidenav', '/api/auth/refresh', '/api/groups/sidenav'
        ]);
    });

    test('zweiter 401 nach dem Refresh → Abbruch', async () => {
        const { fake, client } = setup();
        await client.login();
        fake.state.intercept = ({ path }) => (path === '/api/groups/sidenav'
            ? new Response(JSON.stringify({ code: 'UNAUTHENTICATED' }), { status: 401 }) : undefined);
        await assert.rejects(client.call('sidenav'), e => e instanceof ApiError && e.status === 401 && e.code === 'UNAUTHENTICATED');
        assert.equal(fake.state.requests.filter(r => r.path === '/api/auth/refresh').length, 1);
    });

    test('3xx → Abbruch ohne Folge-Request', async () => {
        const { fake, client } = setup();
        await client.login();
        fake.state.intercept = () => new Response(null, { status: 302, headers: { Location: 'https://evil.example.com/' } });
        await assert.rejects(client.call('sidenav'), e => e instanceof ApiError && e.code === 'REDIRECT');
        assert.equal(fake.state.requests.length, 2);
        assert.ok(fake.state.requests.every(r => r.url.startsWith('http://localhost:9090/')));
    });

    test('Login-Name ≠ erwartet → Abbruch und Session wird beendet', async () => {
        const { fake, client } = setup({ expectedName: 'Anna' });
        await assert.rejects(client.login(), WrongAccountError);
        assert.equal(fake.state.requests.at(-1).path, '/api/auth/logout');
        assert.ok([...fake.state.sessions.values()].every(s => s.revoked));
    });

    test('Fehl-Login (403 ohne Body) → LOGIN_FAILED', async () => {
        const fake = createFakeBackend();
        addDemoUsers(fake);
        const client = new ApiClient({
            baseUrl: 'http://localhost:9090', userKey: 'ben', credential: { email: 'ben@example.test', password: 'falsch' },
            expectedName: 'Ben', fetchImpl: fake.fetch, log: { info() {}, warn() {}, error() {}, debug() {} }
        });
        await assert.rejects(client.login(), e => e.code === 'LOGIN_FAILED' && e.status === 403);
    });

    test('Fehlerantwort liefert code aus dem JSON-Body', async () => {
        const { fake, client } = setup();
        await client.login();
        fake.state.intercept = () => new Response(JSON.stringify({ code: 'GROUP_NOT_FOUND', message: 'x' }), { status: 404 });
        await assert.rejects(client.call('members', { params: { groupId: 5 } }), e => e.code === 'GROUP_NOT_FOUND' && e.status === 404);
    });

    test('Antwort mit Vertragsabweichung → ContractError', async () => {
        const { fake, client } = setup();
        await client.login();
        fake.state.intercept = () => new Response(JSON.stringify([{ id: 1, name: 'X' }]), { status: 200 });
        await assert.rejects(client.call('sidenav'), ContractError);
    });

    test('schreibende Endpunkte sind ohne allowWrites gesperrt, ohne Request', async () => {
        const { fake, client } = setup();
        await client.login();
        const before = fake.state.requests.length;
        await assert.rejects(client.call('groupAdd', { body: { name: 'X' } }), WriteNotAllowedError);
        assert.equal(fake.state.requests.length, before);
    });

    test('withSessions meldet im finally ab, auch bei Fehler und nach teilweisem Login', async () => {
        const { fake, client } = setup();
        const failing = new ApiClient({
            baseUrl: 'http://localhost:9090', userKey: 'anna', credential: demoCredentials(fake).anna, expectedName: 'Falsch',
            fetchImpl: fake.fetch, log: { info() {}, warn() {}, error() {}, debug() {} }
        });
        await assert.rejects(withSessions([client, failing], async () => 'nie'), WrongAccountError);
        assert.ok([...fake.state.sessions.values()].every(s => s.revoked));
        assert.equal(client.loggedIn, false);

        const ok = setup();
        await assert.rejects(withSessions([ok.client], async () => { throw new Error('mittendrin'); }), /mittendrin/);
        assert.equal(ok.fake.state.requests.at(-1).path, '/api/auth/logout');
    });

    test('sid aus dem Token; Token und sid erscheinen nicht im Log', async () => {
        const { fake, client, lines } = setup();
        await client.login();
        await client.call('sidenav');
        const session = [...fake.state.sessions.values()][0];
        assert.equal(client.sessionId, session.id);
        const all = lines.join('\n');
        assert.ok(!all.includes(session.token));
        assert.ok(!all.includes(session.refreshToken));
        assert.doesNotMatch(all, /\bsid\b/);
    });

    test('sessionIdFromToken lehnt Tokens ohne gültige sid ab', () => {
        const tok = payload => `x.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.y`;
        assert.equal(sessionIdFromToken(tok({ sid: '42' })), 42);
        assert.throws(() => sessionIdFromToken(tok({ sid: '0' })));
        assert.throws(() => sessionIdFromToken(tok({ sid: '1; DROP' })));
        assert.throws(() => sessionIdFromToken('kein-jwt'));
    });
});
