// Vertragstest (Plan 6.1 Ebene 1): jedes Feld aus src/contract.mjs existiert als JSON-Property der Java-DTO-Klasse
// (Jackson-Name aus dem Getter, z. B. isCompleted() → completed) mit passendem Typ, jeder Pfad als Mapping im Controller.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ENDPOINTS, RECURRENCE } from '../src/contract.mjs';

const BACKEND = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'spring-backend', 'src', 'main',
    'java', 'com', 'github', 'svenfran', 'budgetapp', 'budgetappbackend');
const read = (...p) => fs.readFileSync(path.join(BACKEND, ...p), 'utf8');

const decapitalize = s => s.charAt(0).toLowerCase() + s.slice(1);

/** JSON-Properties einer DTO-Klasse (inkl. Oberklasse) mit Java-Typ, abgeleitet wie Jackson aus Gettern/Record. */
function javaProperties(className, seen = new Set()) {
    if (seen.has(className)) return {};
    seen.add(className);
    const src = read('dto', `${className}.java`);
    const props = {};
    const record = src.match(new RegExp(`record\\s+${className}\\s*\\(([\\s\\S]*?)\\)\\s*\\{`));
    if (record) {
        for (const comp of record[1].split(/,(?![^<]*>)/)) {
            const m = comp.replace(/@\w+(\([^)]*\))?/g, '').trim().match(/^([\w<>, ?]+)\s+(\w+)$/);
            if (m) props[m[2]] = m[1].trim();
        }
    }
    for (const m of src.matchAll(/public\s+([\w<>, ?]+?)\s+(get|is)([A-Z]\w*)\s*\(\s*\)/g)) {
        const [, type, prefix, rest] = m;
        if (prefix === 'is' && type !== 'boolean' && type !== 'Boolean') continue;
        props[decapitalize(rest)] = type.trim();
    }
    const parent = src.match(new RegExp(`class\\s+${className}\\s+extends\\s+(\\w+)`));
    return parent ? { ...javaProperties(parent[1], seen), ...props } : props;
}

const JAVA_TYPES = {
    id: ['Long', 'long'], integer: ['Long', 'long', 'Integer', 'int'], number: ['Double', 'double', 'BigDecimal'],
    string: ['String'], boolean: ['boolean', 'Boolean'], date: ['LocalDate'], instant: ['Date', 'Instant']
};

function checkForm(form, where, failures) {
    const props = javaProperties(form.$java);
    for (const [field, sub] of Object.entries(form)) {
        if (field.startsWith('$')) continue;
        const javaType = props[field];
        const at = `${where} → ${form.$java}.${field}`;
        if (!javaType) { failures.push(`${at}: Property fehlt`); continue; }
        if (typeof sub === 'string') {
            const type = sub.replace(/\?$/, '');
            if (type.startsWith('enum:')) {
                const [, enumName] = type.split(':');
                if (javaType !== enumName) failures.push(`${at}: Java-Typ ${javaType} statt ${enumName}`);
            } else if (!JAVA_TYPES[type].includes(javaType)) {
                failures.push(`${at}: Java-Typ ${javaType} passt nicht zu ${type}`);
            }
        } else if (Array.isArray(sub)) {
            const element = javaType.match(/^(?:List|Set|Collection)<(\w+)>$/)?.[1];
            if (!element) { failures.push(`${at}: Java-Typ ${javaType} ist keine Liste`); continue; }
            if (typeof sub[0] === 'string') {
                if (!JAVA_TYPES[sub[0]].includes(element)) failures.push(`${at}: Elementtyp ${element} passt nicht zu ${sub[0]}`);
            } else {
                if (element !== sub[0].$java) failures.push(`${at}: Elementtyp ${element} statt ${sub[0].$java}`);
                checkForm(sub[0], at, failures);
            }
        } else {
            if (javaType !== sub.$java) failures.push(`${at}: Typ ${javaType} statt ${sub.$java}`);
            checkForm(sub, at, failures);
        }
    }
}

describe('Vertrag gegen Java-DTOs', () => {
    for (const [key, endpoint] of Object.entries(ENDPOINTS)) {
        test(`${key}: Request- und Response-Felder existieren`, () => {
            const failures = [];
            if (endpoint.request) checkForm(endpoint.request, `${key} Request`, failures);
            const response = Array.isArray(endpoint.response) ? endpoint.response[0] : endpoint.response;
            if (response) checkForm(response, `${key} Response`, failures);
            assert.deepEqual(failures, []);
        });
    }

    test('Boolean-Namen folgen der Jackson-Regel', () => {
        assert.equal(javaProperties('ShoppingItemDto').completed, 'boolean');
        assert.equal(javaProperties('AddEditShoppingItemDto').completed, 'boolean');
        assert.equal(javaProperties('CartDto').hasActiveTemplate, 'boolean');
        assert.equal(javaProperties('CategoryDto').settlement, 'boolean');
        assert.equal(javaProperties('ShoppingItemDto').isCompleted, undefined);
    });

    test('Werte von RecurrenceType stimmen mit dem Vertrag überein', () => {
        const src = read('constants', 'RecurrenceType.java');
        const values = src.match(/enum\s+RecurrenceType\s*\{([^;}]*)/)[1].split(',').map(v => v.trim().split(/[\s(]/)[0]).filter(Boolean);
        assert.deepEqual(values, RECURRENCE.split(':')[2].split('|'));
    });

    test('ein fehlendes Feld würde erkannt', () => {
        const failures = [];
        checkForm({ $java: 'CartDto', id: 'id', gibtEsNicht: 'string' }, 'Probe', failures);
        assert.equal(failures.length, 1);
        assert.match(failures[0], /gibtEsNicht: Property fehlt/);
    });
});

describe('Vertrag gegen Controller-Mappings', () => {
    for (const [key, endpoint] of Object.entries(ENDPOINTS)) {
        test(`${key}: ${endpoint.method} ${endpoint.path} ist gemappt`, () => {
            const src = read('controller', `${endpoint.controller}.java`);
            const prefix = src.match(/@RequestMapping\("([^"]*)"\)/)?.[1] ?? '';
            const annotation = { GET: 'GetMapping', POST: 'PostMapping', PUT: 'PutMapping', DELETE: 'DeleteMapping' }[endpoint.method];
            // Platzhalternamen dürfen abweichen ({id} vs. {groupId}), die Position nicht
            const normalize = p => p.replace(/\{\w+\}/g, '{}');
            const paths = [...src.matchAll(new RegExp(`@${annotation}\\("([^"]*)"\\)`, 'g'))].map(m => normalize(prefix + m[1]));
            assert.ok(paths.includes(normalize(endpoint.path)), `${endpoint.path} nicht unter ${paths.join(', ')}`);
        });
    }

    test('Erfolgsstatus von cartUpdate (201) und add-item-Varianten stehen so im Controller', () => {
        const cart = read('controller', 'CartController.java');
        assert.match(cart, /updateCart[\s\S]*?HttpStatus\.CREATED/);
        const items = read('controller', 'ShoppingItemController.java');
        assert.match(items, /addShoppingItems[\s\S]*?HttpStatus\.CREATED/);
        assert.match(items, /updateShoppingItem[\s\S]*?HttpStatus\.CREATED/);
    });
});
