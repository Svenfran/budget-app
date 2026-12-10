import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    loadDataset, validateDataset, checkReferenceDate, referencedTextKeys, defaultCategoryKeys, LANGUAGES, textKey
} from '../src/dataset.mjs';
import { SUPPORTED_CURRENCIES } from '../src/cli.mjs';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const BACKEND_MAIN = path.join(REPO, 'spring-backend', 'src', 'main');
const { dataset, i18n } = loadDataset();
const clone = () => structuredClone({ dataset, i18n });
const group = (ds, key) => ds.groups.find(g => g.key === key);
const validate = (ds = dataset, dict = i18n, opts = {}) =>
    validateDataset(ds, dict, { currencies: SUPPORTED_CURRENCIES, ...opts });

function readProperties(file) {
    const result = {};
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
        const m = line.match(/^([^#=\s][^=]*)=(.*)$/);
        if (m) result[m[1].trim()] = m[2].trim();
    }
    return result;
}

describe('kanonischer Datensatz (Ticket DIV-147)', () => {
    test('ist gültig', () => {
        assert.deepEqual(validate(), []);
    });

    test('enthält 39 Haushalts- und 12 Urlaubsausgaben, London und Freizeit ohne Ausgaben', () => {
        assert.equal(group(dataset, 'household').carts.length, 39);
        assert.equal(group(dataset, 'spain').carts.length, 12);
        assert.equal(group(dataset, 'london').carts.length, 0);
        assert.equal(group(dataset, 'friends').carts.length, 0);
    });

    test('Summen in Cent entsprechen den Ticket-Tabellen', () => {
        const sum = key => group(dataset, key).carts.reduce((s, c) => s + c.amountCents, 0);
        assert.equal(sum('household'), 585098);
        assert.equal(sum('spain'), 137240);
    });

    test('Gruppen, Owner, Mitglieder und Währungen wie im Ticket', () => {
        const summary = dataset.groups.map(g => [g.key, g.owner, [...g.members].sort().join('+'), g.currency]);
        assert.deepEqual(summary, [
            ['household', 'ben', 'anna', 'EUR'],
            ['spain', 'ben', 'anna+clara', 'EUR'],
            ['london', 'ben', 'anna+clara', 'GBP'],
            ['friends', 'ben', 'clara', 'EUR']
        ]);
    });

    test('Gruppenbeginne wie entschieden (F1)', () => {
        assert.deepEqual(Object.fromEntries(dataset.groups.map(g => [g.key, g.startDate])),
            { household: '2026-09-01', spain: '2026-08-01', london: '2026-11-20', friends: '2026-10-01' });
    });

    test('nur die drei Serienenden sind wiederkehrend, alle von Ben (F4)', () => {
        const recurring = dataset.groups.flatMap(g => g.carts).filter(c => c.recurrence !== 'NONE');
        assert.deepEqual(recurring.map(c => [c.key, c.payer, c.recurrence]).sort(), [
            ['household.2026-11-28.streaming', 'ben', 'MONTHLY'],
            ['household.2026-12-05.internet', 'ben', 'MONTHLY'],
            ['household.2026-12-08.electricity', 'ben', 'MONTHLY']
        ]);
    });

    test('jede Serie hat nach dem wiederkehrenden Eintrag keinen weiteren Eintrag (keine historischen Duplikate)', () => {
        const carts = group(dataset, 'household').carts;
        for (const r of carts.filter(c => c.recurrence === 'MONTHLY')) {
            const later = carts.filter(c => c.title === r.title && c.date > r.date);
            assert.deepEqual(later, [], `${r.key} ist nicht der letzte Eintrag seiner Serie`);
        }
    });

    test('Einkaufslisten und Artikelstatus wie im Ticket', () => {
        const lists = group(dataset, 'household').shoppingLists;
        assert.deepEqual(lists.map(l => [l.key, l.items.length]), [
            ['weekly_shop', 8], ['drugstore', 4], ['farmers_market', 4], ['household', 3], ['christmas', 3]
        ]);
        const done = lists.flatMap(l => l.items.filter(i => i.completed).map(i => i.key));
        assert.deepEqual(done, ['fresh_bread', 'eggs', 'bananas']);
    });

    test('Ausgaben-Schlüssel sind stabil und eindeutig', () => {
        const keys = dataset.groups.flatMap(g => g.carts.map(c => c.key));
        assert.equal(new Set(keys).size, keys.length);
        for (const g of dataset.groups) {
            for (const c of g.carts) assert.equal(c.key, `${g.key}.${c.date}.${c.title}`);
        }
    });
});

describe('Übersetzungen', () => {
    test('de/en/es haben dieselben Schlüssel und decken genau die referenzierten Texte ab', () => {
        const referenced = [...referencedTextKeys(dataset)].sort();
        for (const lang of LANGUAGES) assert.deepEqual(Object.keys(i18n[lang]).sort(), referenced, lang);
    });

    test('keine leeren Texte', () => {
        for (const lang of LANGUAGES) {
            for (const [key, value] of Object.entries(i18n[lang])) assert.ok(value.trim().length > 0, `${lang}/${key}`);
        }
    });

    test('Texte sind übersetzt, nicht nur kopiert (mindestens eine Sprache weicht bei Gruppen und Listen ab)', () => {
        for (const key of Object.keys(i18n.de).filter(k => k.startsWith('group.') || k.startsWith('list.'))) {
            assert.ok(new Set(LANGUAGES.map(l => i18n[l][key])).size > 1, key);
        }
    });

    test('fehlende Übersetzung wird gemeldet', () => {
        const { dataset: ds, i18n: dict } = clone();
        delete dict.es['cart.paella'];
        assert.ok(validate(ds, dict).some(p => p.includes('es/cart.paella')));
    });

    test('verwaiste Übersetzung wird gemeldet', () => {
        const { dataset: ds, i18n: dict } = clone();
        dict.en['cart.unused'] = 'Unused';
        assert.ok(validate(ds, dict).some(p => p.includes('en/cart.unused') && p.includes('nicht verwendet')));
    });

    test('leerer Text wird gemeldet', () => {
        const { dataset: ds, i18n: dict } = clone();
        dict.de['item.eggs'] = '  ';
        assert.ok(validate(ds, dict).some(p => p.includes('de/item.eggs')));
    });

    test('Text über der App-Grenze von 200 Zeichen wird gemeldet', () => {
        const { dataset: ds, i18n: dict } = clone();
        dict.en['group.spain'] = 'x'.repeat(201);
        assert.ok(validate(ds, dict).some(p => p.includes('en/group.spain') && p.includes('200')));
    });

    test('Settlement-Kategorie trägt exakt die Backend-Texte', () => {
        for (const lang of LANGUAGES) assert.equal(i18n[lang]['cat.settlement'], dataset.defaultCategories.settlement[lang]);
        const { dataset: ds, i18n: dict } = clone();
        dict.de['cat.settlement'] = 'Ausgleichszahlung 💸';
        assert.ok(validate(ds, dict).some(p => p.includes('de/cat.settlement')));
    });

    test('Kategorienamen sind je Gruppe und Sprache eindeutig', () => {
        for (const g of dataset.groups) {
            for (const lang of LANGUAGES) {
                const names = g.categories.map(c => i18n[lang][textKey.category(c)]);
                assert.equal(new Set(names).size, names.length, `${g.key}/${lang}`);
            }
        }
    });
});

describe('Abgleich mit dem Backend', () => {
    test('Standardkategorien entsprechen messages*.properties', () => {
        const files = { de: 'messages.properties', en: 'messages_en.properties', es: 'messages_es.properties' };
        for (const lang of LANGUAGES) {
            const props = readProperties(path.join(BACKEND_MAIN, 'resources', files[lang]));
            const backendKeys = Object.keys(props).filter(k => k.startsWith('categories.default.')).map(k => k.slice(19)).sort();
            assert.deepEqual(defaultCategoryKeys(dataset).sort(), backendKeys, `Schlüssel ${lang}`);
            for (const key of backendKeys) {
                assert.equal(dataset.defaultCategories[key][lang], props[`categories.default.${key}`], `${lang}/${key}`);
            }
        }
    });

    test('unterstützte Währungen entsprechen SupportedCurrency.java', () => {
        const java = fs.readFileSync(path.join(BACKEND_MAIN, 'java', 'com', 'github', 'svenfran', 'budgetapp',
            'budgetappbackend', 'constants', 'SupportedCurrency.java'), 'utf8');
        const enumLine = java.match(/enum SupportedCurrency\s*\{\s*([A-Z,\s]+);/);
        assert.ok(enumLine, 'Enum-Werte nicht gefunden');
        assert.deepEqual(SUPPORTED_CURRENCIES, enumLine[1].split(',').map(s => s.trim()).filter(Boolean));
    });
});

describe('Datums- und Strukturprüfung', () => {
    test('jedes Datum liegt höchstens auf dem Referenzdatum', () => {
        for (const g of dataset.groups) {
            assert.ok(g.startDate <= dataset.referenceDate, g.key);
            for (const c of g.carts) assert.ok(c.date <= dataset.referenceDate, c.key);
        }
    });

    test('Ausgabe nach dem Referenzdatum wird gemeldet', () => {
        const { dataset: ds, i18n: dict } = clone();
        group(ds, 'household').carts[0].date = '2026-12-11';
        group(ds, 'household').carts[0].key = 'household.2026-12-11.rent';
        assert.ok(validate(ds, dict).some(p => p.includes('nach dem Referenzdatum')));
    });

    test('früheres --reference-date macht spätere Ausgaben ungültig', () => {
        assert.ok(validate(dataset, i18n, { referenceDate: '2026-12-09' }).some(p => p.includes('2026-12-10')));
    });

    test('Ausgabe vor dem Gruppenbeginn wird gemeldet', () => {
        const { dataset: ds, i18n: dict } = clone();
        group(ds, 'spain').carts[0].date = '2026-07-31';
        assert.ok(validate(ds, dict).some(p => p.includes('vor dem Gruppenbeginn')));
    });

    test('Zahler, der kein Mitglied ist, wird gemeldet', () => {
        const { dataset: ds, i18n: dict } = clone();
        group(ds, 'household').carts[0].payer = 'clara';
        assert.ok(validate(ds, dict).some(p => p.includes('Zahler clara')));
    });

    test('Betrag mit Bruchteil-Cent wird gemeldet', () => {
        const { dataset: ds, i18n: dict } = clone();
        group(ds, 'household').carts[0].amountCents = 950.5;
        assert.ok(validate(ds, dict).some(p => p.includes('Cent-Betrag')));
    });

    test('Ausgabe in der Settlement-Kategorie wird gemeldet', () => {
        const { dataset: ds, i18n: dict } = clone();
        group(ds, 'household').carts[0].category = 'settlement';
        assert.ok(validate(ds, dict).some(p => p.includes('Settlement-Kategorie')));
    });

    test('Standardkategorie doppelt oder gar nicht zugeordnet wird gemeldet', () => {
        const { dataset: ds, i18n: dict } = clone();
        group(ds, 'spain').deleteDefaults = ['home', 'gifts'];
        assert.ok(validate(ds, dict).some(p => p.includes('go_out ist 0-mal')));
        const second = clone();
        group(second.dataset, 'spain').deleteDefaults.push('misc');
        assert.ok(validate(second.dataset, second.i18n).some(p => p.includes('misc ist 2-mal')));
    });

    test('nicht unterstützte Währung wird gemeldet', () => {
        const { dataset: ds, i18n: dict } = clone();
        group(ds, 'london').currency = 'JPY';
        assert.ok(validate(ds, dict).some(p => p.includes('JPY')));
    });
});

describe('Referenzdatum gegen heute (UTC)', () => {
    test('heute vor dem Referenzdatum → Problem', () => {
        assert.match(checkReferenceDate('2026-12-10', new Date('2026-12-09T23:30:00Z')), /Zukunft/);
    });

    test('heute gleich oder nach dem Referenzdatum → kein Problem', () => {
        assert.equal(checkReferenceDate('2026-12-10', new Date('2026-12-10T00:00:00Z')), null);
        assert.equal(checkReferenceDate('2026-12-10', new Date('2027-03-01T12:00:00Z')), null);
    });

    test('maßgeblich ist UTC, nicht die lokale Zone (00:30 MEZ am 10.12. ist noch der 9.12. UTC)', () => {
        assert.notEqual(checkReferenceDate('2026-12-10', new Date('2026-12-10T00:30:00+01:00')), null);
    });
});
