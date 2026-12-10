// Kanonischer Demo-Datensatz und Übersetzungen (DIV-147, Plan 3.2): sprachneutrale Struktur mit stabilen Schlüsseln
// in dataset/demo-dataset.json, Texte je Sprache in dataset/i18n/<lang>.json.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const LANGUAGES = ['de', 'en', 'es'];
export const RECURRENCE_TYPES = ['NONE', 'MONTHLY'];
/** Kürzeste App-Grenze für Namen/Titel (ionic-frontend: INIT_NUMBERS.MAX_LENGTH = 200; DB: VARCHAR(255)). */
export const MAX_TEXT_LENGTH = 200;

const DEFAULT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dataset');
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export class DatasetError extends Error {
    constructor(problems) {
        super(`Datensatz ungültig:\n- ${problems.join('\n- ')}`);
        this.name = 'DatasetError';
        this.problems = problems;
    }
}

export function loadDataset(dir = DEFAULT_DIR) {
    const dataset = JSON.parse(fs.readFileSync(path.join(dir, 'demo-dataset.json'), 'utf8'));
    const i18n = {};
    for (const lang of LANGUAGES) {
        i18n[lang] = JSON.parse(fs.readFileSync(path.join(dir, 'i18n', `${lang}.json`), 'utf8'));
    }
    return { dataset, i18n };
}

/** Schlüssel der Standardkategorien des Backends (ohne Kommentarfelder). */
export function defaultCategoryKeys(dataset) {
    return Object.keys(dataset.defaultCategories).filter(k => !k.startsWith('_'));
}

// Textschlüssel je Objektart
export const textKey = {
    group: g => `group.${g.key}`,
    category: c => `cat.${c.key}`,
    cart: c => `cart.${c.title}`,
    list: l => `list.${l.key}`,
    item: i => `item.${i.key}`
};

/** Alle Textschlüssel, die der Datensatz referenziert. */
export function referencedTextKeys(dataset) {
    const keys = new Set();
    for (const g of dataset.groups) {
        keys.add(textKey.group(g));
        g.categories.forEach(c => keys.add(textKey.category(c)));
        g.carts.forEach(c => keys.add(textKey.cart(c)));
        for (const l of g.shoppingLists) {
            keys.add(textKey.list(l));
            l.items.forEach(i => keys.add(textKey.item(i)));
        }
    }
    return keys;
}

export function text(i18n, lang, key) {
    const value = i18n[lang]?.[key];
    if (value === undefined) throw new Error(`Übersetzung fehlt: ${lang}/${key}`);
    return value;
}

/** Alle drei Übersetzungen eines Schlüssels (für das Wiedererkennen vorhandener Objekte). */
export function allTexts(i18n, key) {
    return LANGUAGES.map(lang => text(i18n, lang, key));
}

