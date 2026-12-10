// Ausgaben (DIV-147, Plan 3.4/3.6): jede Ausgabe als ihr Zahler anlegen (Zahler = angemeldeter Nutzer); wiederkehrend
// nur die drei Serienenden (MONTHLY, alle Ben), deren Template-Id ins Manifest geht. Kein Nachholen im Backend, daher
// keine Duplikate. Wiederaufnahme nach Plan 3.6 über sprachneutrale Felder plus Text in einer der drei Sprachen.
// Sprachwechsel: Titel per Update als jeweiliger Zahler; bei den Serien mit templateUpdateSelected, damit künftige
// Termine die neue Sprache tragen (neue Vorlage, die alte bleibt als inaktiv im Manifest für verify).

import { text, allTexts, textKey } from '../dataset.mjs';
import { toCents, formatCents } from '../expected.mjs';
import { manifestKey } from '../verify.mjs';
import { ReconcileError } from './writer.mjs';

/** Euro-Betrag aus Cent ohne Binärartefakte (Backend prüft höchstens zwei Nachkommastellen). */
const euro = cents => Number((cents / 100).toFixed(2));

export async function reconcileCarts(ctx, groups) {
    const { clients, manifest, writer, dataset, i18n, lang } = ctx;
    for (const group of dataset.groups.filter(g => g.carts.length > 0)) {
        const { id: groupId } = groups[group.key];
        const where = `Gruppe ${group.key}`;
        const catId = key => manifest.objectId(manifestKey.category(group, group.categories.find(c => c.key === key)));
        if (groupId === null || group.carts.some(c => catId(c.category) === null)) {
            // nur im Dry-run: Gruppe oder Kategorien entstehen erst
            await writer.run({ key: `cart.${group.key}`, op: 'create', describe: `${where}: ${group.carts.length} Ausgaben anlegen (nach Anlage der Gruppe/Kategorien)` }, null);
            continue;
        }
        const carts = await clients.ben.call('carts', { params: { groupId } });
        const ownedIds = new Set(group.carts.map(c => manifest.objectId(manifestKey.cart(c))).filter(id => id !== null));
        let created = 0;
        for (const c of group.carts) {
            const key = manifestKey.cart(c);
            const cw = `${where}, Ausgabe ${c.key}`;
            const knownId = manifest.objectId(key);
            if (knownId !== null) {
                await renameCart(ctx, { group, c, groupId, cw, catId: catId(c.category), actual: carts.find(x => x.id === knownId), knownId });
                continue;
            }
            const payer = clients[c.payer];
            const title = text(i18n, lang, textKey.cart(c));
            const titles = new Set(allTexts(i18n, textKey.cart(c)));
            const matches = x => !ownedIds.has(x.id) && x.datePurchased === c.date && toCents(x.amount) === c.amountCents
                && x.userDto.id === payer.userId && x.categoryDto.id === catId(c.category) && titles.has(x.title)
                && x.recurrenceType === c.recurrence;
            const candidates = carts.filter(matches);
            const objectsFor = x => (c.recurrence === 'NONE' ? {} : { [manifestKey.template(c)]: { id: x.templateId, inactive: [] } });
            if (writer.pendingFor(key)) {
                if (candidates.length > 1) throw new ReconcileError(`${cw}: unklare Zuordnung (${candidates.length} gleiche Ausgaben ohne Journal)`);
                if (candidates.length === 1) {
                    writer.settle({ key, op: 'create', describe: `${cw}: wurde bereits angelegt, übernommen` },
                        { id: candidates[0].id, createdOn: ctx.today }, objectsFor(candidates[0]));
                    ownedIds.add(candidates[0].id);
                    continue;
                }
            } else if (candidates.length > 0) {
                throw new ReconcileError(`${cw}: gleiche Ausgabe "${candidates[0].title}" existiert ohne Journal-Eintrag – unklare Zuordnung`);
            }
            const res = await writer.run({
                key, op: 'create', group: group.key, target: { title, payer: c.payer },
                describe: `${cw}: anlegen als ${c.payer} (${c.date}, ${formatCents(c.amountCents)}${c.recurrence === 'NONE' ? '' : `, ${c.recurrence}`})`
            }, async () => {
                const r = await payer.call('cartAdd', {
                    body: {
                        title, description: '', amount: euro(c.amountCents), datePurchased: c.date, groupId,
                        categoryDto: { id: catId(c.category), groupId }, recurrenceType: c.recurrence
                    }
                });
                const recurringOk = c.recurrence === 'NONE'
                    ? !r.hasActiveTemplate
                    : r.hasActiveTemplate && r.templateId !== null && r.nextExecutionDate !== null && r.nextExecutionDate > ctx.today;
                if (r.title !== title || toCents(r.amount) !== c.amountCents || r.datePurchased !== c.date
                    || r.userDto.id !== payer.userId || r.categoryDto.id !== catId(c.category)
                    || r.recurrenceType !== c.recurrence || !recurringOk) {
                    throw new ReconcileError(`${cw}: Antwort weicht vom Gesendeten ab (Id ${r.id})`);
                }
                return r;
            }, r => ({ id: r.id, createdOn: ctx.today }), objectsFor);
            if (res) ownedIds.add(res.id);
            created++;
        }
        if (created > 0 && writer.dryRun) writer.log.info(`[dry-run] ${where}: ${created} Ausgabe(n) geplant`);
    }
}

