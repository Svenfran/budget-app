/*
 * Restgültigkeit einer Gruppeneinladung (DIV-126, Entscheidung E4) als pure Funktionen. Gerechnet wird mit Zeitpunkten
 * (Instant aus dem Backend gegen die Geräteuhr), nicht mit Kalendertagen; das Backend entscheidet verbindlich über den
 * Ablauf. Aufgerundet, damit eine frische Einladung „Noch 7 Tage gültig“ zeigt.
 */

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const KEY_PREFIX = 'groups.invitation.validity.';

/** i18n-Key und Parameter der Restgültigkeit. */
export interface InvitationValidity {
  key: string;
  params: { count?: number };
}

/** Verbleibende Millisekunden bis zum Ablauf (negativ = abgelaufen). */
function remainingMs(expiresAt: string, now: Date): number {
  return Date.parse(expiresAt) - now.getTime();
}

/** Abgelaufen, sobald der Ablaufzeitpunkt erreicht ist. */
export function isInvitationExpired(expiresAt: string, now: Date): boolean {
  return remainingMs(expiresAt, now) <= 0;
}

/**
 * Restgültigkeit als Text-Key:
 * - ≥ 24 h: aufgerundete Tage (`one_day` bei 1, sonst `days`),
 * - 1 h bis < 24 h: aufgerundete Stunden (`one_hour` bei 1, sonst `hours`),
 * - unter 1 h: `less_than_hour`,
 * - ≤ 0: `expired`.
 */
export function invitationValidity(expiresAt: string, now: Date): InvitationValidity {
  const remaining = remainingMs(expiresAt, now);
  if (remaining <= 0) return { key: KEY_PREFIX + 'expired', params: {} };
  if (remaining >= DAY_MS) {
    const days = Math.ceil(remaining / DAY_MS);
    return days === 1 ? { key: KEY_PREFIX + 'one_day', params: { count: 1 } } : { key: KEY_PREFIX + 'days', params: { count: days } };
  }
  if (remaining >= HOUR_MS) {
    const hours = Math.ceil(remaining / HOUR_MS);
    return hours === 1 ? { key: KEY_PREFIX + 'one_hour', params: { count: 1 } } : { key: KEY_PREFIX + 'hours', params: { count: hours } };
  }
  return { key: KEY_PREFIX + 'less_than_hour', params: {} };
}
