import { errorStatus, retryAfterMinutes } from 'src/app/auth/auth-error-message';
import { API_ERROR_CODES, apiErrorCode } from 'src/app/service/api-error';

/** Schritt, in dem der Fehler auftrat: Vorschau (`POST /api/invitations/preview`) oder Beitritt (`…/accept`). */
export type JoinPhase = 'preview' | 'join';

/**
 * Art des Fehlers; steuert das Verhalten des Beitritts-Sheets (DIV-127):
 * - `invalid`/`expired`: beim Beitritt zurück zur Codeeingabe,
 * - `already_member`: Hinweis statt „Beitreten“,
 * - `too_many`/`offline`/`failed`: Meldung, Schritt bleibt,
 * - `start_changed` (DIV-135, nur Beitritt): Beginn hat sich seit der Vorschau geändert → Vorschau neu laden,
 * - `start_invalid` (DIV-135, Vorschau und Beitritt): Einladung nicht verwendbar → Meldung, kein Beitritt.
 */
export type JoinErrorKind =
  'invalid' | 'expired' | 'already_member' | 'too_many' | 'offline' | 'failed' | 'start_changed' | 'start_invalid';

export interface JoinError {
  kind: JoinErrorKind;
  /** i18n-Key der Meldung im Sheet. */
  key: string;
  params?: { minutes: number };
}

const PREFIX = 'groups.join.error';
export const ALREADY_MEMBER_KEY = 'groups.join.already_member';

/**
 * Fehler von Vorschau oder Beitritt per Einladungscode (DIV-127, Backend DIV-125). Ausgewertet werden nur der Fehlercode
 * (DIV-108) und – für Rate-Limit und Netzwerk – der HTTP-Status, nie der Text:
 * - Status 0 (`ProgressEvent`, keine Verbindung) → `offline`, unabhängig vom Body,
 * - Status 429 → `too_many`, mit Restzeit aus `Retry-After`, falls lesbar (wie Login/Passwort-Reset: am Status, nicht am
 *   Code `TOO_MANY_INVITATION_ATTEMPTS`),
 * - `INVITATION_INVALID` (404) → `invalid`, `INVITATION_EXPIRED` (410, abgelaufen oder widerrufen) → `expired`,
 * - `MEMBER_ALREADY_EXISTS` (403, nur Beitritt) → `already_member`,
 * - `INVITATION_START_CONFIRMATION_REQUIRED` (409, nur Beitritt) → `start_changed` (DIV-135),
 * - `INVITATION_START_INVALID` (409, Vorschau und Beitritt) → `start_invalid` (DIV-135),
 * - alles Übrige (5xx, Body ohne Code, unbekannter Code) → `failed` mit der Meldung der jeweiligen Phase.
 */
export function joinError(err: unknown, phase: JoinPhase): JoinError {
  const status = errorStatus(err);
  if (status === 0) {
    return { kind: 'offline', key: `${PREFIX}.offline` };
  }
  if (status === 429) {
    const minutes = retryAfterMinutes(retryAfterHeader(err));
    return minutes !== null
      ? { kind: 'too_many', key: `${PREFIX}.too_many_wait`, params: { minutes } }
      : { kind: 'too_many', key: `${PREFIX}.too_many` };
  }
  switch (apiErrorCode(err)) {
    case API_ERROR_CODES.INVITATION_INVALID: return { kind: 'invalid', key: `${PREFIX}.invalid` };
    case API_ERROR_CODES.INVITATION_EXPIRED: return { kind: 'expired', key: `${PREFIX}.expired` };
    case API_ERROR_CODES.MEMBER_ALREADY_EXISTS:
      if (phase === 'join') return { kind: 'already_member', key: ALREADY_MEMBER_KEY };
      break;
    case API_ERROR_CODES.INVITATION_START_CONFIRMATION_REQUIRED:
      if (phase === 'join') return { kind: 'start_changed', key: `${PREFIX}.start_changed` };
      break;
    case API_ERROR_CODES.INVITATION_START_INVALID: return { kind: 'start_invalid', key: `${PREFIX}.start_invalid` };
  }
  return { kind: 'failed', key: phase === 'preview' ? `${PREFIX}.preview_failed` : `${PREFIX}.join_failed` };
}

/**
 * Ausgang eines Beitritts unbekannt: keine Verbindung (Status 0) oder Serverfehler (5xx) – die Aufnahme kann trotzdem
 * committet sein. Das Sheet merkt sich dann den Code und gleicht still ab, falls der nächste Versuch „bereits Mitglied“
 * ergibt.
 */
export function isUnknownJoinOutcome(err: unknown): boolean {
  const status = errorStatus(err);
  return status === 0 || (status !== null && status >= 500);
}

function retryAfterHeader(err: unknown): string | null {
  const headers = typeof err === 'object' && err !== null ? (err as { headers?: unknown }).headers : undefined;
  const get = typeof headers === 'object' && headers !== null ? (headers as { get?: unknown }).get : undefined;
  return typeof get === 'function' ? (get.call(headers, 'Retry-After') as string | null) : null;
}