async function renameCart(ctx, { group, c, groupId, cw, catId, actual, knownId }) {
    const { clients, manifest, writer, i18n, lang } = ctx;
    if (!actual) throw new ReconcileError(`${cw}: Id ${knownId} aus dem Manifest fehlt in der Gruppe`);
    const payer = clients[c.payer];
    const key = manifestKey.cart(c);
    const recurring = c.recurrence !== 'NONE';
    const tKey = manifestKey.template(c);
    const template = manifest.object(tKey);
    if (actual.userDto.id !== payer.userId || actual.datePurchased !== c.date || toCents(actual.amount) !== c.amountCents
        || actual.categoryDto.id !== catId || actual.recurrenceType !== c.recurrence || actual.settlementId !== null) {
        throw new ReconcileError(`${cw}: Zahler, Datum, Betrag, Kategorie oder Wiederholung wurden außerhalb des Werkzeugs geändert`);
    }
    if (actual.hasActiveTemplate !== recurring) {
        throw new ReconcileError(`${cw}: Vorlage ist ${actual.hasActiveTemplate ? 'unerwartet aktiv' : 'nicht mehr aktiv'} – außerhalb des Werkzeugs geändert`);
    }
    const title = text(i18n, lang, textKey.cart(c));
    const newTemplate = id => ({ [tKey]: { id, inactive: [...(template.inactive ?? []), template.id] } });
    if (actual.title === title) {
        if (recurring && actual.templateId !== template?.id) {
            // Umbenennung mit Vorlagenwechsel ist angekommen, die Antwort aber nicht (Plan 3.6)
            if (!writer.pendingFor(key)) throw new ReconcileError(`${cw}: Vorlage ${actual.templateId} statt ${template?.id} – außerhalb des Werkzeugs geändert`);
            writer.settle({ key, op: 'rename', describe: `${cw}: Umbenennung war angekommen, neue Vorlage ${actual.templateId} übernommen` },
                undefined, newTemplate(actual.templateId));
        } else if (writer.pendingFor(key)) {
            writer.settle({ key, op: 'rename', describe: `${cw}: heißt bereits "${title}"` });
        }
        return;
    }
    if (!allTexts(i18n, textKey.cart(c)).includes(actual.title)) {
        throw new ReconcileError(`${cw}: Titel "${actual.title}" wurde außerhalb des Werkzeugs geändert`);
    }
    if (recurring && actual.templateId !== template?.id) {
        throw new ReconcileError(`${cw}: Vorlage ${actual.templateId} statt ${template?.id} – außerhalb des Werkzeugs geändert`);
    }
    await writer.run({
        key, op: 'rename', group: group.key, target: { title, lang },
        describe: `${cw}: "${actual.title}" → "${title}" als ${c.payer}${recurring ? ' (mit neuer Vorlage)' : ''}`
    }, async () => {
        const r = await payer.call('cartUpdate', {
            body: {
                id: knownId, title, description: '', amount: euro(c.amountCents), datePurchased: c.date, groupId,
                categoryDto: { id: catId, groupId }, recurrenceType: c.recurrence, templateUpdateSelected: recurring
            }
        });
        const templateOk = recurring
            ? r.hasActiveTemplate && r.templateId !== null && r.templateId !== template.id && r.nextExecutionDate > ctx.today
            : !r.hasActiveTemplate;
        if (r.id !== knownId || r.title !== title || toCents(r.amount) !== c.amountCents || r.datePurchased !== c.date
            || r.userDto.id !== payer.userId || r.categoryDto.id !== catId || r.recurrenceType !== c.recurrence || !templateOk) {
            throw new ReconcileError(`${cw}: Antwort der Umbenennung weicht ab`);
        }
        return r;
    }, () => undefined, r => (recurring ? newTemplate(r.templateId) : {}));
}
