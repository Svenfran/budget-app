// Laufzeit-Prüfung jeder echten Antwort gegen src/contract.mjs (DIV-147, Plan 6.1 Ebene 2). Eine Abweichung bricht
// vor der Weiterverarbeitung ab und nennt den Feldpfad.

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export class ContractError extends Error {
    constructor(endpointKey, errors) {
        super(`Antwort von ${endpointKey} entspricht nicht dem Vertrag:\n- ${errors.join('\n- ')}`);
        this.name = 'ContractError';
        this.errors = errors;
    }
}

function checkScalar(value, type) {
    if (type.startsWith('enum:')) {
        const allowed = type.split(':')[2].split('|');
        return typeof value === 'string' && allowed.includes(value) ? null : `erwartet einen von ${allowed.join('|')}`;
    }
    switch (type) {
        case 'id': return Number.isInteger(value) && value > 0 ? null : 'erwartet positive Ganzzahl (Id)';
        case 'integer': return Number.isInteger(value) ? null : 'erwartet Ganzzahl';
        case 'number': return typeof value === 'number' && Number.isFinite(value) ? null : 'erwartet Zahl';
        case 'string': return typeof value === 'string' ? null : 'erwartet String';
        case 'boolean': return typeof value === 'boolean' ? null : 'erwartet boolean';
        case 'date': return typeof value === 'string' && ISO_DATE.test(value) ? null : 'erwartet Datum YYYY-MM-DD';
        case 'instant':
            if (typeof value === 'number' && Number.isFinite(value)) return null;
            return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) && !Number.isNaN(Date.parse(value))
                ? null : 'erwartet Zeitpunkt (ISO oder Epoch-Millis)';
        default: throw new Error(`Unbekannter Typ im Vertrag: ${type}`);
    }
}

function describe(value) {
    if (value === null) return 'null';
    if (Array.isArray(value)) return 'Array';
    return typeof value;
}

/**
 * Prüft value gegen shape. Liefert Fehler (mit Feldpfad) und die Pfade leerer Arrays, deren Elementfelder damit nicht
 * beobachtet wurden.
 * @returns {{ errors: string[], unobserved: string[] }}
 */
export function checkShape(value, shape, path = '$') {
    const errors = [];
    const unobserved = [];
    walk(value, shape, path);
    return { errors, unobserved };

    function walk(v, s, p) {
        if (typeof s === 'string') {
            const nullable = s.endsWith('?');
            const type = nullable ? s.slice(0, -1) : s;
            if (v === undefined) { errors.push(`${p}: fehlt`); return; }
            if (v === null) { if (!nullable) errors.push(`${p}: ist null`); return; }
            const problem = checkScalar(v, type);
            if (problem) errors.push(`${p}: ${problem}, ist ${describe(v)}`);
            return;
        }
        if (Array.isArray(s)) {
            if (!Array.isArray(v)) { errors.push(`${p}: erwartet Array, ist ${v === undefined ? 'fehlend' : describe(v)}`); return; }
            if (v.length === 0) { unobserved.push(`${p}[]`); return; }
            v.forEach((el, i) => walk(el, s[0], `${p}[${i}]`));
            return;
        }
        if (v === null || typeof v !== 'object' || Array.isArray(v)) {
            errors.push(`${p}: erwartet Objekt, ist ${v === undefined ? 'fehlend' : describe(v)}`);
            return;
        }
        for (const [key, sub] of Object.entries(s)) {
            if (key.startsWith('$')) continue;
            walk(v[key], sub, `${p}.${key}`);
        }
    }
}

/** Wirft ContractError bei Abweichung, sonst die Liste nicht beobachteter Array-Pfade. */
export function assertShape(endpointKey, value, shape) {
    const { errors, unobserved } = checkShape(value, shape);
    if (errors.length > 0) throw new ContractError(endpointKey, errors);
    return unobserved;
}

/**
 * Nachweis je Endpunkt und Status (Plan 6.1 Ebene 3): "ausgeführt" (Status/äußere Form geprüft) oder
 * "Elementfelder beobachtet" (alle Arrays hatten mindestens ein vollständig geprüftes Element).
 */
export class Evidence {
    #entries = new Map();

    record(endpointKey, status, unobserved) {
        const id = `${endpointKey} ${status}`;
        const observed = unobserved.length === 0;
        const previous = this.#entries.get(id);
        if (!previous || (!previous.observed && observed)) {
            this.#entries.set(id, { endpointKey, status, observed, unobserved });
        }
    }

    /** Bericht über alle Endpunkte aus keys; nicht aufgerufene sind "offen". */
    report(keys) {
        const rows = [];
        for (const key of keys) {
            const hits = [...this.#entries.values()].filter(e => e.endpointKey === key);
            if (hits.length === 0) rows.push({ endpointKey: key, status: '-', level: 'offen', unobserved: [] });
            for (const h of hits) {
                rows.push({
                    endpointKey: key, status: h.status,
                    level: h.observed ? 'Elementfelder beobachtet' : 'ausgeführt', unobserved: h.unobserved
                });
            }
        }
        return rows;
    }
}
