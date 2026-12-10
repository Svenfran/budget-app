// Manifest mit Journal (DIV-147, Plan 3.6): Schlüssel → Server-Id der eigenen Objekte und ein Journal aller
// Schreiboperationen (pending vor dem Request, done danach). Atomar geschrieben, enthält keine Secrets.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const STATE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.state');
export const MANIFEST_VERSION = 1;

/** Ein Manifest je Backend-Port; alle Loopback-Hosts eines Ports sind dasselbe Backend. */
export function manifestPath(target, dir = STATE_DIR) {
    return path.join(dir, `localhost_${target.port}.json`);
}

export class ManifestError extends Error {
    constructor(message) {
        super(message);
        this.name = 'ManifestError';
    }
}

function emptyState() {
    return { version: MANIFEST_VERSION, language: null, users: {}, objects: {}, journal: [] };
}

/** Windows: Virenscanner/Indexer sperren die Zieldatei kurz (EPERM/EACCES/EBUSY) – kurz warten und erneut versuchen. */
const TRANSIENT_RENAME = new Set(['EPERM', 'EACCES', 'EBUSY']);
export const RENAME_ATTEMPTS = 10;
function renameWithRetry(fsImpl, from, to) {
    for (let attempt = 1; ; attempt++) {
        try {
            fsImpl.renameSync(from, to);
            return;
        } catch (e) {
            if (!TRANSIENT_RENAME.has(e.code) || attempt >= RENAME_ATTEMPTS) throw e;
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 * attempt);
        }
    }
}

export class Manifest {
    #file;
    #fs;
    #now;

    constructor(file, state, { fsImpl = fs, now = () => new Date() } = {}) {
        this.#file = file;
        this.state = state;
        this.#fs = fsImpl;
        this.#now = now;
    }

    static load(file, options = {}) {
        const fsImpl = options.fsImpl ?? fs;
        if (!fsImpl.existsSync(file)) return new Manifest(file, emptyState(), options);
        const state = JSON.parse(fsImpl.readFileSync(file, 'utf8'));
        if (state.version !== MANIFEST_VERSION) {
            throw new ManifestError(`Manifest ${file}: Version ${state.version} wird nicht unterstützt`);
        }
        return new Manifest(file, state, options);
    }

    get file() { return this.#file; }
    get exists() { return this.#fs.existsSync(this.#file); }

    /** Atomar: in eine temporäre Datei im selben Verzeichnis schreiben, dann umbenennen. */
    save() {
        const dir = path.dirname(this.#file);
        this.#fs.mkdirSync(dir, { recursive: true });
        const tmp = `${this.#file}.${process.pid}.tmp`;
        this.#fs.writeFileSync(tmp, `${JSON.stringify(this.state, null, 2)}\n`);
        try {
            renameWithRetry(this.#fs, tmp, this.#file);
        } catch (e) {
            try { this.#fs.rmSync(tmp, { force: true }); } catch { /* Aufräumen ist best effort */ }
            throw e;
        }
    }

    /** Eigene Objekte sind nur solche mit done-Eintrag (Plan 3.6). */
    object(key) { return this.state.objects[key] ?? null; }
    objectId(key) { return this.state.objects[key]?.id ?? null; }
    hasObject(key) { return key in this.state.objects; }
    objectKeys(prefix = '') { return Object.keys(this.state.objects).filter(k => k.startsWith(prefix)); }

    pending() { return this.state.journal.filter(e => e.status === 'pending'); }

    /** Schreibt den pending-Eintrag dauerhaft, bevor der Request gesendet wird. */
    begin({ key, op, group = null, target = {} }) {
        const seq = (this.state.journal.at(-1)?.seq ?? 0) + 1;
        const entry = { seq, key, op, group, target, status: 'pending', createdAt: this.#now().toISOString() };
        this.state.journal.push(entry);
        this.save();
        return entry;
    }

    /**
     * Setzt den Eintrag auf done und übernimmt das Ergebnis (z. B. Server-Id) ins Objekt-Verzeichnis; objects nimmt
     * weitere Objekte derselben Operation auf (z. B. Template-Id einer Ausgabe, Artikel-Ids eines add-items).
     */
    complete(seq, { object, objects = {} } = {}) {
        const entry = this.state.journal.find(e => e.seq === seq);
        if (!entry || entry.status !== 'pending') throw new ManifestError(`Journal-Eintrag ${seq} ist nicht offen`);
        entry.status = 'done';
        entry.doneAt = this.#now().toISOString();
        if (object) this.state.objects[entry.key] = { ...this.state.objects[entry.key], ...object };
        for (const [key, value] of Object.entries(objects)) this.state.objects[key] = { ...this.state.objects[key], ...value };
        this.save();
        return entry;
    }

    /** Verwirft einen offenen Eintrag nach manueller Klärung (--discard-pending); sendet nichts. */
    discard(key) {
        const entries = this.pending().filter(e => e.key === key);
        if (entries.length === 0) throw new ManifestError(`Kein offener Journal-Eintrag für ${key}`);
        for (const e of entries) {
            e.status = 'discarded';
            e.discardedAt = this.#now().toISOString();
        }
        this.save();
        return entries;
    }
}

/**
 * Journal-Protokoll einer Schreiboperation: pending schreiben → request() → toObject(Antwort) → done.
 * Wirft request(), bleibt der Eintrag pending (Wiederaufnahme nach Plan 3.6).
 */
export async function journaled(manifest, entry, request, toObject = () => undefined) {
    const pendingEntry = manifest.begin(entry);
    const response = await request();
    manifest.complete(pendingEntry.seq, { object: toObject(response) });
    return response;
}
