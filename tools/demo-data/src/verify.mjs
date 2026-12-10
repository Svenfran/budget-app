// Verifikation der Demo-Daten gegen die API (DIV-147, Plan 3.7). Nur lesende Aufrufe.

import { LANGUAGES, text, textKey } from './dataset.mjs';
import { expectedFigures, toCents, formatCents } from './expected.mjs';

// Manifest-Schlüssel der eigenen Objekte (geschrieben von apply in Phase 3/4)
export const manifestKey = {
    group: g => `group.${g.key}`,
    category: (g, c) => `cat.${g.key}.${c.key}`,
    cart: c => `cart.${c.key}`,
    template: c => `template.${c.key}`,
    list: (g, l) => `list.${g.key}.${l.key}`,
    item: (g, l, i) => `item.${g.key}.${l.key}.${i.key}`
};

/** Prüft einen Text gegen die Zielsprache; nennt eine falsche Sprache ausdrücklich. */
export function textProblem(i18n, lang, key, actual) {
    const expected = text(i18n, lang, key);
    if (actual === expected) return null;
    const other = LANGUAGES.find(l => l !== lang && text(i18n, l, key) === actual);
    return other
        ? `"${actual}" ist ${other}, erwartet ${lang} "${expected}"`
        : `"${actual}" statt "${expected}"`;
}

const dayOf = instant => new Date(instant).toISOString().slice(0, 10);

/** Prüfbereiche; apply prüft nach Phase 3 nur Gruppen, Mitgliedschaften und Kategorien. */
export const VERIFY_PARTS = ['groups', 'members', 'categories', 'carts', 'lists', 'figures'];

/**
 * @param {{ clients: Record<string, import('./api-client.mjs').ApiClient>, manifest: import('./manifest.mjs').Manifest,
 *   dataset: object, i18n: object, lang: string, referenceDate: string, log: object, parts?: string[] }} ctx
 * @returns {Promise<{ status: 'ok'|'missing'|'failed', problems: string[], schedulerCarts: object[] }>}
 */
export async function verifyDemo(ctx) {
    const { clients, manifest, dataset, i18n, lang, parts = VERIFY_PARTS } = ctx;
    const problems = [];
    const schedulerCarts = [];
    const ben = clients.ben;
    const userIds = Object.fromEntries(Object.entries(clients).map(([k, c]) => [k, c.userId]));

    for (const [key, id] of Object.entries(manifest.state.users ?? {})) {
        if (userIds[key] !== undefined && userIds[key] !== id) {
            problems.push(`Manifest: User-Id von ${key} ist ${id}, angemeldet ist ${userIds[key]} (anderes Backend?)`);
        }
    }
    for (const entry of manifest.pending()) {
        problems.push(`Journal: offener Eintrag ${entry.key} (${entry.op}) – apply klärt ihn bzw. --discard-pending`);
    }

    const sidenav = await ben.call('sidenav');
    const knownGroups = dataset.groups.filter(g => manifest.objectId(manifestKey.group(g)) !== null);
    if (knownGroups.length === 0) {
        const demoNames = new Set(dataset.groups.flatMap(g => LANGUAGES.map(l => text(i18n, l, textKey.group(g)))));
        const lookalikes = sidenav.filter(g => demoNames.has(g.name));
        if (lookalikes.length > 0) {
            problems.push(`Kein Manifest, aber ${lookalikes.length} Gruppe(n) mit Demo-Namen bei Ben – sie werden nicht `
                + 'übernommen; ggf. in der App löschen (siehe README)');
            return { status: 'failed', problems, schedulerCarts };
        }
        problems.unshift('Demo-Daten fehlen (keine Demo-Gruppe im Manifest)');
        return { status: problems.length > 1 ? 'failed' : 'missing', problems, schedulerCarts };
    }

    for (const group of dataset.groups) {
        const groupId = manifest.objectId(manifestKey.group(group));
        const where = `Gruppe ${group.key}`;
        if (groupId === null) {
            problems.push(`${where}: fehlt im Manifest`);
            continue;
        }
        const g = sidenav.find(x => x.id === groupId);
        if (!g) {
            problems.push(`${where}: Id ${groupId} ist bei Ben nicht sichtbar`);
            continue;
        }
        const nameProblem = textProblem(i18n, lang, textKey.group(group), g.name);
        if (nameProblem) problems.push(`${where}: Name ${nameProblem}`);
        if (g.currencyCode !== group.currency) problems.push(`${where}: Währung ${g.currencyCode} statt ${group.currency}`);
        if (g.startDate !== group.startDate) problems.push(`${where}: Gruppenbeginn ${g.startDate} statt ${group.startDate}`);
        if (g.userDto.id !== ben.userId) problems.push(`${where}: Owner ist nicht Ben`);

        if (parts.includes('members')) await verifyMembers(ctx, group, groupId, userIds, problems);
        const catIds = parts.includes('categories') || parts.includes('carts')
            ? await verifyCategories(ctx, group, groupId, problems) : {};
        if (parts.includes('carts')) await verifyCarts(ctx, group, groupId, userIds, catIds, problems, schedulerCarts);
        if (parts.includes('lists')) await verifyShoppingLists(ctx, group, groupId, problems);
        if (parts.includes('figures')) await verifyFigures(ctx, group, groupId, userIds, problems);
    }
    if (schedulerCarts.length > 0) {
        problems.push(`${schedulerCarts.length} vom Scheduler erzeugte Ausgabe(n) – vor den Screenshots in der App als Ben `
            + 'löschen (siehe README)');
    }
    return { status: problems.length === 0 ? 'ok' : 'failed', problems, schedulerCarts };
}

