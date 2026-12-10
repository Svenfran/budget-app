// Kategorien je Demo-Gruppe (DIV-147, Plan 3.2/3.6): Standardkategorien des Backends zuordnen und auf die kanonischen
// Texte umbenennen, ungenutzte Standardkategorien löschen (nur in eigenen Gruppen), fehlende Kategorien anlegen.

import { LANGUAGES, text, allTexts, textKey } from '../dataset.mjs';
import { manifestKey } from '../verify.mjs';
import { ReconcileError } from './writer.mjs';

export const deleteKey = (group, defaultKey) => `catdel.${group.key}.${defaultKey}`;

const defaultNames = (dataset, defaultKey) => LANGUAGES.map(l => dataset.defaultCategories[defaultKey][l]);

/** Standardkategorie in der Liste finden: Settlement über das Kennzeichen, die übrigen über ihre Backend-Texte. */
function findDefault(dataset, categories, defaultKey, ownedIds) {
    const names = new Set(defaultNames(dataset, defaultKey));
    return categories.filter(c => !ownedIds.has(c.id)
        && (defaultKey === 'settlement' ? c.settlement : !c.settlement && names.has(c.name)));
}

export async function reconcileCategories(ctx, groups) {
    for (const group of ctx.dataset.groups) {
        const { id: groupId } = groups[group.key];
        if (groupId === null) {
            await planForNewGroup(ctx, group);
            continue;
        }
        await reconcileGroupCategories(ctx, group, groupId);
    }
}

async function planForNewGroup({ writer, i18n, lang }, group) {
    for (const d of group.deleteDefaults) {
        await writer.run({ key: deleteKey(group, d), op: 'delete', describe: `Gruppe ${group.key}: Standardkategorie ${d} löschen (nach Anlage)` }, null);
    }
    for (const c of group.categories) {
        const name = text(i18n, lang, textKey.category(c));
        await writer.run({
            key: manifestKey.category(group, c), op: 'create',
            describe: c.fromDefault
                ? `Gruppe ${group.key}: Standardkategorie ${c.fromDefault} → ${c.key} "${name}" (nach Anlage)`
                : `Gruppe ${group.key}: Kategorie ${c.key} "${name}" anlegen (nach Anlage)`
        }, null);
    }
}

