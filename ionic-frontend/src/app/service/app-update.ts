import { AndroidAppConfigDto } from '../model/app-config-dto';
import { InstalledAppInfo } from './app-info';

/**
 * Entscheidungslogik der Update-Hinweise (DIV-153), ohne Angular: Vergleich des installierten Android-`versionCode`
 * mit der App-Konfiguration aus `GET /api/app/config`.
 */

/** `none`: kein Hinweis, `optional`: Hinweis mit „Später", `required`: Pflichtscreen; `unknown`: noch nicht bewertet. */
export type UpdateKind = 'unknown' | 'none' | 'optional' | 'required';

/**
 * Numerischer versionCode der installierten APK oder `null`, wenn es keinen gibt (Browser) oder er nicht lesbar bzw.
 * keine positive Ganzzahl ist. Ohne Code wird nie geprüft und nie gesperrt.
 */
export function installedVersionCode(info: InstalledAppInfo): number | null {
  if (info.kind !== 'native' || !/^\d+$/.test(info.build)) {
    return null;
  }
  const code = Number(info.build);
  return Number.isSafeInteger(code) && code > 0 ? code : null;
}

/** Ergebnis der Prüfung einer Antwort: `android: null` ist gültig (Update-Management aus). */
export type ParsedAppConfig = { valid: true; android: AndroidAppConfigDto | null } | { valid: false };

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isHttpsUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Prüft den Android-Teil defensiv (wie die Backend-Validierung aus DIV-152): positive ganzzahlige Codes, min ≤ latest,
 * nichtleere Version, `https`-URL. Alles andere ist ungültig und wird wie ein Netzfehler behandelt.
 */
export function parseAndroidConfig(android: unknown): ParsedAppConfig {
  if (android === null) {
    return { valid: true, android: null };
  }
  if (typeof android !== 'object' || android === undefined) {
    return { valid: false };
  }
  const a = android as Record<string, unknown>;
  if (!isPositiveInteger(a['latestVersionCode']) || !isPositiveInteger(a['minSupportedVersionCode'])
    || a['minSupportedVersionCode'] > a['latestVersionCode']
    || typeof a['latestVersion'] !== 'string' || a['latestVersion'].trim() === ''
    || !isHttpsUrl(a['downloadUrl'])) {
    return { valid: false };
  }
  return {
    valid: true,
    android: {
      latestVersion: a['latestVersion'],
      latestVersionCode: a['latestVersionCode'],
      minSupportedVersionCode: a['minSupportedVersionCode'],
      downloadUrl: a['downloadUrl'],
    },
  };
}

/** Prüft die ganze Antwort von `GET /api/app/config`; ohne Feld `android` ist sie ungültig. */
export function parseAppConfig(body: unknown): ParsedAppConfig {
  if (typeof body !== 'object' || body === null || !('android' in body)) {
    return { valid: false };
  }
  return parseAndroidConfig((body as { android: unknown }).android);
}

/** Dieselbe Zielversion (Code, Version, Download-URL)? Ein offener optionaler Dialog gilt nur für genau diese. */
export function sameUpdateTarget(a: AndroidAppConfigDto | null, b: AndroidAppConfigDto | null): boolean {
  return a !== null && b !== null && a.latestVersionCode === b.latestVersionCode
    && a.latestVersion === b.latestVersion && a.downloadUrl === b.downloadUrl;
}

/** Numerischer Vergleich (nie lexikografisch, nie mit der Backend-Version). */
export function evaluateUpdate(installedCode: number, android: AndroidAppConfigDto | null): Exclude<UpdateKind, 'unknown'> {
  if (android === null) return 'none';
  if (installedCode < android.minSupportedVersionCode) return 'required';
  if (installedCode < android.latestVersionCode) return 'optional';
  return 'none';
}

/**
 * Prüfung beim Resume fällig? Sofort, wenn noch keine Prüfung gelungen ist oder die letzte fehlschlug (`checkPending`),
 * sonst erst nach `intervalMs` seit der letzten erfolgreichen Prüfung.
 */
export function resumeCheckDue(lastSuccessAt: number | null, now: number, intervalMs: number,
                               checkPending: boolean): boolean {
  return checkPending || lastSuccessAt === null || now - lastSuccessAt >= intervalMs;
}

/**
 * Schreibt nacheinander und immer nur den neuesten Wert (DIV-153, Codex-Review 4 F-001): höchstens ein Write
 * gleichzeitig; Werte, die währenddessen kommen, ersetzen sich gegenseitig und werden danach als einer geschrieben.
 * Jeder Write wird einzeln abgefangen und geloggt, ein Fehler blockiert also keine späteren; ein älterer Write kann
 * einen neueren nicht überholen. Hängt ein Write dauerhaft, wird danach nichts mehr geschrieben.
 */
export class LatestValueWriter<T> {
  private running = false;
  private next: { value: T } | null = null;

  constructor(private write: (value: T) => Promise<void>, private label: string) {}

  submit(value: T): void {
    this.next = { value };
    if (!this.running) {
      void this.drain();
    }
  }

  private async drain(): Promise<void> {
    this.running = true;
    while (this.next !== null) {
      const { value } = this.next;
      this.next = null;
      try {
        await this.write(value);
      } catch (err) {
        console.warn(`${this.label} nicht gespeichert`, err);
      }
    }
    this.running = false;
  }
}
