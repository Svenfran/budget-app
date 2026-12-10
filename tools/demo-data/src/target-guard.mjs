// Ziel-Allowlist (DIV-147, Plan 3.8): ausschließlich das lokale Dev-Backend über Loopback.
// Geprüft wird vor jedem Request; es gibt bewusst keine Option zum Erweitern (Entscheidung E3).

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export class TargetNotAllowedError extends Error {
    constructor(reason) {
        super(`Ziel nicht erlaubt: ${reason}. Erlaubt ist nur http://localhost:<port>, http://127.0.0.1:<port> oder http://[::1]:<port>.`);
        this.name = 'TargetNotAllowedError';
    }
}

/**
 * Prüft die Ziel-URL und liefert die normalisierte Basis-URL ohne abschließenden Slash.
 * @param {string} raw z. B. "http://localhost:9090"
 * @returns {{ baseUrl: string, host: string, port: number }}
 */
export function parseTarget(raw) {
    if (typeof raw !== 'string' || raw.trim() === '') {
        throw new TargetNotAllowedError('keine Ziel-URL angegeben');
    }
    // '?' und '#' auch dann ablehnen, wenn der URL-Parser sie leer normalisiert
    if (/[?#]/.test(raw)) {
        throw new TargetNotAllowedError('Query oder Fragment sind nicht erlaubt');
    }
    let url;
    try {
        url = new URL(raw);
    } catch {
        throw new TargetNotAllowedError('keine gültige URL');
    }
    if (url.protocol !== 'http:') {
        throw new TargetNotAllowedError(`Protokoll ${url.protocol} (nur http für das lokale Dev-Backend)`);
    }
    if (url.username !== '' || url.password !== '') {
        throw new TargetNotAllowedError('Zugangsdaten in der URL sind nicht erlaubt');
    }
    if (!LOOPBACK_HOSTS.has(url.hostname)) {
        throw new TargetNotAllowedError(`Host ${url.hostname} ist kein Loopback-Host`);
    }
    // Ohne expliziten Port setzt der Parser '' (Standardport 80) – das Dev-Backend läuft nie dort.
    if (url.port === '') {
        throw new TargetNotAllowedError('Port fehlt');
    }
    if (url.pathname !== '/') {
        throw new TargetNotAllowedError('Pfad ist nicht erlaubt (nur die Basis-URL)');
    }
    const port = Number(url.port);
    return { baseUrl: `http://${url.hostname}:${port}`, host: url.hostname, port };
}
