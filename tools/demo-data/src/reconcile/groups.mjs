// Abgleich der Demo-Gruppen (DIV-147, Plan 3.3/3.6): Anlage als Ben mit Gruppenbeginn und Währung über das Journal,
// Sprachwechsel per Umbenennung.
// Gruppen ohne done-Eintrag werden nie übernommen oder verändert.

import { LANGUAGES, text, allTexts, textKey } from '../dataset.mjs';
import { manifestKey } from '../verify.mjs';
import { ReconcileError } from './writer.mjs';

/** Offene Gruppenanlagen führen immer zum Abbruch (Plan 3.6); die API beweist die Herkunft einer Gruppe nicht. */
export function assertNoPendingGroupCreation(manifest) {
    const pending = manifest.pending().filter(e => e.op === 'create' && e.key.startsWith('group.'));
    if (pending.length === 0) return;
    const lines = pending.map(e => `${e.key} ("${e.target?.name}", Anlage begonnen ${e.createdAt})`);
    throw new ReconcileError(`Offene Gruppenanlage im Journal: ${lines.join('; ')}. Es ist unklar, ob die Gruppe angelegt `
        + 'wurde. Bitte in der App als Ben prüfen, ob die Gruppe existiert, sie ggf. löschen und dann den Eintrag mit '
        + `"apply --discard-pending ${pending[0].key}" verwerfen (sendet keinen Request).`);
}

/**
 * @returns {Promise<Record<string, { id: number|null, name: string|null }>>} Server-Id je Gruppenschlüssel
 *   (null für Gruppen, die im Dry-run erst angelegt würden)
 */
export async function reconcileGroups(ctx) {
    const { clients, manifest, writer, dataset, i18n, lang } = ctx;
    const ben = clients.ben;
    const sidenav = await ben.call('sidenav');
    const ownedIds = new Set(dataset.groups.map(g => manifest.objectId(manifestKey.group(g))).filter(id => id !== null));

    // Gruppen mit Demo-Namen, die nicht aus dem Journal stammen, werden nie übernommen → Abbruch
    for (const group of dataset.groups) {
        const names = new Set(allTexts(i18n, textKey.group(group)));
        const lookalikes = sidenav.filter(g => !ownedIds.has(g.id) && names.has(g.name));
        if (lookalikes.length > 0) {
            throw new ReconcileError(`Bei Ben existiert eine Gruppe "${lookalikes[0].name}" (Id ${lookalikes[0].id}), die nicht `
                + 'aus diesem Werkzeug stammt. Sie wird nicht übernommen. Bitte in der App löschen oder umbenennen (siehe README).');
        }
    }

    const result = {};
    for (const group of dataset.groups) {
        const key = manifestKey.group(group);
        const name = text(i18n, lang, textKey.group(group));
        const id = manifest.objectId(key);
        if (id === null) {
            const created = await writer.run({
                key, op: 'create', group: group.key,
                target: { name, currencyCode: group.currency, startDate: group.startDate, lang },
                describe: `Gruppe anlegen: ${group.key} "${name}" (${group.currency}, Beginn ${group.startDate})`
            }, async () => {
                const res = await ben.call('groupAdd', { body: { name, currencyCode: group.currency, startDate: group.startDate } });
                if (res.name !== name || res.currencyCode !== group.currency || res.startDate !== group.startDate
                    || res.userDto.id !== ben.userId) {
                    throw new ReconcileError(`Gruppe ${group.key}: Antwort weicht vom Gesendeten ab (Id ${res.id})`);
                }
                return res;
            }, res => ({ id: res.id, createdOn: ctx.today }));
            result[group.key] = { id: created?.id ?? null, name };
            continue;
        }
        const actual = sidenav.find(g => g.id === id);
        if (!actual) {
            throw new ReconcileError(`Gruppe ${group.key} (Id ${id}) aus dem Manifest ist bei Ben nicht mehr sichtbar. Wurde `
                + `sie gelöscht? Dann ${manifest.file} entfernen und neu anlegen (siehe README).`);
        }
        if (actual.userDto.id !== ben.userId) throw new ReconcileError(`Gruppe ${group.key}: Owner ist nicht mehr Ben`);
        if (actual.currencyCode !== group.currency || actual.startDate !== group.startDate) {
            throw new ReconcileError(`Gruppe ${group.key}: Währung/Gruppenbeginn ${actual.currencyCode}/${actual.startDate} `
                + `statt ${group.currency}/${group.startDate}`);
        }
        if (actual.name === name) {
            if (writer.pendingFor(key)) writer.settle({ key, op: 'rename', describe: `Gruppe ${group.key} heißt bereits "${name}"` });
            result[group.key] = { id, name };
            continue;
        }
        // Sprachwechsel: nur von einer der drei Übersetzungen aus, Währung unverändert mitsenden
        if (!LANGUAGES.some(l => text(i18n, l, textKey.group(group)) === actual.name)) {
            throw new ReconcileError(`Gruppe ${group.key}: Name "${actual.name}" wurde außerhalb des Werkzeugs geändert`);
        }
        const renamed = await writer.run({
            key, op: 'rename', group: group.key, target: { name, lang },
            describe: `Gruppe ${group.key}: "${actual.name}" → "${name}"`
        }, async () => {
            const res = await ben.call('groupUpdate', { body: { id, name, currencyCode: actual.currencyCode } });
            if (res.id !== id || res.name !== name || res.currencyCode !== group.currency) {
                throw new ReconcileError(`Gruppe ${group.key}: Antwort der Umbenennung weicht ab`);
            }
            return res;
        });
        result[group.key] = { id, name: renamed ? name : actual.name };
    }
    return result;
}