async function verifyMembers({ clients }, group, groupId, userIds, problems) {
    const where = `Gruppe ${group.key}`;
    const members = await clients.ben.call('members', { params: { groupId } });
    // GroupMembersDto.members enthält den Owner nicht (Group.members); der Owner steht in ownerId
    const expected = group.members.map(k => userIds[k]).sort((a, b) => a - b);
    const actual = members.members.map(m => m.id).sort((a, b) => a - b);
    if (members.ownerId !== userIds[group.owner]) problems.push(`${where}: Owner-Id ${members.ownerId} ist nicht Ben`);
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        problems.push(`${where}: Mitglieder ${actual.join(',')} statt ${expected.join(',')}`);
    }
    for (const userKey of [group.owner, ...group.members]) {
        const history = (await clients[userKey].call('history', { params: { groupId } }))
            .filter(h => h.userId === userIds[userKey]);
        if (history.length !== 1) {
            problems.push(`${where}: ${userKey} hat ${history.length} Mitgliedschaftseinträge (erwartet 1)`);
            continue;
        }
        const start = dayOf(history[0].startDate);
        if (start !== group.startDate) problems.push(`${where}: Mitgliedschaft von ${userKey} beginnt ${start} statt ${group.startDate}`);
        if (history[0].endDate !== null) problems.push(`${where}: Mitgliedschaft von ${userKey} ist beendet`);
    }
}

async function verifyCategories({ clients, manifest, i18n, lang }, group, groupId, problems) {
    const where = `Gruppe ${group.key}`;
    const categories = await clients.ben.call('categories', { params: { groupId } });
    const ids = {};
    for (const c of group.categories) {
        const id = manifest.objectId(manifestKey.category(group, c));
        const actual = categories.find(x => x.id === id);
        if (id === null || !actual) {
            problems.push(`${where}: Kategorie ${c.key} fehlt`);
            continue;
        }
        ids[c.key] = id;
        const p = textProblem(i18n, lang, textKey.category(c), actual.name);
        if (p) problems.push(`${where}: Kategorie ${c.key} ${p}`);
        if (actual.settlement !== (c.key === 'settlement')) problems.push(`${where}: Kategorie ${c.key} Settlement-Kennzeichen falsch`);
    }
    const known = new Set(Object.values(ids));
    for (const extra of categories.filter(x => !known.has(x.id))) {
        problems.push(`${where}: unerwartete Kategorie "${extra.name}" (Id ${extra.id})`);
    }
    return ids;
}

