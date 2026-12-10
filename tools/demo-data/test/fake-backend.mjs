// In-Memory-Fake der genutzten Endpunkte (DIV-147). Phase 2: Login/Refresh/Logout und Lesepfade; Routen und
// Antwortformen kommen aus src/contract.mjs, damit Fake und Client denselben Vertrag nutzen.

import { ENDPOINTS } from '../src/contract.mjs';
import { commonDenominator, roundBalances } from '../src/expected.mjs';
import { text, textKey } from '../src/dataset.mjs';
import { manifestKey } from '../src/verify.mjs';

const b64 = obj => Buffer.from(JSON.stringify(obj)).toString('base64url');
const euro = cents => cents / 100;

function routeOf(method, pathname) {
    for (const [key, ep] of Object.entries(ENDPOINTS)) {
        if (ep.method !== method) continue;
        const pattern = new RegExp(`^${ep.path.replace(/\{(\w+)\}/g, '(?<$1>\\d+)')}$`);
        const m = pathname.match(pattern);
        if (m) return { key, params: Object.fromEntries(Object.entries(m.groups ?? {}).map(([k, v]) => [k, Number(v)])) };
    }
    return null;
}

export function createFakeBackend({ baseUrl = 'http://localhost:9090' } = {}) {
    let nextId = 1000;
    const id = () => nextId++;
    const state = {
        users: [], sessions: new Map(), groups: [], history: [], categories: [], carts: [], lists: [],
        requests: [], expiredTokens: new Set(), tamper: {}, intercept: null
    };

    function issue(session) {
        session.token = `${b64({ alg: 'HS256' })}.${b64({ sub: session.userId, sid: String(session.id), deviceId: session.deviceId, n: id() })}.sig`;
        session.refreshToken = `rt-${id()}`;
        return session;
    }

    const json = (status, body) => new Response(body === undefined ? null : JSON.stringify(body),
        { status, headers: { 'Content-Type': 'application/json' } });
    const error = (status, code) => json(status, { code, message: code });

    function authenticated(headers) {
        const auth = headers.authorization ?? '';
        const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
        const session = [...state.sessions.values()].find(s => s.token === token);
        if (!session || session.revoked || state.expiredTokens.has(token) || headers.deviceid !== session.deviceId) return null;
        return state.users.find(u => u.id === session.userId);
    }

    const isMember = (user, groupId) => state.groups.some(g => g.id === groupId && g.memberIds.has(user.id));

    function spendings(groupId) {
        const carts = state.carts.filter(c => c.groupId === groupId);
        const memberships = state.history.filter(h => h.groupId === groupId);
        const userIds = [...new Set(memberships.map(h => h.userId))];
        const participants = carts.map(c => memberships
            .filter(h => h.start <= c.date && (h.end === null || c.date <= h.end)).map(h => h.userId));
        const denominator = commonDenominator(participants.map(p => p.length));
        const rows = userIds.map(userId => {
            let numerator = 0n;
            let sum = 0;
            carts.forEach((c, i) => {
                if (c.userId === userId) { sum += c.amountCents; numerator += BigInt(c.amountCents) * denominator; }
                if (participants[i].includes(userId)) numerator -= BigInt(c.amountCents) * (denominator / BigInt(participants[i].length));
            });
            return { userId, sum, numerator };
        });
        const diffs = roundBalances(rows, denominator);
        const total = carts.reduce((s, c) => s + c.amountCents, 0);
        return {
            year: 0, groupId,
            spendingsTotalYear: {
                sumTotalYear: euro(total),
                spendingsTotalUser: rows.map(r => ({
                    userId: r.userId, userName: state.users.find(u => u.id === r.userId).name, sum: euro(r.sum),
                    diff: euro(diffs.get(r.userId) + (state.tamper.diff?.[r.userId] ?? 0))
                }))
            },
            spendingsPerMonth: [], spendingsPerYear: [], availableYears: []
        };
    }

    function statistics(groupId, period, year) {
        const carts = state.carts.filter(c => c.groupId === groupId && (period === 'ALL' || Number(c.date.slice(0, 4)) === year));
        const total = carts.reduce((s, c) => s + c.amountCents, 0);
        let timeline;
        if (period === 'YEAR') {
            timeline = Array.from({ length: 12 }, (_, i) => ({
                year, month: i + 1, week: null, from: null, to: null,
                amount: euro(carts.filter(c => Number(c.date.slice(5, 7)) === i + 1).reduce((s, c) => s + c.amountCents, 0))
            }));
        } else {
            const years = [...new Set(carts.map(c => Number(c.date.slice(0, 4))))];
            timeline = years.map(y => ({ year: y, month: null, week: null, from: null, to: null,
                amount: euro(carts.filter(c => c.date.startsWith(`${y}-`)).reduce((s, c) => s + c.amountCents, 0)) }));
        }
        const byCat = new Map();
        for (const c of carts) {
            const cat = state.categories.find(x => x.id === c.categoryId);
            byCat.set(cat.name, { name: cat.name, amount: (byCat.get(cat.name)?.amount ?? 0) + c.amountCents, settlement: cat.settlement });
        }
        return {
            groupId, currencyCode: 'EUR', period, year: period === 'ALL' ? null : year, totalSpent: euro(total),
            groupView: {
                cartCount: carts.length, averagePerCart: 0, memberCount: 0, timeline,
                categories: [...byCat.values()].map(c => ({ ...c, amount: euro(c.amount) }))
            }
        };
    }

    const cartDto = c => ({
        id: c.id, title: c.title, description: '', amount: euro(c.amountCents), datePurchased: c.date, groupId: c.groupId,
        userDto: { id: c.userId, userName: state.users.find(u => u.id === c.userId).name },
        categoryDto: { id: c.categoryId, name: state.categories.find(x => x.id === c.categoryId)?.name, groupId: c.groupId, settlement: false },
        deleted: false, recurrenceType: c.recurrenceType, hasActiveTemplate: c.hasActiveTemplate,
        nextExecutionDate: c.nextExecutionDate ?? null, templateUpdateSelected: false, templateId: c.templateId ?? null,
        hasTemplateChanged: false, settlementId: null
    });

    function handle(method, url, headers, body) {
        const route = routeOf(method, url.pathname);
        if (!route) return error(404, 'NOT_FOUND');
        const { key, params } = route;
        if (key === 'authenticate') {
            const user = state.users.find(u => u.email === body.email && u.password === body.password);
            if (!user || !body.deviceId) return new Response(null, { status: 403 });
            const session = issue({ id: id(), userId: user.id, deviceId: body.deviceId, revoked: false });
            state.sessions.set(session.id, session);
            return json(200, { id: user.id, name: user.name, email: user.email, token: session.token, refreshToken: session.refreshToken });
        }
        if (key === 'refresh') {
            const session = [...state.sessions.values()].find(s => s.refreshToken === body.refreshToken && !s.revoked);
            if (!session || session.deviceId !== body.deviceId) return error(401, 'REFRESH_TOKEN_INVALID');
            issue(session);
            return json(200, { token: session.token, refreshToken: session.refreshToken });
        }
        if (key === 'logout') {
            const session = [...state.sessions.values()].find(s => s.refreshToken === body?.refreshToken);
            if (session) session.revoked = true;
            return new Response(null, { status: 200 });
        }
        const user = authenticated(headers);
        if (!user) return error(401, 'UNAUTHENTICATED');
        const groupId = params.groupId ?? Number(url.searchParams.get('groupId'));
        if (groupId && !isMember(user, groupId)) return error(403, 'NOT_OWNER_OR_MEMBER');
        switch (key) {
            case 'sidenav':
                return json(200, state.groups.filter(g => g.memberIds.has(user.id)).map(g => ({
                    id: g.id, name: g.name, dateCreated: g.dateCreated, currencyCode: g.currencyCode, startDate: g.startDate,
                    userDto: { id: g.ownerId, userName: state.users.find(u => u.id === g.ownerId).name }
                })));
            case 'members': {
                const g = state.groups.find(x => x.id === groupId);
                return json(200, {
                    id: g.id, name: g.name, ownerId: g.ownerId, ownerName: '',
                    members: [...g.memberIds].map(m => ({ id: m, userName: state.users.find(u => u.id === m).name }))
                });
            }
            case 'history':
                return json(200, state.history.filter(h => h.groupId === groupId && h.userId === user.id).map(h => ({
                    startDate: `${h.start}T00:00:00.000+00:00`, endDate: h.end ? `${h.end}T00:00:00.000+00:00` : null,
                    groupId, userId: h.userId, userName: user.name
                })));
            case 'categories':
                return json(200, state.categories.filter(c => c.groupId === groupId));
            case 'carts':
                return json(200, state.carts.filter(c => c.groupId === groupId).map(cartDto));
            case 'shoppingLists':
                return json(200, state.lists.filter(l => l.groupId === groupId).map(l => ({
                    id: l.id, name: l.name, listOrderRevision: 0, itemOrderRevision: 0,
                    shoppingItems: l.items.map(i => ({ id: i.id, name: i.name, completed: i.completed }))
                })));
            case 'spendings':
                return json(200, spendings(groupId));
            case 'statistics':
                return json(200, statistics(groupId, url.searchParams.get('period'), Number(url.searchParams.get('year'))));
            default:
                return error(501, 'NOT_IMPLEMENTED_IN_FAKE');
        }
    }

    async function fakeFetch(input, init = {}) {
        const url = new URL(input);
        const headers = Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
        const body = init.body ? JSON.parse(init.body) : undefined;
        state.requests.push({ method: init.method ?? 'GET', path: url.pathname, url: url.href, headers, body, redirect: init.redirect });
        if (!url.href.startsWith(`${baseUrl}/`)) throw new Error(`Fake: Request an fremde Adresse ${url.origin}`);
        const intercepted = state.intercept?.({ method: init.method, path: url.pathname });
        if (intercepted) return intercepted;
        return handle(init.method ?? 'GET', url, headers, body);
    }

    return {
        fetch: fakeFetch,
        state,
        addUser({ key, name, email = `${key}@example.test`, password = `pw-${key}`, userId = id() }) {
            const user = { id: userId, key, name, email, password };
            state.users.push(user);
            return user;
        },
        user: key => state.users.find(u => u.key === key),
        /** Alle bisher ausgegebenen Access Tokens gelten als abgelaufen. */
        expireAccessTokens() { for (const s of state.sessions.values()) state.expiredTokens.add(s.token); },
        nextId: id
    };
}

