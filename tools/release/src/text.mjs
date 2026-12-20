// Kleine Text-Helfer: Zeilenende und Einrückung bestehender Dateien beim Schreiben erhalten.

import fs from 'node:fs';

/** '\r\n', wenn die Datei CRLF nutzt (Windows-Checkout mit autocrlf), sonst '\n'. */
export function detectEol(text) {
    return text.includes('\r\n') ? '\r\n' : '\n';
}

/** Einrückung der ersten eingerückten Zeile (Default zwei Leerzeichen). */
export function detectIndent(text) {
    const match = /\r?\n([ \t]+)\S/.exec(text);
    return match ? match[1] : '  ';
}

/** JSON so serialisieren, wie npm es schreibt, mit Einrückung und Zeilenende des Originals und abschließendem Umbruch. */
export function stringifyJsonLike(original, data) {
    const eol = detectEol(original);
    const body = JSON.stringify(data, null, detectIndent(original)).replace(/\n/g, eol);
    return /\r?\n$/.test(original) ? body + eol : body;
}

export function writeText(file, text) {
    fs.writeFileSync(file, text, 'utf8');
}
