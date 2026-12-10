// REST-Client je Nutzer (DIV-147, Plan 3.8/6.1): Login/Refresh/Logout, Header wie die App, keine Redirects,
// genau ein Refresh bei 401, Fehler mit `code`, Vertragsprüfung jeder Antwort.

import { ENDPOINTS, buildPath } from './contract.mjs';
import { assertShape } from './shape-check.mjs';

export class ApiError extends Error {
    constructor(endpointKey, status, code, detail) {
        super(`${endpointKey}: HTTP ${status}${code ? ` ${code}` : ''}${detail ? ` – ${detail}` : ''}`);
        this.name = 'ApiError';
        this.endpointKey = endpointKey;
        this.status = status;
        this.code = code ?? null;
    }
}

export class WrongAccountError extends Error {
    constructor(userKey, expectedName) {
        super(`Login für ${userKey} gehört nicht zum Nutzer "${expectedName}" (falscher Account?)`);
        this.name = 'WrongAccountError';
    }
}

export class WriteNotAllowedError extends Error {
    constructor(endpointKey) {
        super(`Schreibender Aufruf ${endpointKey} ist in diesem Modus nicht erlaubt`);
        this.name = 'WriteNotAllowedError';
    }
}

export const deviceIdFor = userKey => `divvy-demo-data-${userKey}`;

/** Liest den `sid`-Claim aus dem Access Token (nur Payload-Dekodierung, keine Signaturprüfung). */
export function sessionIdFromToken(token) {
    const parts = typeof token === 'string' ? token.split('.') : [];
    if (parts.length !== 3) throw new Error('Access Token hat kein JWT-Format');
    let payload;
    try {
        payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    } catch {
        throw new Error('Access Token: Payload nicht lesbar');
    }
    const sid = payload.sid;
    if (!(typeof sid === 'string' || typeof sid === 'number') || !/^[1-9]\d*$/.test(String(sid))) {
        throw new Error('Access Token: Claim sid fehlt oder ist keine Id');
    }
    return Number(sid);
}

export class ApiClient {
    #credential;
    #token = null;
    #refreshToken = null;

    /**
     * @param {{ baseUrl: string, userKey: string, credential: { email: string, password: string },
     *   expectedName: string, lang?: string, fetchImpl?: typeof fetch, log: object, evidence?: object,
     *   allowWrites?: boolean }} options
     */
    constructor({ baseUrl, userKey, credential, expectedName, lang = 'de', fetchImpl = globalThis.fetch, log, evidence,
        allowWrites = false }) {
        this.baseUrl = baseUrl;
        this.userKey = userKey;
        this.#credential = credential;
        this.expectedName = expectedName;
        this.lang = lang;
        this.fetchImpl = fetchImpl;
        this.log = log;
        this.evidence = evidence;
        this.allowWrites = allowWrites;
        this.deviceId = deviceIdFor(userKey);
        this.userId = null;
    }

    get loggedIn() { return this.#token !== null; }

    /** Session-Id des aktuellen Access Tokens (für die DB-Zuordnungsprüfung; nie loggen). */
    get sessionId() { return sessionIdFromToken(this.#token); }

    async login() {
        const body = await this.#request('authenticate', {
            body: { email: this.#credential.email, password: this.#credential.password, deviceId: this.deviceId }
        });
        this.#token = body.token;
        this.#refreshToken = body.refreshToken;
        this.userId = body.id;
        if (body.name !== this.expectedName) {
            await this.logout();
            throw new WrongAccountError(this.userKey, this.expectedName);
        }
        this.log.info(`Angemeldet: ${this.userKey} (Id ${this.userId})`);
    }

    async refresh() {
        if (!this.#refreshToken) throw new ApiError('refresh', 0, null, 'keine Session');
        const body = await this.#request('refresh', { body: { refreshToken: this.#refreshToken, deviceId: this.deviceId } });
        this.#token = body.token;
        this.#refreshToken = body.refreshToken;
        this.log.debug(`Token erneuert: ${this.userKey}`);
    }

    /** Beendet die Session; Fehler werden nur gemeldet (Logout läuft im finally). */
    async logout() {
        if (!this.#refreshToken && !this.#token) return;
        try {
            await this.#request('logout', { body: { refreshToken: this.#refreshToken } });
            this.log.debug(`Abgemeldet: ${this.userKey}`);
        } catch (e) {
            this.log.warn(`Logout für ${this.userKey} fehlgeschlagen: ${e.message}`);
        } finally {
            this.#token = null;
            this.#refreshToken = null;
        }
    }

    /** Aufruf eines Vertrags-Endpunkts; bei 401 genau ein Refresh und eine Wiederholung. */
    async call(endpointKey, { params, query, body } = {}) {
        const endpoint = ENDPOINTS[endpointKey];
        if (!endpoint) throw new Error(`Unbekannter Endpunkt ${endpointKey}`);
        if (endpoint.write && !this.allowWrites) throw new WriteNotAllowedError(endpointKey);
        if (!this.#token) throw new ApiError(endpointKey, 0, null, `${this.userKey} ist nicht angemeldet`);
        try {
            return await this.#request(endpointKey, { params, query, body });
        } catch (e) {
            if (!(e instanceof ApiError) || e.status !== 401) throw e;
            this.log.debug(`401 bei ${endpointKey} für ${this.userKey}, einmal Refresh`);
            await this.refresh();
            return this.#request(endpointKey, { params, query, body });
        }
    }

    async #request(endpointKey, { params, query, body }) {
        const endpoint = ENDPOINTS[endpointKey];
        let url = this.baseUrl + buildPath(endpoint, params);
        if (query) {
            const search = new URLSearchParams();
            for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null) search.set(k, String(v));
            url += `?${search}`;
        }
        const headers = { 'Accept': 'application/json', 'Accept-Language': this.lang, 'X-Error-Format': 'json' };
        if (endpoint.auth && this.#token) {
            headers.Authorization = `Bearer ${this.#token}`;
            headers.DeviceId = this.deviceId;
        }
        if (body !== undefined) headers['Content-Type'] = 'application/json';

        const res = await this.fetchImpl(url, {
            method: endpoint.method, headers, redirect: 'manual',
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        this.log.debug(`${this.userKey} ${endpoint.method} ${endpoint.path} → ${res.status}`);
        if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
            throw new ApiError(endpointKey, res.status, 'REDIRECT', 'Weiterleitungen werden nicht verfolgt');
        }
        const text = await res.text();
        if (!endpoint.statuses.includes(res.status)) {
            let code = null;
            try { code = JSON.parse(text)?.code ?? null; } catch { /* kein JSON (z. B. Fehl-Login 403 leer) */ }
            if (endpointKey === 'authenticate' && res.status === 403) code ??= 'LOGIN_FAILED';
            throw new ApiError(endpointKey, res.status, code);
        }
        if (endpoint.response === null) {
            this.evidence?.record(endpointKey, res.status, []);
            return null;
        }
        let json;
        try {
            json = JSON.parse(text);
        } catch {
            throw new ApiError(endpointKey, res.status, 'INVALID_JSON', 'Antwort ist kein JSON');
        }
        const unobserved = assertShape(endpointKey, json, endpoint.response);
        this.evidence?.record(endpointKey, res.status, unobserved);
        return json;
    }
}

/**
 * Meldet alle Clients nacheinander an, führt fn aus und meldet im finally alle (auch teilweise) angemeldeten wieder ab.
 */
export async function withSessions(clients, fn) {
    try {
        for (const client of clients) await client.login();
        return await fn();
    } finally {
        for (const client of clients) await client.logout();
    }
}