/** Standardnutzer Ben/Anna/Clara; ids erlaubt eine andere Id-Reihenfolge. */
export function addDemoUsers(fake, ids = {}) {
    for (const [key, name] of [['ben', 'Ben'], ['anna', 'Anna'], ['clara', 'Clara']]) {
        fake.addUser({ key, name, ...(ids[key] ? { userId: ids[key] } : {}) });
    }
}

export const demoCredentials = fake => Object.fromEntries(['ben', 'anna', 'clara'].map(k => {
    const u = fake.user(k);
    return [k, { email: u.email, password: u.password }];
}));

/**
 * Legt den vollständigen Demo-Stand im Fake an und trägt die Ids ins Manifest ein (wie apply es in Phase 3/4 tut).
 * Ben besitzt zusätzlich eine private Gruppe außerhalb des Manifests.
 */
export function seedDemoState(fake, manifest, { dataset, i18n, lang, createdOn = '2026-12-10' }) {
    const uid = key => fake.user(key).id;
    manifest.state.users = Object.fromEntries(['ben', 'anna', 'clara'].map(k => [k, uid(k)]));
    const priv = { id: fake.nextId(), name: 'Privat', currencyCode: 'EUR', startDate: '2026-01-01',
        dateCreated: '2026-01-01T10:00:00.000+00:00', ownerId: uid('ben'), memberIds: new Set([uid('ben')]) };
    fake.state.groups.push(priv);
    fake.state.history.push({ groupId: priv.id, userId: uid('ben'), start: '2026-01-01', end: null });
    for (const group of dataset.groups) {
        const people = [group.owner, ...group.members];
        const g = {
            id: fake.nextId(), name: text(i18n, lang, textKey.group(group)), currencyCode: group.currency,
            startDate: group.startDate, dateCreated: `${createdOn}T09:00:00.000+00:00`, ownerId: uid(group.owner),
            memberIds: new Set(people.map(uid))
        };
        fake.state.groups.push(g);
        manifest.state.objects[manifestKey.group(group)] = { id: g.id };
        for (const p of people) fake.state.history.push({ groupId: g.id, userId: uid(p), start: group.startDate, end: null });
        const catIds = {};
        for (const c of group.categories) {
            const cat = { id: fake.nextId(), name: text(i18n, lang, textKey.category(c)), groupId: g.id, settlement: c.key === 'settlement' };
            fake.state.categories.push(cat);
            catIds[c.key] = cat.id;
            manifest.state.objects[manifestKey.category(group, c)] = { id: cat.id };
        }
        for (const c of group.carts) {
            const cart = {
                id: fake.nextId(), groupId: g.id, userId: uid(c.payer), title: text(i18n, lang, textKey.cart(c)),
                amountCents: c.amountCents, date: c.date, categoryId: catIds[c.category], recurrenceType: c.recurrence,
                hasActiveTemplate: c.recurrence !== 'NONE', templateId: null, nextExecutionDate: null
            };
            if (c.recurrence !== 'NONE') {
                cart.templateId = fake.nextId();
                cart.nextExecutionDate = '2027-01-05';
                manifest.state.objects[manifestKey.template(c)] = { id: cart.templateId, inactive: [] };
            }
            fake.state.carts.push(cart);
            manifest.state.objects[manifestKey.cart(c)] = { id: cart.id, createdOn };
        }
        for (const l of group.shoppingLists) {
            const list = { id: fake.nextId(), groupId: g.id, name: text(i18n, lang, textKey.list(l)), items: [] };
            manifest.state.objects[manifestKey.list(group, l)] = { id: list.id };
            for (const i of l.items) {
                const item = { id: fake.nextId(), name: text(i18n, lang, textKey.item(i)), completed: i.completed };
                list.items.push(item);
                manifest.state.objects[manifestKey.item(group, l, i)] = { id: item.id };
            }
            fake.state.lists.push(list);
        }
    }
    return { privateGroupId: priv.id };
}
