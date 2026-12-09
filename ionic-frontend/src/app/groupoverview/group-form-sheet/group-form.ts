import { AbstractControl, FormControl, FormGroup, ValidationErrors, Validators } from '@angular/forms';
import { DEFAULT_CURRENCY, isSupportedCurrency, SUPPORTED_CURRENCIES } from 'src/app/constants/currency';
import { INIT_NUMBERS } from 'src/app/constants/default-values';
import { Group, NewGroupRequest } from 'src/app/model/group';
import { currencySymbol } from 'src/app/pipe/scientific.pipe';
import { GroupOverview } from '../model/group-overview';

/*
 * Formular „Gruppe hinzufügen / bearbeiten“ (DIV-80) als pure Funktionen. Regeln wie bisher im Alert: Name getrimmt,
 * nicht leer, höchstens INIT_NUMBERS.MAX_LENGTH Zeichen. DIV-77: Gruppenwährung (neue Gruppe EUR, beim Bearbeiten die
 * Währung der Gruppe). DIV-133: fachlicher Gruppenbeginn beim Anlegen („Ab heute“ oder ein früheres Datum).
 */

export const GROUP_NAME_MAX_LENGTH = INIT_NUMBERS.MAX_LENGTH;

/**
 * `currencyCode` ist bewusst `string`, nicht `CurrencyCode`: Eine Gruppe kann eine Währung haben, die diese App-Version
 * noch nicht kennt (neuere Version hat sie eingeführt) – sie bleibt beim Bearbeiten erhalten.
 */
export interface GroupFormValue {
  name: string;
  currencyCode: string;
  /** Gruppenbeginn (DIV-133): `'today'` = Server bestimmt den Tag (Feld wird nicht gesendet), `'custom'` = `startDate`. */
  startMode?: GroupStartMode;
  /** Gewählter Beginn als ISO-Kalendertag `YYYY-MM-DD`; nur bei `'custom'` ausgewertet. */
  startDate?: string | null;
}

/** „Ab heute“ (Standard, der Server bestimmt den UTC-Tag) oder ein ausdrücklich gewähltes früheres Datum (DIV-133). */
export type GroupStartMode = 'today' | 'custom';

export type GroupFormGroup = FormGroup<{
  name: FormControl<string>;
  currencyCode: FormControl<string>;
  startMode: FormControl<GroupStartMode>;
  startDate: FormControl<string | null>;
}>;

/** Eintrag der Währungsauswahl; `known`: in dieser App-Version unterstützt (nur dann gibt es einen übersetzten Namen). */
export interface CurrencyOption {
  code: string;
  symbol: string;
  known: boolean;
}

/** ISO-4217-Form; nur so ein Code wird übernommen (Intl.NumberFormat wirft bei anderen). */
const ISO_CODE = /^[A-Z]{3}$/;

/** Nur Leerzeichen zählen als leer (bisher: `trim() === ""` wurde verworfen). */
export function notBlank(control: AbstractControl<string | null>): ValidationErrors | null {
  return (control.value ?? '').trim() === '' ? { required: true } : null;
}

/**
 * `initialCurrency`: Währung der bearbeiteten Gruppe. Fehlt sie (Daten von vor DIV-77) oder ist sie kein ISO-Code, EUR.
 * Ein gültiger, dieser App-Version aber unbekannter Code bleibt erhalten – sonst stellte eine ältere App die Gruppe beim
 * Umbenennen still auf EUR um.
 */
export function groupForm(initialName = '', initialCurrency?: string): GroupFormGroup {
  return new FormGroup({
    name: new FormControl(initialName, {
      nonNullable: true,
      validators: [notBlank, Validators.maxLength(GROUP_NAME_MAX_LENGTH)],
    }),
    currencyCode: new FormControl<string>(
      initialCurrency && ISO_CODE.test(initialCurrency) ? initialCurrency : DEFAULT_CURRENCY,
      { nonNullable: true, validators: [Validators.required] },
    ),
    startMode: new FormControl<GroupStartMode>('today', { nonNullable: true }),
    // bewusst ohne eigenen Validator: die Prüfung hängt vom Modus ab (startDateValidator auf der Gruppe)
    startDate: new FormControl<string | null>(null),
  }, { validators: startDateValidator });
}

