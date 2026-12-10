// In-Memory-Fake der genutzten Endpunkte (DIV-147). Login/Refresh/Logout, Lesepfade, ab Phase 3 Gruppenanlage,
// Einladung/Beitritt/Widerruf und Kategorien mit den Fachregeln des Backends (Standardkategorien in Accept-Language,
// Beitritt startet heute, Löschen nur ungenutzt). Routen und Antwortformen kommen aus src/contract.mjs.
// Dazu eine Fake-Datenbank für die psql-Skripte (Zuordnungsprüfung, Mitgliedschaftsbeginn) und gezielte Ausfälle.

import { ENDPOINTS } from '../src/contract.mjs';
import { commonDenominator, roundBalances } from '../src/expected.mjs';
import { text, textKey, loadDataset } from '../src/dataset.mjs';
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

const DEFAULT_ORDER = ['go_out', 'settlement', 'gifts', 'grocery', 'restaurant', 'home', 'misc'];

/** Nächster Monatstermin zum Ankertag strikt nach today (wie RecurrenceCalculator.firstOccurrenceAfter, MONTHLY). */
export function nextMonthly(date, today) {
    const [y, m, d] = date.split('-').map(Number);
    for (let k = 1; ; k++) {
        const month = m - 1 + k;
        const year = y + Math.floor(month / 12);
        const mm = month % 12;
        const last = new Date(Date.UTC(year, mm + 1, 0)).getUTCDate();
        const candidate = `${year}-${String(mm + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
        if (candidate > today) return candidate;
    }
}

export function createFakeBackend({ baseUrl = 'http://localhost:9090', today = '2026-12-10' } = {}) {
    let nextId = 1000;
    const id = () => nextId++;
    const { dataset } = loadDataset();
    const state = {
        users: [], sessions: new Map(), groups: [], history: [], categories: [], carts: [], lists: [], invitations: [],
        // Vorlagen wie CartTemplate: von der Ausgabe und ihren Scheduler-Folgeausgaben gemeinsam genutzt
        templates: new Map(),
        requests: [], expiredTokens: new Set(), tamper: {}, intercept: null, today,
        // fail: { at: n, mode: 'before'|'after' } → n-ter Schreib-Request geht verloren (vor bzw. nach der Verarbeitung)
        fail: null, writeCount: 0, sqlCalls: [], sqlFail: null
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

    // wie Group.members im Backend: memberIds enthält den Owner nicht
    const inGroup = (g, userId) => g.ownerId === userId || g.memberIds.has(userId);
    const isMember = (user, groupId) => state.groups.some(g => g.id === groupId && inGroup(g, user.id));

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

    const templateOf = c => state.templates.get(c.templateId);
    const cartDto = c => ({
        id: c.id, title: c.title, description: '', amount: euro(c.amountCents), datePurchased: c.date, groupId: c.groupId,
        userDto: { id: c.userId, userName: state.users.find(u => u.id === c.userId).name },
        categoryDto: { id: c.categoryId, name: state.categories.find(x => x.id === c.categoryId)?.name, groupId: c.groupId, settlement: false },
        deleted: false, recurrenceType: c.recurrenceType, hasActiveTemplate: templateOf(c)?.active ?? c.hasActiveTemplate,
        nextExecutionDate: templateOf(c)?.next ?? c.nextExecutionDate ?? null, templateUpdateSelected: false,
        templateId: c.templateId ?? null,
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
        if (key === 'invitationAccept') return accept(user, body);
        const groupId = params.groupId ?? (Number(url.searchParams.get('groupId')) || body?.groupId);
        if (groupId && !isMember(user, groupId)) return error(403, 'NOT_GROUP_OWNER_OR_MEMBER');
        const group = state.groups.find(g => g.id === groupId);
        switch (key) {
            case 'groupAdd': {
                if (body.startDate > state.today) return error(400, 'GROUP_START_DATE_IN_FUTURE');
                const lang = headers['accept-language'] ?? 'de';
                const g = {
                    id: id(), name: body.name, currencyCode: body.currencyCode ?? 'EUR', startDate: body.startDate ?? state.today,
                    dateCreated: `${state.today}T12:00:00.000+00:00`, ownerId: user.id, memberIds: new Set()
                };
                state.groups.push(g);
                state.history.push({ groupId: g.id, userId: user.id, type: 'OWNER', start: g.startDate, end: null });
                for (const d of DEFAULT_ORDER) {
                    state.categories.push({ id: id(), name: dataset.defaultCategories[d][lang], groupId: g.id, settlement: d === 'settlement' });
                }
                return json(201, sideNavDto(g));
            }
            case 'invitationCreate': {
                if (group.ownerId !== user.id) return error(403, 'NOT_GROUP_OWNER');
                const active = state.invitations.find(i => i.groupId === groupId && i.active);
                if (active) return json(200, { code: active.code, createdAt: '2026-12-10T12:00:00Z', expiresAt: '2026-12-17T12:00:00Z' });
                const inv = { groupId, code: `C${id()}-X`, active: true, expired: false };
                state.invitations.push(inv);
                return json(201, { code: inv.code, createdAt: '2026-12-10T12:00:00Z', expiresAt: '2026-12-17T12:00:00Z' });
            }
            case 'invitationRevoke':
                if (group.ownerId !== user.id) return error(403, 'NOT_GROUP_OWNER');
                state.invitations.filter(i => i.groupId === groupId).forEach(i => { i.active = false; });
                return new Response(null, { status: 204 });
            case 'cartAdd': {
                // Zahler = angemeldeter Nutzer; Datum innerhalb einer Mitgliedschaft; Kategorie der Gruppe, kein Settlement
                const cat = state.categories.find(c => c.id === body.categoryDto?.id && c.groupId === groupId);
                if (!cat || cat.settlement) return error(400, 'CART_CATEGORY_NOT_FOUND');
                const within = state.history.some(h => h.groupId === groupId && h.userId === user.id
                    && h.start <= body.datePurchased && (h.end === null || body.datePurchased <= h.end));
                if (!within) return error(403, 'DATE_NOT_WITHIN_MEMBERSHIP');
                if (Math.round(body.amount * 100) !== Number((body.amount * 100).toFixed(6))) return error(400, 'AMOUNT_TOO_MANY_DECIMALS');
                const cart = {
                    id: id(), groupId, userId: user.id, title: body.title, amountCents: Math.round(body.amount * 100),
                    date: body.datePurchased, categoryId: cat.id, recurrenceType: body.recurrenceType ?? 'NONE',
                    hasActiveTemplate: false, templateId: null, nextExecutionDate: null
                };
                if (cart.recurrenceType !== 'NONE') {
                    cart.templateId = id();
                    state.templates.set(cart.templateId, { id: cart.templateId, active: true, next: nextMonthly(cart.date, state.today) });
                }
                state.carts.push(cart);
                return json(201, cartDto(cart));
            }
            case 'cartUpdate': {
                // wie CartService.updateCart: nur der Zahler; Datum in der Mitgliedschaft; templateUpdateSelected bei
                // geändertem Titel → alte Vorlage inaktiv, neue mit Termin ab heute
                const cart = state.carts.find(c => c.id === body.id && c.groupId === groupId);
                if (!cart) return error(404, 'CART_NOT_FOUND');
                if (cart.userId !== user.id) return error(403, 'NOT_OWNER_OF_CART');
                const cat = state.categories.find(c => c.id === body.categoryDto?.id && c.groupId === groupId);
                if (!cat || cat.settlement) return error(400, 'CART_CATEGORY_NOT_FOUND');
                const within = state.history.some(h => h.groupId === groupId && h.userId === user.id
                    && h.start <= body.datePurchased && (h.end === null || body.datePurchased <= h.end));
                if (!within) return error(403, 'DATE_NOT_WITHIN_MEMBERSHIP');
                const template = templateOf(cart);
                const titleChanged = body.title !== cart.title;
                Object.assign(cart, { title: body.title, amountCents: Math.round(body.amount * 100), date: body.datePurchased, categoryId: cat.id });
                const type = body.recurrenceType ?? 'NONE';
                if (type !== cart.recurrenceType) {
                    if (template) template.active = false;
                    cart.recurrenceType = type;
                } else if (body.templateUpdateSelected && titleChanged && type !== 'NONE') {
                    if (template) template.active = false;
                    cart.templateId = id();
                    state.templates.set(cart.templateId, { id: cart.templateId, active: true, next: nextMonthly(cart.date, state.today) });
                }
                return json(201, cartDto(cart));
            }
            case 'groupUpdate': {
                // GroupDto trägt die Gruppen-Id als id (nicht groupId)
                const group = state.groups.find(g => g.id === body.id);
                if (!group) return error(404, 'GROUP_NOT_FOUND');
                if (group.ownerId !== user.id) return error(403, 'NOT_GROUP_OWNER');
                if (body.currencyCode !== group.currencyCode) return error(409, 'CURRENCY_CHANGE_CONFIRMATION_REQUIRED');
                group.name = body.name;
                return json(200, { id: group.id, name: group.name, currencyCode: group.currencyCode });
            }
            case 'shoppingListUpdate': {
                const list = state.lists.find(l => l.id === body.id && l.groupId === groupId);
                if (!list) return error(404, 'SHOPPING_LIST_NOT_FOUND');
                list.name = body.name;
                return json(201, { id: list.id, name: list.name, groupId });
            }
            case 'shoppingListAdd': {
                const list = { id: id(), groupId, name: body.name, items: [] };
                state.lists.push(list);
                return json(201, { id: list.id, name: list.name, groupId });
            }
            case 'shoppingItemsAdd': {
                const list = state.lists.find(l => l.id === body.shoppingListId && l.groupId === groupId);
                if (!list) return error(404, 'SHOPPING_LIST_NOT_FOUND');
                // wie ShoppingItemService.addShoppingItems: bereits offene Namen und Duplikate werden übersprungen
                const taken = new Set(list.items.filter(i => !i.completed).map(i => i.name.trim().toLowerCase()));
                const added = [];
                for (const name of body.names ?? []) {
                    const k = name.trim().toLowerCase();
                    if (!k || taken.has(k)) continue;
                    taken.add(k);
                    const item = { id: id(), name: name.trim(), completed: false };
                    list.items.push(item);
                    added.push({ ...item, shoppingListId: list.id, groupId });
                }
                return json(201, added);
            }
            case 'shoppingItemUpdate': {
                const list = state.lists.find(l => l.id === body.shoppingListId && l.groupId === groupId);
                const item = list?.items.find(i => i.id === body.id);
                if (!item) return error(404, 'SHOPPING_ITEM_NOT_FOUND');
                item.name = body.name;
                item.completed = body.completed;
                return json(201, { ...item, shoppingListId: list.id, groupId });
            }
            case 'categoryAdd': {
                const cat = { id: id(), name: body.name, groupId, settlement: false };
                state.categories.push(cat);
                return json(201, cat);
            }
            case 'categoryUpdate': {
                const cat = state.categories.find(c => c.id === body.id);
                if (!cat) return error(404, 'CATEGORY_NOT_FOUND');
                if (cat.groupId !== groupId) return error(403, 'CATEGORY_NOT_IN_GROUP');
                cat.name = body.name;
                return json(200, cat);
            }
            case 'categoryDelete': {
                const cat = state.categories.find(c => c.id === body.id);
                if (!cat) return error(404, 'CATEGORY_NOT_FOUND');
                if (state.carts.some(c => c.categoryId === cat.id)) return error(403, 'CATEGORY_IN_USE');
                state.categories = state.categories.filter(c => c !== cat);
                return new Response(null, { status: 200 });
            }
            case 'sidenav':
                return json(200, state.groups.filter(g => inGroup(g, user.id)).map(sideNavDto));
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

    function sideNavDto(g) {
        return {
            id: g.id, name: g.name, dateCreated: g.dateCreated, currencyCode: g.currencyCode, startDate: g.startDate,
            userDto: { id: g.ownerId, userName: state.users.find(u => u.id === g.ownerId).name }
        };
    }

    function accept(user, body) {
        const inv = state.invitations.find(i => i.code === body?.code && i.active);
        if (!inv) return error(404, 'INVITATION_INVALID');
        if (inv.expired) return error(410, 'INVITATION_EXPIRED');
        const g = state.groups.find(x => x.id === inv.groupId);
        if (inGroup(g, user.id)) return error(403, 'MEMBER_ALREADY_EXISTS');
        g.memberIds.add(user.id);
        state.history.push({ groupId: g.id, userId: user.id, type: 'MEMBER', start: state.today, end: null });
        return json(200, sideNavDto(g));
    }

    async function fakeFetch(input, init = {}) {
        const url = new URL(input);
        const method = init.method ?? 'GET';
        const headers = Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
        const body = init.body ? JSON.parse(init.body) : undefined;
        state.requests.push({ method, path: url.pathname, url: url.href, headers, body, redirect: init.redirect });
        if (!url.href.startsWith(`${baseUrl}/`)) throw new Error(`Fake: Request an fremde Adresse ${url.origin}`);
        const intercepted = state.intercept?.({ method, path: url.pathname, body });
        if (intercepted) return intercepted;
        const isWrite = method !== 'GET' && !url.pathname.startsWith('/api/auth/');
        if (isWrite) state.writeCount++;
        if (isWrite && state.fail?.at === state.writeCount && state.fail.mode === 'before') throw new TypeError('fetch failed (Fake: vor Verarbeitung)');
        const response = handle(method, url, headers, body);
        if (isWrite && state.fail?.at === state.writeCount && state.fail.mode === 'after') throw new TypeError('fetch failed (Fake: Antwort verloren)');
        return response;
    }

    /** Fake-Datenbank für die psql-Skripte der Zuordnungsprüfung und des Mitgliedschaftsbeginns. */
    async function sql(script, vars = {}) {
        if (script.includes('auth_session')) {
            state.sqlCalls.push({ kind: 'link' });
            return state.users.filter(u => script.includes(`SELECT ${u.id} AS user_id`)).map(u => {
                const ok = [...state.sessions.values()].some(s => s.userId === u.id && !s.revoked
                    && script.includes(`s.id = ${s.id} AND s.user_id = ${u.id} AND s.device_id = '${s.deviceId}'`));
                return `${u.id}|${ok ? 1 : 0}|${u.name}`;
            }).join('\n');
        }
        const m = script.match(/FROM group_details WHERE id = (\d+) AND owner_id = (\d+) AND start_date = '([\d-]+)' AND name = :'name' FOR UPDATE/);
        const u = script.match(/WHERE group_id = (\d+) AND user_id = (\d+) AND type = 'MEMBER'/);
        if (!m || !u) throw new Error('Fake-DB: unbekanntes Skript');
        state.sqlCalls.push({ kind: 'backdate', script, vars });
        if (state.sqlFail?.mode === 'before') { state.sqlFail = null; throw new Error('docker: Verbindung verloren (vor Ausführung)'); }
        const [groupId, ownerId, startDate] = [Number(m[1]), Number(m[2]), m[3]];
        const userId = Number(u[2]);
        const g = state.groups.find(x => x.id === groupId);
        let result;
        if (!g || g.ownerId !== ownerId || g.startDate !== startDate || g.name !== vars.name) {
            result = 'RESULT group-mismatch';
        } else {
            const rows = state.history.filter(h => h.groupId === groupId && h.userId === userId);
            const row = rows[0];
            const ok = rows.length === 1 && row.type === 'MEMBER' && row.end === null && row.start > startDate
                && !state.carts.some(c => c.groupId === groupId && c.userId === userId);
            if (ok) row.start = startDate;
            result = ok ? 'RESULT updated' : 'RESULT rowcount';
        }
        if (state.sqlFail?.mode === 'after') { state.sqlFail = null; throw new Error('docker: Verbindung verloren (nach Ausführung)'); }
        return `${result}\n`;
    }

    return {
        fetch: fakeFetch,
        sql,
        state,
        addUser({ key, name, email = `${key}@example.test`, password = `pw-${key}`, userId = id() }) {
            const user = { id: userId, key, name, email, password };
            state.users.push(user);
            return user;
        },
        user: key => state.users.find(u => u.key === key),
        /** Alle bisher ausgegebenen Access Tokens gelten als abgelaufen. */
        expireAccessTokens() { for (const s of state.sessions.values()) state.expiredTokens.add(s.token); },
        /** Scheduler: erzeugt für jedes aktive Template, dessen Termin ≤ until liegt, eine Folge-Ausgabe. */
        runScheduler(until) {
            const generated = [];
            for (const t of state.templates.values()) {
                const origin = state.carts.find(c => c.templateId === t.id);
                while (t.active && t.next <= until) {
                    const copy = { ...origin, id: id(), date: t.next };
                    state.carts.push(copy);
                    generated.push(copy);
                    t.next = nextMonthly(t.next, t.next);
                }
            }
            return generated;
        },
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
        dateCreated: '2026-01-01T10:00:00.000+00:00', ownerId: uid('ben'), memberIds: new Set() };
    fake.state.groups.push(priv);
    fake.state.history.push({ groupId: priv.id, userId: uid('ben'), type: 'OWNER', start: '2026-01-01', end: null });
    for (const group of dataset.groups) {
        const people = [group.owner, ...group.members];
        const g = {
            id: fake.nextId(), name: text(i18n, lang, textKey.group(group)), currencyCode: group.currency,
            startDate: group.startDate, dateCreated: `${createdOn}T09:00:00.000+00:00`, ownerId: uid(group.owner),
            memberIds: new Set(group.members.map(uid))
        };
        fake.state.groups.push(g);
        manifest.state.objects[manifestKey.group(group)] = { id: g.id };
        for (const p of people) {
            fake.state.history.push({ groupId: g.id, userId: uid(p), type: p === group.owner ? 'OWNER' : 'MEMBER', start: group.startDate, end: null });
        }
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