async function reconcileGroupCategories(ctx, group, groupId) {
    const { clients, manifest, writer, dataset, i18n, lang } = ctx;
    const ben = clients.ben;
    const where = `Gruppe ${group.key}`;
    let categories = await ben.call('categories', { params: { groupId } });
    // Id je Kategorie-Schlüssel: aus dem Manifest bzw. (im Dry-run) aus der geplanten Übernahme
    const ids = Object.fromEntries(group.categories.map(c => [c.key, manifest.objectId(manifestKey.category(group, c))]));
    const ownedIds = () => new Set(Object.values(ids).filter(id => id !== null));

    // 1. Standardkategorien zuordnen (die Gruppe stammt aus dem Journal, ihre Standardkategorien damit auch)
    for (const c of group.categories.filter(x => x.fromDefault && ids[x.key] === null)) {
        const candidates = findDefault(dataset, categories, c.fromDefault, ownedIds());
        if (candidates.length !== 1) {
            throw new ReconcileError(`${where}: Standardkategorie ${c.fromDefault} nicht eindeutig gefunden (${candidates.length} Kandidaten)`);
        }
        writer.settle({
            key: manifestKey.category(group, c), op: 'adopt-default', group: group.key, target: { defaultKey: c.fromDefault },
            describe: `${where}: Standardkategorie ${c.fromDefault} "${candidates[0].name}" als ${c.key} übernommen`
        }, { id: candidates[0].id });
        ids[c.key] = candidates[0].id;
    }

    // 2. Ungenutzte Standardkategorien löschen
    for (const d of group.deleteDefaults) {
        const key = deleteKey(group, d);
        if (manifest.hasObject(key)) continue;
        const pending = writer.pendingFor(key);
        let target;
        if (pending) {
            const still = categories.find(c => c.id === pending.target.id);
            if (!still) {
                writer.settle({ key, op: 'delete', describe: `${where}: Standardkategorie ${d} ist bereits gelöscht` }, { deleted: true, id: pending.target.id });
                continue;
            }
            if (still.name !== pending.target.name) {
                throw new ReconcileError(`${where}: zu löschende Standardkategorie ${d} wurde inzwischen umbenannt ("${still.name}")`);
            }
            target = still;
        } else {
            const candidates = findDefault(dataset, categories, d, ownedIds());
            if (candidates.length !== 1) {
                throw new ReconcileError(`${where}: zu löschende Standardkategorie ${d} nicht eindeutig gefunden (${candidates.length} Kandidaten)`);
            }
            target = candidates[0];
        }
        const carts = await ben.call('carts', { params: { groupId } });
        if (carts.some(cart => cart.categoryDto.id === target.id)) {
            throw new ReconcileError(`${where}: Standardkategorie ${d} wird inzwischen von Ausgaben genutzt und wird nicht gelöscht`);
        }
        await writer.run({
            key, op: 'delete', group: group.key, target: { id: target.id, name: target.name },
            describe: `${where}: ungenutzte Standardkategorie ${d} "${target.name}" löschen`
        }, () => ben.call('categoryDelete', { body: { id: target.id, name: target.name, groupId } }), () => ({ deleted: true, id: target.id }));
    }

    // 3. Vorhandene Kategorien auf den Zieltext umbenennen
    categories = writer.dryRun ? categories : await ben.call('categories', { params: { groupId } });
    for (const c of group.categories) {
        const key = manifestKey.category(group, c);
        const id = ids[c.key];
        if (id === null) continue;
        const actual = categories.find(x => x.id === id);
        if (!actual) throw new ReconcileError(`${where}: Kategorie ${c.key} (Id ${id}) fehlt`);
        const name = text(i18n, lang, textKey.category(c));
        if (actual.name === name) {
            if (writer.pendingFor(key)) writer.settle({ key, op: 'rename', describe: `${where}: Kategorie ${c.key} heißt bereits "${name}"` }, { id });
            continue;
        }
        const known = new Set([...allTexts(i18n, textKey.category(c)), ...(c.fromDefault ? defaultNames(dataset, c.fromDefault) : [])]);
        if (!known.has(actual.name)) {
            throw new ReconcileError(`${where}: Kategorie ${c.key} heißt "${actual.name}" – außerhalb des Werkzeugs geändert`);
        }
        await writer.run({
            key, op: 'rename', group: group.key, target: { name },
            describe: `${where}: Kategorie ${c.key} "${actual.name}" → "${name}"`
        }, async () => {
            const res = await ben.call('categoryUpdate', { body: { id, name, groupId } });
            if (res.id !== id || res.name !== name || res.settlement !== (c.key === 'settlement')) {
                throw new ReconcileError(`${where}: Antwort der Umbenennung von ${c.key} weicht ab`);
            }
            return res;
        }, () => ({ id }));
    }

    // 4. Fehlende Kategorien anlegen
    for (const c of group.categories.filter(x => !x.fromDefault)) {
        const key = manifestKey.category(group, c);
        if (ids[c.key] !== null) continue;
        const name = text(i18n, lang, textKey.category(c));
        const names = new Set(allTexts(i18n, textKey.category(c)));
        const candidates = categories.filter(x => !ownedIds().has(x.id) && names.has(x.name));
        if (writer.pendingFor(key)) {
            if (candidates.length > 1) throw new ReconcileError(`${where}: unklare Zuordnung für Kategorie ${c.key} (${candidates.length} Kandidaten)`);
            if (candidates.length === 1) {
                writer.settle({ key, op: 'create', describe: `${where}: Kategorie ${c.key} wurde bereits angelegt, übernommen` }, { id: candidates[0].id });
                continue;
            }
        } else if (candidates.length > 0) {
            throw new ReconcileError(`${where}: Kategorie "${candidates[0].name}" existiert ohne Journal-Eintrag – unklare Zuordnung`);
        }
        await writer.run({
            key, op: 'create', group: group.key, target: { name },
            describe: `${where}: Kategorie ${c.key} "${name}" anlegen`
        }, async () => {
            const res = await ben.call('categoryAdd', { body: { name, groupId } });
            if (res.name !== name || res.settlement) throw new ReconcileError(`${where}: Antwort der Anlage von ${c.key} weicht ab`);
            return res;
        }, res => ({ id: res.id }));
    }
}