async function verifyCarts({ clients, manifest, i18n, lang, referenceDate }, group, groupId, userIds, catIds, problems, schedulerCarts) {
    const where = `Gruppe ${group.key}`;
    const carts = await clients.ben.call('carts', { params: { groupId } });
    const byId = new Map(carts.map(c => [c.id, c]));
    const ownIds = new Set();
    const templateIds = new Set();
    for (const c of group.carts) {
        const template = manifest.object(manifestKey.template(c));
        if (template) [template.id, ...(template.inactive ?? [])].forEach(id => templateIds.add(id));
    }
    for (const c of group.carts) {
        const cw = `${where}, Ausgabe ${c.key}`;
        const entry = manifest.object(manifestKey.cart(c));
        const actual = entry ? byId.get(entry.id) : undefined;
        if (!actual) {
            problems.push(`${cw}: fehlt`);
            continue;
        }
        ownIds.add(actual.id);
        if (actual.userDto.id !== userIds[c.payer]) problems.push(`${cw}: Zahler-Id ${actual.userDto.id} statt ${c.payer}`);
        if (actual.datePurchased !== c.date) problems.push(`${cw}: Datum ${actual.datePurchased} statt ${c.date}`);
        if (toCents(actual.amount) !== c.amountCents) {
            problems.push(`${cw}: Betrag ${actual.amount} statt ${formatCents(c.amountCents)}`);
        }
        if (actual.categoryDto.id !== catIds[c.category]) problems.push(`${cw}: falsche Kategorie (Id ${actual.categoryDto.id})`);
        const p = textProblem(i18n, lang, textKey.cart(c), actual.title);
        if (p) problems.push(`${cw}: Titel ${p}`);
        if (actual.recurrenceType !== c.recurrence) problems.push(`${cw}: Wiederholung ${actual.recurrenceType} statt ${c.recurrence}`);
        if (actual.settlementId !== null) problems.push(`${cw}: ist eine Ausgleichszahlung`);
        if (c.recurrence === 'NONE') {
            if (actual.hasActiveTemplate) problems.push(`${cw}: hat unerwartet eine aktive Vorlage`);
        } else {
            const template = manifest.object(manifestKey.template(c));
            if (!actual.hasActiveTemplate) problems.push(`${cw}: Vorlage ist nicht aktiv`);
            if (!template || actual.templateId !== template.id) problems.push(`${cw}: Vorlage ${actual.templateId} nicht im Manifest`);
            const createdOn = entry.createdOn ?? referenceDate;
            if (!actual.nextExecutionDate || actual.nextExecutionDate <= createdOn) {
                problems.push(`${cw}: nächster Termin ${actual.nextExecutionDate} liegt nicht nach dem Anlagetag ${createdOn}`);
            }
        }
    }
    for (const extra of carts.filter(c => !ownIds.has(c.id))) {
        const info = { group: group.key, id: extra.id, title: extra.title, datePurchased: extra.datePurchased, templateId: extra.templateId };
        if (extra.templateId !== null && templateIds.has(extra.templateId)) {
            schedulerCarts.push(info);
        } else {
            problems.push(`${where}: fremde Ausgabe "${extra.title}" vom ${extra.datePurchased} (Id ${extra.id})`);
        }
    }
    const own = carts.length - schedulerCarts.filter(s => s.group === group.key).length;
    if (own !== group.carts.length) problems.push(`${where}: ${own} Ausgaben statt ${group.carts.length}`);
}

async function verifyShoppingLists({ clients, manifest, i18n, lang }, group, groupId, problems) {
    const where = `Gruppe ${group.key}`;
    const lists = await clients.ben.call('shoppingLists', { params: { groupId } });
    const ownListIds = [];
    for (const l of group.shoppingLists) {
        const id = manifest.objectId(manifestKey.list(group, l));
        const actual = lists.find(x => x.id === id);
        if (id === null || !actual) {
            problems.push(`${where}: Liste ${l.key} fehlt`);
            continue;
        }
        ownListIds.push(id);
        const p = textProblem(i18n, lang, textKey.list(l), actual.name);
        if (p) problems.push(`${where}: Liste ${l.key} ${p}`);
        const ownItemIds = new Set();
        for (const i of l.items) {
            const itemId = manifest.objectId(manifestKey.item(group, l, i));
            const item = actual.shoppingItems.find(x => x.id === itemId);
            if (itemId === null || !item) {
                problems.push(`${where}, Liste ${l.key}: Artikel ${i.key} fehlt`);
                continue;
            }
            ownItemIds.add(itemId);
            const ip = textProblem(i18n, lang, textKey.item(i), item.name);
            if (ip) problems.push(`${where}, Liste ${l.key}: Artikel ${i.key} ${ip}`);
            if (item.completed !== i.completed) {
                problems.push(`${where}, Liste ${l.key}: Artikel ${i.key} ist ${item.completed ? '' : 'nicht '}erledigt`);
            }
        }
        for (const extra of actual.shoppingItems.filter(x => !ownItemIds.has(x.id))) {
            problems.push(`${where}, Liste ${l.key}: unerwarteter Artikel "${extra.name}"`);
        }
    }
    const own = new Set(ownListIds);
    for (const extra of lists.filter(x => !own.has(x.id))) problems.push(`${where}: unerwartete Liste "${extra.name}"`);
    const order = lists.map(x => x.id).filter(id => own.has(id));
    if (JSON.stringify(order) !== JSON.stringify(ownListIds)) problems.push(`${where}: Reihenfolge der Listen weicht ab`);
}