function isValidIsoDate(value) {
    if (typeof value !== 'string' || !ISO_DATE.test(value)) return false;
    const d = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/**
 * Prüft Struktur, Referenzen, Datumsgrenzen und Übersetzungen. Liefert die Liste der Probleme (leer = gültig).
 * @param {object} dataset
 * @param {Record<string, Record<string,string>>} i18n
 * @param {{ referenceDate?: string, currencies?: string[] }} [options]
 */
export function validateDataset(dataset, i18n, { referenceDate = dataset.referenceDate, currencies } = {}) {
    const problems = [];
    const p = msg => problems.push(msg);

    if (!isValidIsoDate(referenceDate)) p(`Referenzdatum ${referenceDate} ist kein Datum YYYY-MM-DD`);
    const userKeys = Object.keys(dataset.users ?? {});
    for (const [key, user] of Object.entries(dataset.users ?? {})) {
        if (!user.displayName) p(`Nutzer ${key} ohne displayName`);
    }
    const defaults = defaultCategoryKeys(dataset);
    for (const key of defaults) {
        for (const lang of LANGUAGES) {
            if (!dataset.defaultCategories[key]?.[lang]) p(`Standardkategorie ${key} ohne Text ${lang}`);
        }
    }
    if (!defaults.includes('settlement')) p('Standardkategorie settlement fehlt');

    const groupKeys = new Set();
    const cartKeys = new Set();
    for (const g of dataset.groups ?? []) {
        const where = `Gruppe ${g.key}`;
        if (groupKeys.has(g.key)) p(`${where}: Schlüssel doppelt`);
        groupKeys.add(g.key);
        if (!userKeys.includes(g.owner)) p(`${where}: Owner ${g.owner} unbekannt`);
        const people = [g.owner, ...g.members];
        if (new Set(people).size !== people.length) p(`${where}: Owner/Mitglieder doppelt`);
        g.members.forEach(m => { if (!userKeys.includes(m)) p(`${where}: Mitglied ${m} unbekannt`); });
        if (currencies && !currencies.includes(g.currency)) p(`${where}: Währung ${g.currency} nicht unterstützt`);
        if (!isValidIsoDate(g.startDate)) p(`${where}: startDate ${g.startDate} ungültig`);
        else if (g.startDate > referenceDate) p(`${where}: startDate ${g.startDate} liegt nach dem Referenzdatum ${referenceDate}`);

        // Kategorien: jede Standardkategorie genau einmal übernommen oder gelöscht
        const catKeys = new Set();
        const usedDefaults = [];
        for (const c of g.categories) {
            if (catKeys.has(c.key)) p(`${where}: Kategorie ${c.key} doppelt`);
            catKeys.add(c.key);
            if (c.fromDefault !== undefined) {
                if (!defaults.includes(c.fromDefault)) p(`${where}: Kategorie ${c.key} aus unbekannter Standardkategorie ${c.fromDefault}`);
                usedDefaults.push(c.fromDefault);
            }
            if ((c.fromDefault === 'settlement') !== (c.key === 'settlement')) {
                p(`${where}: settlement muss genau die Standardkategorie settlement übernehmen`);
            }
        }
        for (const d of g.deleteDefaults) {
            if (!defaults.includes(d)) p(`${where}: zu löschende Standardkategorie ${d} unbekannt`);
            if (d === 'settlement') p(`${where}: die Settlement-Kategorie darf nicht gelöscht werden`);
            usedDefaults.push(d);
        }
        for (const d of defaults) {
            const count = usedDefaults.filter(x => x === d).length;
            if (count !== 1) p(`${where}: Standardkategorie ${d} ist ${count}-mal zugeordnet (erwartet genau einmal)`);
        }

        for (const c of g.carts) {
            const cw = `${where}, Ausgabe ${c.key}`;
            if (cartKeys.has(c.key)) p(`${cw}: Schlüssel doppelt`);
            cartKeys.add(c.key);
            if (!isValidIsoDate(c.date)) p(`${cw}: Datum ${c.date} ungültig`);
            else {
                if (c.date > referenceDate) p(`${cw}: Datum ${c.date} liegt nach dem Referenzdatum ${referenceDate}`);
                if (c.date < g.startDate) p(`${cw}: Datum ${c.date} liegt vor dem Gruppenbeginn ${g.startDate}`);
            }
            if (!people.includes(c.payer)) p(`${cw}: Zahler ${c.payer} ist kein Mitglied`);
            if (!catKeys.has(c.category)) p(`${cw}: Kategorie ${c.category} gehört nicht zur Gruppe`);
            if (c.category === 'settlement') p(`${cw}: Ausgaben dürfen nicht die Settlement-Kategorie nutzen`);
            if (!Number.isInteger(c.amountCents) || c.amountCents <= 0) p(`${cw}: Betrag ${c.amountCents} ist kein positiver Cent-Betrag`);
            if (!RECURRENCE_TYPES.includes(c.recurrence)) p(`${cw}: Wiederholung ${c.recurrence} nicht unterstützt`);
        }

        const listKeys = new Set();
        for (const l of g.shoppingLists) {
            if (listKeys.has(l.key)) p(`${where}: Liste ${l.key} doppelt`);
            listKeys.add(l.key);
            const itemKeys = new Set();
            for (const i of l.items) {
                if (itemKeys.has(i.key)) p(`${where}, Liste ${l.key}: Artikel ${i.key} doppelt`);
                itemKeys.add(i.key);
                if (typeof i.completed !== 'boolean') p(`${where}, Liste ${l.key}: Artikel ${i.key} ohne Status`);
            }
        }
    }

    // Übersetzungen: gleiche Schlüsselmengen, nichts fehlt, nichts verwaist, nicht leer, Längengrenze
    const referenced = referencedTextKeys(dataset);
    for (const lang of LANGUAGES) {
        const dict = i18n[lang] ?? {};
        for (const key of referenced) {
            const value = dict[key];
            if (typeof value !== 'string' || value.trim() === '') p(`Übersetzung ${lang}/${key} fehlt oder ist leer`);
            else if ([...value].length > MAX_TEXT_LENGTH) p(`Übersetzung ${lang}/${key} ist länger als ${MAX_TEXT_LENGTH} Zeichen`);
        }
        for (const key of Object.keys(dict)) {
            if (!referenced.has(key)) p(`Übersetzung ${lang}/${key} wird nicht verwendet`);
        }
        // Settlement-Kategorie trägt exakt den Backend-Text (Plan 3.2)
        if (dict['cat.settlement'] !== undefined && dict['cat.settlement'] !== dataset.defaultCategories.settlement?.[lang]) {
            p(`Übersetzung ${lang}/cat.settlement muss dem Backend-Text der Settlement-Kategorie entsprechen`);
        }
    }
    // Texte innerhalb einer Sprache und Objektart eindeutig, sonst ist das Wiedererkennen mehrdeutig
    for (const g of dataset.groups ?? []) {
        for (const lang of LANGUAGES) {
            const names = g.categories.map(c => i18n[lang]?.[textKey.category(c)]);
            if (new Set(names).size !== names.length) p(`Gruppe ${g.key}: Kategorienamen in ${lang} nicht eindeutig`);
        }
    }
    return problems;
}

/** Wirft DatasetError, wenn der Datensatz ungültig ist. */
export function assertValidDataset(dataset, i18n, options) {
    const problems = validateDataset(dataset, i18n, options);
    if (problems.length > 0) throw new DatasetError(problems);
}

/**
 * Referenzdatum gegen das heutige UTC-Datum (Plan 3.4): liegt heute vor dem Referenzdatum, lägen Ausgaben in der
 * Zukunft. Liefert eine Problemmeldung oder null.
 */
export function checkReferenceDate(referenceDate, now = new Date()) {
    const todayUtc = now.toISOString().slice(0, 10);
    return todayUtc < referenceDate
        ? `Heute (UTC ${todayUtc}) liegt vor dem Referenzdatum ${referenceDate}: Ausgaben lägen in der Zukunft`
        : null;
}
