// Logger mit Maskierung (DIV-147, Plan 3.8): Passwörter, Tokens, Codes, Session-Ids, Authorization und E-Mails
// erscheinen nie im Log. Fehlercodes des Backends (z. B. MEMBER_ALREADY_EXISTS) bleiben lesbar.

import { inspect } from 'node:util';

const SECRET_KEY = /(password|token|authorization|secret|sid|cookie)/i;
const ERROR_CODE = /^[A-Z]+(_[A-Z]+)*$/;
const EMAIL = /[^\s@"'<>()]+@[^\s@"'<>()]+\.[^\s@"'<>()]+/g;
const BEARER = /Bearer\s+[^\s"',]+/gi;
const MASK = '***';

/** Maskiert Secrets in Strings (Bearer-Token, E-Mail-Adressen). */
export function redactString(text) {
    return String(text).replace(BEARER, `Bearer ${MASK}`).replace(EMAIL, `${MASK}@${MASK}`);
}

/**
 * Liefert eine maskierte Kopie beliebiger Werte (Objekte rekursiv). Felder, deren Name auf ein Secret hinweist,
 * werden ersetzt; ein Feld "code" nur, wenn sein Wert kein Fehlercode ist (Einladungscodes werden maskiert).
 */
export function redact(value, seen = new WeakSet()) {
    if (value === null || value === undefined) return value;
    if (typeof value === 'string') return redactString(value);
    if (typeof value !== 'object') return value;
    if (seen.has(value)) return '[zyklisch]';
    seen.add(value);
    if (value instanceof Error) {
        return { name: value.name, message: redactString(value.message) };
    }
    if (Array.isArray(value)) return value.map(v => redact(v, seen));
    const out = {};
    for (const [key, val] of Object.entries(value)) {
        if (key.toLowerCase() === 'email' || key.toLowerCase() === 'useremail') {
            out[key] = val == null ? val : `${MASK}@${MASK}`;
        } else if (key === 'code') {
            out[key] = typeof val === 'string' && ERROR_CODE.test(val) ? val : MASK;
        } else if (SECRET_KEY.test(key)) {
            out[key] = val == null ? val : MASK;
        } else {
            out[key] = redact(val, seen);
        }
    }
    return out;
}

function format(parts) {
    return parts.map(p => (typeof p === 'string' ? redactString(p) : inspect(redact(p), { depth: 6, breakLength: 120 })))
        .join(' ');
}

/**
 * @param {{ write?: (line: string) => void, debug?: boolean }} [options]
 */
export function createLogger({ write = line => process.stdout.write(`${line}\n`), debug = false } = {}) {
    const emit = (level, parts) => write(`${level.padEnd(5)} ${format(parts)}`);
    return {
        info: (...parts) => emit('INFO', parts),
        warn: (...parts) => emit('WARN', parts),
        error: (...parts) => emit('ERROR', parts),
        debug: (...parts) => { if (debug) emit('DEBUG', parts); }
    };
}
