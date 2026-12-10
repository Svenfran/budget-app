// Einkaufslisten (DIV-147, Plan 3.5/3.6): Listen in Datensatz-Reihenfolge anlegen, Artikel per add-items, erledigte
// Artikel per update-item mit completed = true. Alles als Ben.

import { text, allTexts, textKey } from '../dataset.mjs';
import { manifestKey } from '../verify.mjs';
import { ReconcileError } from './writer.mjs';

export const itemsKey = (group, list) => `items.${group.key}.${list.key}`;
export const statusKey = (group, list, item) => `status.${group.key}.${list.key}.${item.key}`;

export async function reconcileShopping(ctx, groups) {
    const { clients, manifest, writer, dataset, i18n, lang } = ctx;
    const ben = clients.ben;
    for (const group of dataset.groups.filter(g => g.shoppingLists.length > 0)) {
        const { id: groupId } = groups[group.key];
        const where = `Gruppe ${group.key}`;
        if (groupId === null) {
            await writer.run({ key: `lists.${group.key}`, op: 'create', describe: `${where}: ${group.shoppingLists.length} Einkaufslisten mit Artikeln anlegen (nach Anlage)` }, null);
            continue;
        }
        let lists = await ben.call('shoppingLists', { params: { groupId } });
        const ownedListIds = new Set(group.shoppingLists.map(l => manifest.objectId(manifestKey.list(group, l))).filter(id => id !== null));

        // 1. Listen
        for (const l of group.shoppingLists) {
            const key = manifestKey.list(group, l);
            const knownId = manifest.objectId(key);
            if (knownId !== null) {
                if (!lists.some(x => x.id === knownId)) throw new ReconcileError(`${where}: Liste ${l.key} (Id ${knownId}) fehlt`);
                continue;
            }
            const name = text(i18n, lang, textKey.list(l));
            const names = new Set(allTexts(i18n, textKey.list(l)));
            const candidates = lists.filter(x => !ownedListIds.has(x.id) && names.has(x.name));
            if (writer.pendingFor(key)) {
                if (candidates.length > 1) throw new ReconcileError(`${where}: unklare Zuordnung für Liste ${l.key}`);
                if (candidates.length === 1) {
                    writer.settle({ key, op: 'create', describe: `${where}: Liste ${l.key} wurde bereits angelegt, übernommen` }, { id: candidates[0].id });
                    ownedListIds.add(candidates[0].id);
                    continue;
                }
            } else if (candidates.length > 0) {
                throw new ReconcileError(`${where}: Liste "${candidates[0].name}" existiert ohne Journal-Eintrag – unklare Zuordnung`);
            }
            const res = await writer.run({ key, op: 'create', group: group.key, target: { name }, describe: `${where}: Liste ${l.key} "${name}" anlegen` },
                async () => {
                    const r = await ben.call('shoppingListAdd', { body: { name, groupId } });
                    if (r.name !== name) throw new ReconcileError(`${where}: Antwort der Listenanlage ${l.key} weicht ab`);
                    return r;
                }, r => ({ id: r.id }));
            if (res) ownedListIds.add(res.id);
        }
        if (!writer.dryRun) lists = await ben.call('shoppingLists', { params: { groupId } });

        // 2. Artikel je Liste (ein add-items je Liste) und 3. Status
        for (const l of group.shoppingLists) {
            const listId = manifest.objectId(manifestKey.list(group, l));
            if (listId === null) {
                await writer.run({ key: itemsKey(group, l), op: 'add-items', describe: `${where}, Liste ${l.key}: ${l.items.length} Artikel anlegen (nach Anlage)` }, null);
                continue;
            }
            const list = lists.find(x => x.id === listId);
            await reconcileItems(ctx, group, l, groupId, list);
        }
    }
}