/**
 * UTC-Kalendertag der Geräteuhr als `YYYY-MM-DD` (DIV-133): das Maximaldatum des Gruppenbeginns, ohne Request.
 * „Heute“ ist serverseitig der UTC-Tag; der lokale Tag kann davon abweichen (östlich von UTC nach Mitternacht kleiner,
 * westlich am Abend größer).
 */
export function utcToday(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Gruppenbeginn prüfen (DIV-133), als Validator der **FormGroup**: Angular führt ihn nach jeder Änderung eines
 * Kind-Controls neu aus, also auch beim Wechsel des Modus – ein Wechsel auf „Ab heute“ macht das Formular sofort gültig.
 * Nur bei `'custom'`: Pflichtfeld und höchstens der UTC-Tag zur Prüfzeit (weil die Uhr allein keine Prüfung auslöst,
 * revalidieren die Speichern-Pfade vorher). Keine Untergrenze.
 */
export function startDateValidator(group: AbstractControl): ValidationErrors | null {
  if (group.get('startMode')?.value !== 'custom') return null;
  const startDate = group.get('startDate')?.value as string | null | undefined;
  if (!startDate) return { startDateRequired: true };
  return startDate > utcToday() ? { startDateFuture: true } : null;
}

/** Auswahl: alle unterstützten Währungen, dazu die aktuelle, falls diese App-Version sie nicht kennt (am Ende). */
export function currencyOptions(current?: string): CurrencyOption[] {
  const codes: string[] = [...SUPPORTED_CURRENCIES];
  if (current && ISO_CODE.test(current) && !codes.includes(current)) codes.push(current);
  return codes.map(code => ({ code, symbol: currencySymbol(code), known: isSupportedCurrency(code) }));
}

/**
 * Request „Gruppe anlegen“ aus den Formularwerten: Name getrimmt, Währung – ohne ID und Gründungsdatum, die vergibt der
 * Server (DIV-133; vorher wurden Platzhalter mitgeschickt und ignoriert).
 *
 * Gruppenbeginn: nur bei ausdrücklich gewähltem Datum – unverändert, auch wenn es dem heutigen Tag entspricht (keine
 * Umwandlung in „Ab heute“). Bei „Ab heute“ fehlt der Key.
 */
export function toNewGroup(value: GroupFormValue): NewGroupRequest {
  const startDate = value.startMode === 'custom' && value.startDate ? value.startDate : undefined;
  return {
    name: value.name.trim(),
    currencyCode: value.currencyCode,
    ...(startDate ? { startDate } : {}),
  };
}

/**
 * Request „Gruppe bearbeiten“: Name getrimmt, Währung; ID und Gründungsdatum der bestehenden Gruppe. Der Gruppenbeginn
 * ist nicht änderbar und wird nie gesendet (DIV-133).
 */
export function toGroup(value: GroupFormValue, existing: Pick<Group, 'id' | 'dateCreated'>): Group {
  return {
    id: existing.id,
    name: value.name.trim(),
    dateCreated: existing.dateCreated,
    currencyCode: value.currencyCode,
  };
}

/**
 * Hat die Anlage den gewählten Gruppenbeginn übernommen (DIV-133)? `'ok'`: nichts gewählt oder Echo gleich;
 * `'missing'`: gewählt, die Antwort hat keinen Beginn (älteres Backend – die Gruppe beginnt heute);
 * `'differs'`: gewählt, die Antwort nennt einen anderen Beginn.
 */
export type StartDateEcho = 'ok' | 'missing' | 'differs';

export function startDateEcho(requested: string | undefined, response: Pick<Group, 'startDate'>): StartDateEcho {
  if (!requested) return 'ok';
  if (!response.startDate) return 'missing';
  return response.startDate === requested ? 'ok' : 'differs';
}

/**
 * Braucht das Speichern die ausdrückliche Bestätigung des Währungswechsels (DIV-77, AC6/AC7)? Nur beim Bearbeiten, wenn
 * sich die Währung ändert und die Gruppe Buchungen hat – ein fehlendes `hasBookings` (Gruppe per Live-Event in die
 * Übersicht gekommen) gilt vorsorglich als „Buchungen möglich“. Der Server verlangt die Bestätigung ohnehin (409).
 */
export function needsCurrencyConfirmation(
  group: Pick<GroupOverview, 'currencyCode' | 'hasBookings'> | undefined, value: Pick<GroupFormValue, 'currencyCode'>
): boolean {
  if (!group) return false;
  return value.currencyCode !== (group.currencyCode ?? DEFAULT_CURRENCY) && group.hasBookings !== false;
}
