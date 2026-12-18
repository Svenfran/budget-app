import { Group } from 'src/app/model/group';

/**
 * Kalendertage als ISO-Tag `YYYY-MM-DD` (lokaler Tag), wie ihn `ion-datetime` liefert und erwartet. Gemeinsam genutzt von
 * Ausgabenfilter (DIV-71), Ausgleichszahlung (DIV-70) und Ausgaben-Seite; aus filter-sheet/cart-filter-form.ts verschoben.
 */

/** ISO-Tag `YYYY-MM-DD` → Anzeige `dd.MM.yyyy` (bisheriges Anzeigeformat der Datumsfelder). */
export function formatDisplayDate(isoDay: string): string {
  const [year, month, day] = isoDay.split('-');
  return `${day}.${month}.${year}`;
}

/**
 * Tagesanteil eines `ion-datetime`-Werts (`YYYY-MM-DD` oder `YYYY-MM-DDTHH:mm…`). Bewusst ohne `new Date(...)`, damit
 * keine Zeitzonenverschiebung den Tag ändert.
 */
export function isoDayOf(datetimeValue: string): string {
  return datetimeValue.substring(0, 10);
}

/** Lokaler Kalendertag eines Datums als ISO-Tag. */
export function toIsoDay(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

/**
 * UTC-Kalendertag der Geräteuhr als `YYYY-MM-DD` (DIV-133): Maximaldatum für Gruppenbeginn und Beteiligungsbeginn
 * (DIV-135) sowie Maximal- und Standarddatum von Ausgaben und Ausgleichszahlungen (DIV-136), ohne Request. „Heute“
 * ist serverseitig der UTC-Tag; der lokale Tag kann davon abweichen (östlich von UTC nach Mitternacht größer, westlich
 * am Abend kleiner). Aus group-form.ts hierher verschoben (DIV-135, D3).
 */
export function utcToday(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** Form eines ISO-Kalendertags `YYYY-MM-DD`. */
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Frühester wählbarer Tag für Ausgaben und Ausgleichszahlungen einer Gruppe (DIV-133, E3): der fachliche Gruppenbeginn
 * `startDate`, unverändert als Kalendertag übernommen (nie über `Date`/`moment`, sonst verschiebt er sich westlich von
 * UTC um einen Tag). Fehlt er (aktive Gruppe von vor dem Update gespeichert, Backend vor DIV-132), gilt wie bisher der
 * lokale Tag von `dateCreated`.
 */
export function groupMinDay(group: Pick<Group, 'startDate' | 'dateCreated'>): string {
  if (group.startDate && ISO_DAY.test(group.startDate)) return group.startDate;
  return toIsoDay(new Date(group.dateCreated));
}

/**
 * Ist `value` ein echter Kalendertag `YYYY-MM-DD` (DIV-135)? Prüft die Form (`ISO_DAY`) und den Tag im Monat inkl.
 * Schaltjahr, rein über Ganzzahlen – ohne `Date`, damit keine Zeitzone und kein Überlauf (`2026-02-31` → 3. März) mitspielt.
 */
export function isValidIsoDay(value: unknown): value is string {
  if (typeof value !== 'string' || !ISO_DAY.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  if (month < 1 || month > 12 || day < 1) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return day <= daysInMonth;
}