async function reconcileItems(ctx, group, l, groupId, list) {
    const { clients, manifest, writer, i18n, lang } = ctx;
    const ben = clients.ben;
    const where = `Gruppe ${group.key}, Liste ${l.key}`;
    const ownedItemIds = new Set(l.items.map(i => manifest.objectId(manifestKey.item(group, l, i))).filter(id => id !== null));
    for (const i of l.items) {
        const id = manifest.objectId(manifestKey.item(group, l, i));
        if (id !== null && !list.shoppingItems.some(x => x.id === id)) throw new ReconcileError(`${where}: Artikel ${i.key} (Id ${id}) fehlt`);
    }
    const missing = l.items.filter(i => manifest.objectId(manifestKey.item(group, l, i)) === null);
    let items = list.shoppingItems;
    if (missing.length > 0) {
        const key = itemsKey(group, l);
        const names = missing.map(i => text(i18n, lang, textKey.item(i)));
        const matchesOf = i => {
            const texts = new Set(allTexts(i18n, textKey.item(i)));
            return items.filter(x => !ownedItemIds.has(x.id) && texts.has(x.name));
        };
        const counts = missing.map(i => matchesOf(i).length);
        const objectsFrom = found => Object.fromEntries(missing.map((i, n) => [manifestKey.item(group, l, i), { id: found[n].id }]));
        if (writer.pendingFor(key)) {
            if (counts.every(n => n === 1)) {
                writer.settle({ key, op: 'add-items', describe: `${where}: Artikel wurden bereits angelegt, übernommen` },
                    { done: true }, objectsFrom(missing.map(i => matchesOf(i)[0])));
                missing.length = 0;
            } else if (!counts.every(n => n === 0)) {
                throw new ReconcileError(`${where}: unklare Zuordnung der Artikel (nur ein Teil vorhanden oder doppelt)`);
            }
        } else if (counts.some(n => n > 0)) {
            throw new ReconcileError(`${where}: Artikel mit Demo-Namen existieren ohne Journal-Eintrag – unklare Zuordnung`);
        }
        if (missing.length > 0) {
            const res = await writer.run({
                key, op: 'add-items', group: group.key, target: { names },
                describe: `${where}: ${names.length} Artikel anlegen (${names.join(', ')})`
            }, async () => {
                const r = await ben.call('shoppingItemsAdd', { body: { groupId, shoppingListId: list.id, names } });
                const found = names.map(name => r.filter(x => x.name === name));
                if (r.length !== names.length || found.some(f => f.length !== 1) || r.some(x => x.completed)) {
                    throw new ReconcileError(`${where}: Antwort von add-items passt nicht zu den gesendeten Namen`);
                }
                return found.map(f => f[0]);
            }, () => ({ done: true }), found => objectsFrom(found));
            if (res) items = [...items, ...res];
        }
    }

    for (const i of l.items) {
        const id = manifest.objectId(manifestKey.item(group, l, i));
        const key = statusKey(group, l, i);
        const current = items.find(x => x.id === id);
        if (!current) {
            // nur im Dry-run: Artikel entsteht erst
            if (i.completed) await writer.run({ key, op: 'status', describe: `${where}: Artikel ${i.key} als erledigt markieren (nach Anlage)` }, null);
            continue;
        }
        if (current.completed === i.completed) {
            if (writer.pendingFor(key)) writer.settle({ key, op: 'status', describe: `${where}: Artikel ${i.key} hat bereits den Status` }, { completed: i.completed });
            continue;
        }
        await writer.run({
            key, op: 'status', group: group.key, target: { completed: i.completed },
            describe: `${where}: Artikel ${i.key} ${i.completed ? 'als erledigt markieren' : 'wieder öffnen'}`
        }, async () => {
            const r = await ben.call('shoppingItemUpdate', {
                body: { id, name: current.name, completed: i.completed, shoppingListId: list.id, groupId }
            });
            if (r.id !== id || r.completed !== i.completed || r.name !== current.name) {
                throw new ReconcileError(`${where}: Antwort der Statusänderung von ${i.key} weicht ab`);
            }
            return r;
        }, () => ({ completed: i.completed }));
    }
}
