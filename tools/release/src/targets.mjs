// Sync-Ziele der zentralen Version: FE package.json, Lockfile (Root und packages[""]) und Projekt-Version in pom.xml.
// Jedes Ziel kann seine aktuelle Version lesen und eine neue schreiben; alles andere in der Datei bleibt unverändert.

import fs from 'node:fs';
import path from 'node:path';
import { stringifyJsonLike, writeText } from './text.mjs';

export const PACKAGE_JSON = 'ionic-frontend/package.json';
export const PACKAGE_LOCK = 'ionic-frontend/package-lock.json';
export const POM_XML = 'spring-backend/pom.xml';

export class TargetError extends Error {}

function readFile(root, rel) {
    const file = path.join(root, rel);
    if (!fs.existsSync(file)) throw new TargetError(`${rel} fehlt`);
    return fs.readFileSync(file, 'utf8');
}

function readJson(root, rel) {
    const text = readFile(root, rel);
    try {
        return { text, data: JSON.parse(text) };
    } catch (e) {
        throw new TargetError(`${rel}: kein gültiges JSON (${e.message})`);
    }
}

/**
 * Findet die <version> direkt unter <project> (nicht die des <parent> oder einer Abhängigkeit).
 * Kleiner Tag-Scanner statt XML-Parser, damit Formatierung und Kommentare beim Ersetzen erhalten bleiben.
 * Liefert { value, start, end } mit den Indizes des Textinhalts.
 */
export function findProjectVersion(xml, source = POM_XML) {
    const token = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<[?!][\s\S]*?>|<(\/?)([A-Za-z_][\w.:-]*)[^>]*?(\/?)>/g;
    const stack = [];
    const found = [];
    let m;
    while ((m = token.exec(xml)) !== null) {
        const [, closing, name, selfClosing] = m;
        if (!name) continue;
        if (closing) {
            if (stack.pop() !== name) throw new TargetError(`${source}: unerwartetes </${name}>`);
        } else if (!selfClosing) {
            if (name === 'version' && stack.length === 1 && stack[0] === 'project') {
                const start = token.lastIndex;
                const end = xml.indexOf('</version>', start);
                if (end < 0) throw new TargetError(`${source}: <version> ohne Ende`);
                found.push({ value: xml.slice(start, end).trim(), start, end });
            }
            stack.push(name);
        }
    }
    if (found.length !== 1) {
        throw new TargetError(`${source}: erwartet genau eine Projekt-<version> direkt unter <project>, gefunden ${found.length}`);
    }
    return found[0];
}

export const TARGETS = [
    {
        name: PACKAGE_JSON,
        read: root => readJson(root, PACKAGE_JSON).data.version,
        write(root, version) {
            const { text, data } = readJson(root, PACKAGE_JSON);
            data.version = version;
            writeText(path.join(root, PACKAGE_JSON), stringifyJsonLike(text, data));
        }
    },
    {
        name: `${PACKAGE_LOCK} (version)`,
        read: root => readJson(root, PACKAGE_LOCK).data.version,
        write: (root, version) => writeLock(root, version)
    },
    {
        name: `${PACKAGE_LOCK} (packages[""].version)`,
        read(root) {
            const { data } = readJson(root, PACKAGE_LOCK);
            if (!data.packages?.['']) throw new TargetError(`${PACKAGE_LOCK}: packages[""] fehlt`);
            return data.packages[''].version;
        },
        write: (root, version) => writeLock(root, version)
    },
    {
        name: `${POM_XML} (Projekt-<version>)`,
        read: root => findProjectVersion(readFile(root, POM_XML)).value,
        write(root, version) {
            const xml = readFile(root, POM_XML);
            const { start, end } = findProjectVersion(xml);
            writeText(path.join(root, POM_XML), xml.slice(0, start) + version + xml.slice(end));
        }
    }
];

/** Beide Stellen im Lockfile in einem Schreibvorgang. */
function writeLock(root, version) {
    const { text, data } = readJson(root, PACKAGE_LOCK);
    if (!data.packages?.['']) throw new TargetError(`${PACKAGE_LOCK}: packages[""] fehlt`);
    data.version = version;
    data.packages[''].version = version;
    writeText(path.join(root, PACKAGE_LOCK), stringifyJsonLike(text, data));
}
