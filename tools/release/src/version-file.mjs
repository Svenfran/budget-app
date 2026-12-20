// version.json im Repo-Root: einzige Quelle für Produktversion (SemVer ohne Suffix) und Android-versionCode (DIV-151).

import fs from 'node:fs';
import path from 'node:path';
import { detectEol, writeText } from './text.mjs';

export const VERSION_FILE = 'version.json';
/** Obergrenze laut Android (versionCode ≤ 2 100 000 000). */
export const MAX_VERSION_CODE = 2_100_000_000;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const KEYS = ['version', 'androidVersionCode'];

export class VersionError extends Error {}

/** Prüft eine Produktversion: MAJOR.MINOR.PATCH ohne Vorzeichen, führende Nullen oder Suffix (z. B. -SNAPSHOT). */
export function assertValidVersion(version) {
    if (typeof version !== 'string' || !SEMVER.test(version)) {
        throw new VersionError(`Ungültige Version ${JSON.stringify(version)}: erwartet MAJOR.MINOR.PATCH ohne Suffix`);
    }
    return version;
}

export function assertValidVersionCode(code) {
    if (!Number.isInteger(code) || code < 1 || code > MAX_VERSION_CODE) {
        throw new VersionError(`Ungültiger androidVersionCode ${JSON.stringify(code)}: erwartet ganze Zahl von 1 bis ${MAX_VERSION_CODE}`);
    }
    return code;
}

/** Vergleicht zwei gültige Versionen numerisch; < 0, 0 oder > 0. */
export function compareVersions(a, b) {
    const pa = assertValidVersion(a).split('.').map(Number);
    const pb = assertValidVersion(b).split('.').map(Number);
    for (let i = 0; i < 3; i++) {
        if (pa[i] !== pb[i]) return pa[i] - pb[i];
    }
    return 0;
}

/** Liest und validiert den Inhalt einer version.json (Text). Unbekannte oder fehlende Schlüssel sind Fehler. */
export function parseVersionJson(text, source = VERSION_FILE) {
    let data;
    try {
        data = JSON.parse(text);
    } catch (e) {
        throw new VersionError(`${source}: kein gültiges JSON (${e.message})`);
    }
    if (data === null || typeof data !== 'object' || Array.isArray(data)) {
        throw new VersionError(`${source}: erwartet ein JSON-Objekt`);
    }
    const unknown = Object.keys(data).filter(k => !KEYS.includes(k));
    if (unknown.length) throw new VersionError(`${source}: unbekannte Schlüssel ${unknown.join(', ')}`);
    for (const key of KEYS) {
        if (!(key in data)) throw new VersionError(`${source}: Schlüssel ${key} fehlt`);
    }
    try {
        return { version: assertValidVersion(data.version), androidVersionCode: assertValidVersionCode(data.androidVersionCode) };
    } catch (e) {
        throw new VersionError(`${source}: ${e.message}`);
    }
}

export function versionFilePath(root) {
    return path.join(root, VERSION_FILE);
}

export function readVersionFile(root) {
    const file = versionFilePath(root);
    if (!fs.existsSync(file)) throw new VersionError(`${VERSION_FILE} fehlt in ${root}`);
    return parseVersionJson(fs.readFileSync(file, 'utf8'));
}

export function formatVersionJson({ version, androidVersionCode }, eol = '\n') {
    return JSON.stringify({ version, androidVersionCode }, null, 2).replace(/\n/g, eol) + eol;
}

/** Schreibt version.json; das Zeilenende einer vorhandenen Datei bleibt erhalten. */
export function writeVersionFile(root, values) {
    const file = versionFilePath(root);
    const eol = fs.existsSync(file) ? detectEol(fs.readFileSync(file, 'utf8')) : '\n';
    writeText(file, formatVersionJson(values, eol));
}