async function verifyFigures({ clients, i18n, lang }, group, groupId, userIds, problems) {
    const where = `Gruppe ${group.key}`;
    const exp = expectedFigures(group, userIds);
    const users = [group.owner, ...group.members];

    const spendings = await clients.ben.call('spendings', { params: { groupId } });
    const total = spendings.spendingsTotalYear;
    if (toCents(total.sumTotalYear) !== exp.totalCents) {
        problems.push(`${where}: Gesamtsumme ${total.sumTotalYear} statt ${formatCents(exp.totalCents)}`);
    }
    let diffSum = 0;
    for (const row of total.spendingsTotalUser) diffSum += toCents(row.diff);
    if (diffSum !== 0) problems.push(`${where}: Summe der Salden ist ${formatCents(diffSum)} statt 0`);
    if (group.carts.length > 0) {
        for (const userKey of users) {
            const row = total.spendingsTotalUser.find(r => r.userId === userIds[userKey]);
            if (!row) {
                problems.push(`${where}: Übersicht ohne ${userKey}`);
                continue;
            }
            if (toCents(row.sum) !== exp.paidCents[userKey]) {
                problems.push(`${where}: ${userKey} bezahlt ${row.sum} statt ${formatCents(exp.paidCents[userKey])}`);
            }
            if (toCents(row.diff) !== exp.balanceCents[userKey]) {
                problems.push(`${where}: Saldo ${userKey} ${row.diff} statt ${formatCents(exp.balanceCents[userKey])}`);
            }
        }
    }

    for (const year of exp.years) {
        const stats = await clients.ben.call('statistics', { query: { groupId, period: 'YEAR', year } });
        const months = Object.fromEntries(Object.entries(exp.months).filter(([m]) => m.startsWith(`${year}-`)));
        for (const entry of stats.groupView.timeline) {
            const month = `${entry.year}-${String(entry.month).padStart(2, '0')}`;
            const cents = toCents(entry.amount);
            if (cents !== (months[month] ?? 0)) {
                problems.push(`${where}: Statistik ${month} ${entry.amount} statt ${formatCents(months[month] ?? 0)}`);
            }
            delete months[month];
        }
        for (const [month, cents] of Object.entries(months)) {
            problems.push(`${where}: Statistik ohne Monat ${month} (erwartet ${formatCents(cents)})`);
        }
    }

    const all = await clients.ben.call('statistics', { query: { groupId, period: 'ALL' } });
    if (all.groupView.cartCount !== exp.count) problems.push(`${where}: Statistik zählt ${all.groupView.cartCount} Ausgaben statt ${exp.count}`);
    if (toCents(all.totalSpent) !== exp.totalCents) {
        problems.push(`${where}: Statistik-Summe ${all.totalSpent} statt ${formatCents(exp.totalCents)}`);
    }
    const expectedByName = Object.fromEntries(group.categories
        .filter(c => exp.categories[c.key])
        .map(c => [text(i18n, lang, textKey.category(c)), exp.categories[c.key]]));
    for (const row of all.groupView.categories.filter(r => toCents(r.amount) !== 0)) {
        if (!(row.name in expectedByName)) {
            problems.push(`${where}: Statistik-Kategorie "${row.name}" unerwartet (${row.amount})`);
            continue;
        }
        if (toCents(row.amount) !== expectedByName[row.name]) {
            problems.push(`${where}: Statistik-Kategorie "${row.name}" ${row.amount} statt ${formatCents(expectedByName[row.name])}`);
        }
        delete expectedByName[row.name];
    }
    for (const name of Object.keys(expectedByName)) problems.push(`${where}: Statistik ohne Kategorie "${name}"`);
}
