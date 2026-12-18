import { AbstractControl, FormControl, FormGroup, ValidationErrors, ValidatorFn } from '@angular/forms';
import { utcToday } from 'src/app/domains/cartlist/iso-day';
import { CostShareMode, CreateInvitationRequest, GroupInvitationDto } from '../model/group-invitation-dto';

/*
 * Beteiligungsbeginn beim Erstellen einer Einladung (DIV-135, E17/E18), als pure Funktionen. Alle Tage sind ISO-Tage
 * `YYYY-MM-DD` und werden nie über `Date`/`moment` umgewandelt; das Backend ist für „heute“ (UTC-Tag) maßgeblich.
 */

export type CostShareFormGroup = FormGroup<{
  mode: FormControl<CostShareMode>;
  /** Nur bei `CUSTOM` ausgewertet; bleibt beim Moduswechsel erhalten. */
  customDate: FormControl<string | null>;
}>;

export interface CostShareValue {
  mode: CostShareMode;
  customDate: string | null;
}

/** Einstellung eines Codes für die Anzeige: ab Beitritt, ab Gruppenbeginn (Tag bekannt) oder ein anderer fester Tag. */
export type CostShareSetting =
  | { kind: 'join_date' }
  | { kind: 'group_start'; day: string }
  | { kind: 'custom'; day: string };

export function costShareForm(initial: CostShareValue = { mode: 'JOIN_DATE', customDate: null },
                              validator?: ValidatorFn): CostShareFormGroup {
  return new FormGroup({
    mode: new FormControl<CostShareMode>(initial.mode, { nonNullable: true }),
    customDate: new FormControl<string | null>(initial.customDate),
  }, { validators: validator ?? null });
}

/**
 * Validator der FormGroup: nur bei `CUSTOM` – Pflichtfeld, nicht vor dem Gruppenbeginn (`minDay`, falls bekannt) und nicht
 * nach dem UTC-Tag der Geräteuhr zur Prüfzeit. Weil die Uhr allein keine Prüfung auslöst, revalidiert der Erstellen-Pfad
 * vorher (wie `startDateValidator`, DIV-133).
 */
export function costShareValidator(minDay: () => string | null | undefined, now: () => Date = () => new Date()): ValidatorFn {
  return (group: AbstractControl): ValidationErrors | null => {
    if (group.get('mode')?.value !== 'CUSTOM') return null;
    const day = group.get('customDate')?.value as string | null | undefined;
    if (!day) return { costShareDateRequired: true };
    const min = minDay();
    if ((min && day < min) || day > utcToday(now())) return { costShareDateOutOfRange: true };
    return null;
  };
}

/**
 * Request für `POST /api/groups/{groupId}/invitation`. Das Datum geht nur bei `CUSTOM` mit und wird unverändert
 * gesendet – auch wenn es heute ist (keine Umwandlung in `JOIN_DATE`, T34). `replaceExisting` nur nach ausdrücklicher
 * Bestätigung.
 */
export function toCreateInvitationRequest(value: CostShareValue, replaceExisting: boolean): CreateInvitationRequest {
  return {
    costShareMode: value.mode,
    ...(value.mode === 'CUSTOM' && value.customDate ? { costShareStart: value.customDate } : {}),
    ...(replaceExisting ? { replaceExisting: true as const } : {}),
  };
}

/** Fester Beginn angefordert (Gruppenbeginn oder eigenes Datum)? */
export function isFixedRequest(request: CreateInvitationRequest): boolean {
  return request.costShareMode !== 'JOIN_DATE';
}

/**
 * Anzeige der Einstellung eines Codes: `null`/fehlend = ab Beitritt; gleich dem Gruppenbeginn = „ab Gruppenbeginn“, sonst
 * der Tag (auch wenn der Gruppenbeginn unbekannt ist).
 */
export function costShareSetting(costShareStart: string | null | undefined,
                                 groupStartDate: string | null | undefined): CostShareSetting {
  if (!costShareStart) return { kind: 'join_date' };
  if (groupStartDate && costShareStart === groupStartDate) return { kind: 'group_start', day: costShareStart };
  return { kind: 'custom', day: costShareStart };
}

const MODE_KEYS: Record<CostShareMode, string> = {
  JOIN_DATE: 'groups.invitation.cost_share.join_date',
  GROUP_START: 'groups.invitation.cost_share.group_start',
  CUSTOM: 'groups.invitation.cost_share.custom',
};

/** i18n-Key des Modus („Ab Beitritt“ / „Ab Gruppenbeginn“ / „Ab einem bestimmten Datum“), wie in der Auswahl (DIV-156). */
export function costShareModeKey(mode: CostShareMode): string {
  return MODE_KEYS[mode];
}

/** Anzeige einer bekannten Einstellung (DIV-156): Modus als i18n-Key, bei festem Beginn zusätzlich der ISO-Tag. */
export interface CostShareDisplay {
  modeKey: string;
  day: string | null;
}

/**
 * Modus und Tag einer Einstellung für die Einstellungskarte des aktiven Codes und den Vergleich beim Ersetzen (DIV-156).
 * Nimmt nur bekannte Einstellungen: unbekannte Konfliktdetails (`ActiveCostShare.known === false`) behandelt der Aufrufer
 * selbst und zeigt sie nie als „ab Beitritt“ (F-003 aus DIV-135).
 */
export function costShareDisplay(setting: CostShareSetting): CostShareDisplay {
  switch (setting.kind) {
    case 'join_date': return { modeKey: costShareModeKey('JOIN_DATE'), day: null };
    case 'group_start': return { modeKey: costShareModeKey('GROUP_START'), day: setting.day };
    case 'custom': return { modeKey: costShareModeKey('CUSTOM'), day: setting.day };
  }
}

/**
 * Backend-Rollback (R2 Kap. 17.2): fester Beginn angefordert, aber die Antwort trägt keinen – der Code gilt ab Beitritt.
 * Das Sheet zeigt ihn so an und meldet es, ohne zweiten Request.
 */
export function costShareEchoMissing(request: CreateInvitationRequest, invitation: GroupInvitationDto): boolean {
  return isFixedRequest(request) && !invitation.costShareStart;
}

/** Vorbelegung der Auswahl mit der Einstellung eines bekannten Codes, sonst „Ab Beitritt“. */
export function initialCostShareValue(invitation: GroupInvitationDto | null | undefined,
                                      groupStartDate: string | null | undefined): CostShareValue {
  const setting = costShareSetting(invitation?.costShareStart, groupStartDate);
  switch (setting.kind) {
    case 'join_date': return { mode: 'JOIN_DATE', customDate: null };
    case 'group_start': return { mode: 'GROUP_START', customDate: null };
    case 'custom': return { mode: 'CUSTOM', customDate: setting.day };
  }
}
