// Zuordnungsprüfung Backend ↔ Datenbank-Container (DIV-147, Plan 3.3): Die frischen Sessions der drei Logins müssen
// in genau dieser Datenbank stehen. Nur lesendes SQL; sid und Token erscheinen nie im Log oder in Meldungen.

import { spawn } from 'node:child_process';
import { deviceIdFor } from './api-client.mjs';

export class DbLinkError extends Error {
    constructor(message) {
        super(`DB-Zuordnungsprüfung fehlgeschlagen: ${message}`);
        this.name = 'DbLinkError';
    }
}

const CONTAINER_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

const VAR_NAME = /^[a-z][a-z_]*$/;

/**
 * Standard-Executor: psql im lokalen Container, SQL über stdin, Credentials bleiben im Container.
 * Argumente als Array (keine Host-Shell); `-q` unterdrückt Befehlsmeldungen wie "SET". psql-Variablen (z. B. ein
 * Gruppenname) gelangen nur als Umgebungsvariable in den Container und von dort per `-v name="$DEMO_VAR_name"` zu
 * psql; im SQL stehen sie als `:'name'` (von psql als Literal gequotet), nie als interpolierter Text.
 * @returns {(sql: string, vars?: Record<string, string>) => Promise<string>}
 */
export function dockerPsqlExecutor(container) {
    if (!CONTAINER_NAME.test(container)) throw new DbLinkError('ungültiger Containername');
    return (sql, vars = {}) => new Promise((resolve, reject) => {
        const envArgs = [];
        let varArgs = '';
        for (const [name, value] of Object.entries(vars)) {
            if (!VAR_NAME.test(name)) throw new DbLinkError(`ungültiger Variablenname ${name}`);
            envArgs.push('-e', `DEMO_VAR_${name}=${value}`);
            varArgs += ` -v ${name}="$DEMO_VAR_${name}"`;
        }
        const child = spawn('docker', ['exec', '-i', ...envArgs, container, 'sh', '-c',
            `psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -q -At${varArgs}`], { stdio: ['pipe', 'pipe', 'pipe'] });
        let out = '';
        let err = '';
        child.stdout.on('data', d => { out += d; });
        child.stderr.on('data', d => { err += d; });
        child.on('error', e => reject(new DbLinkError(`docker nicht ausführbar (${e.code ?? e.message})`)));
        child.on('close', code => (code === 0
            ? resolve(out)
            : reject(new DbLinkError(`psql im Container ${container} endete mit Code ${code}: ${err.trim().split('\n')[0] ?? ''}`))));
        child.stdin.end(sql);
    });
}

function positiveId(value, what) {
    if (!Number.isInteger(value) || value <= 0) throw new DbLinkError(`${what} ist keine gültige Id`);
    return value;
}

/** Nur lesendes SQL, Ids als validierte Ganzzahlen eingesetzt, deviceId aus fester Liste. */
export function buildLinkQuery(sessions) {
    const rows = sessions.map(s => {
        const userId = positiveId(s.userId, `User-Id von ${s.userKey}`);
        const sid = positiveId(s.sessionId, `Session von ${s.userKey}`);
        const deviceId = deviceIdFor(s.userKey);
        if (!/^divvy-demo-data-[a-z]+$/.test(deviceId)) throw new DbLinkError('ungültige DeviceId');
        return `SELECT ${userId} AS user_id, (SELECT count(*) FROM auth_session s WHERE s.id = ${sid} AND s.user_id = ${userId} `
            + `AND s.device_id = '${deviceId}' AND s.revoked_at IS NULL) AS sessions, `
            + `(SELECT u.user_name FROM user_details u WHERE u.id = ${userId}) AS user_name`;
    });
    return `SET default_transaction_read_only = on;\n${rows.join('\nUNION ALL\n')};\n`;
}

/**
 * @param {{ sessions: { userKey: string, userId: number, sessionId: number, expectedName: string }[],
 *   executor: (sql: string) => Promise<string>, log: object }} options
 */
export async function checkDbLink({ sessions, executor, log }) {
    const output = await executor(buildLinkQuery(sessions));
    const lines = output.split(/\r?\n/).filter(l => l.trim() !== '');
    if (lines.length !== sessions.length) {
        throw new DbLinkError(`unerwartete Antwort (${lines.length} statt ${sessions.length} Zeilen)`);
    }
    for (const s of sessions) {
        const line = lines.find(l => l.split('|')[0] === String(s.userId));
        if (!line) throw new DbLinkError(`keine Zeile für ${s.userKey}`);
        const [, count, ...nameParts] = line.split('|');
        const name = nameParts.join('|');
        if (count !== '1') {
            throw new DbLinkError(`die Session von ${s.userKey} steht nicht (aktiv) in dieser Datenbank – Backend und `
                + 'Container nutzen vermutlich verschiedene Datenbanken');
        }
        if (name !== s.expectedName) {
            throw new DbLinkError(`Nutzername für ${s.userKey} in der Datenbank weicht ab (erwartet ${s.expectedName})`);
        }
    }
    log.info(`DB-Zuordnung ok: Sessions von ${sessions.map(s => s.userKey).join(', ')} stehen in der Container-Datenbank`);
}
