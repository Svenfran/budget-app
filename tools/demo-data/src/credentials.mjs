// Zugangsdaten der bestehenden Testnutzer (DIV-147, Plan 3.8). Quelle: Umgebungsvariablen, ergänzt um die
// gitignorierte Datei tools/demo-data/.env.local; Umgebungsvariablen haben Vorrang. Werte werden nie ausgegeben.

import fs from 'node:fs';
import { inspect } from 'node:util';

export const USER_KEYS = ['ben', 'anna', 'clara'];

export class CredentialsError extends Error {
    constructor(missing) {
        super(`Zugangsdaten fehlen: ${missing.join(', ')}. Bitte als Umgebungsvariablen oder in tools/demo-data/.env.local setzen.`);
        this.name = 'CredentialsError';
        this.missing = missing;
    }
}

/** Variablennamen je Nutzer, z. B. DEMO_BEN_EMAIL / DEMO_BEN_PASSWORD. */
export function variableNames(userKey) {
    const prefix = `DEMO_${userKey.toUpperCase()}`;
    return { email: `${prefix}_EMAIL`, password: `${prefix}_PASSWORD` };
}

/** Einfacher .env-Parser: KEY=VALUE, Kommentare mit #, optionale einfache/doppelte Anführungszeichen. */
export function parseEnvFile(content) {
    const result = {};
    for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (line === '' || line.startsWith('#')) continue;
        const eq = line.indexOf('=');
        if (eq <= 0) continue;
        const key = line.slice(0, eq).trim();
        let value = line.slice(eq + 1).trim();
        if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
            value = value.slice(1, -1);
        }
        result[key] = value;
    }
    return result;
}

class Credential {
    #email;
    #password;
    constructor(userKey, email, password) {
        this.userKey = userKey;
        this.#email = email;
        this.#password = password;
    }
    get email() { return this.#email; }
    get password() { return this.#password; }
    toJSON() { return { userKey: this.userKey, email: '***', password: '***' }; }
    toString() { return `[Zugangsdaten ${this.userKey}]`; }
    [inspect.custom]() { return this.toString(); }
}

/**
 * @param {{ env?: Record<string, string|undefined>, envFile?: string|null }} [options]
 * @returns {Record<string, Credential>}
 */
export function loadCredentials({ env = process.env, envFile = null } = {}) {
    let fileValues = {};
    if (envFile && fs.existsSync(envFile)) {
        fileValues = parseEnvFile(fs.readFileSync(envFile, 'utf8'));
    }
    const lookup = name => {
        const fromEnv = env[name];
        if (fromEnv !== undefined && fromEnv !== '') return fromEnv;
        const fromFile = fileValues[name];
        return fromFile !== undefined && fromFile !== '' ? fromFile : undefined;
    };
    const missing = [];
    const credentials = {};
    for (const userKey of USER_KEYS) {
        const names = variableNames(userKey);
        const email = lookup(names.email);
        const password = lookup(names.password);
        if (email === undefined) missing.push(names.email);
        if (password === undefined) missing.push(names.password);
        credentials[userKey] = new Credential(userKey, email, password);
    }
    if (missing.length > 0) throw new CredentialsError(missing);
    return credentials;
}
