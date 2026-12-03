import { REFERENCE_DATE } from 'src/testing/test-data';
import { invitationValidity, isInvitationExpired } from './invitation-validity';

describe('invitation-validity (DIV-126, E4)', () => {
  const MINUTE = 60 * 1000;
  const HOUR = 60 * MINUTE;
  const DAY = 24 * HOUR;
  /** Ablaufzeitpunkt `remaining` nach REFERENCE_DATE (ISO-Instant wie vom Backend). */
  const expiresIn = (remaining: number) => new Date(REFERENCE_DATE.getTime() + remaining).toISOString();
  const now = REFERENCE_DATE;

  // Verbindliche Testwerte aus dem Plan (Abschnitt 3.3)
  const cases: [string, number, string, number | undefined][] = [
    ['7 Tage (frisch)', 7 * DAY, 'days', 7],
    ['6 Tage + 1 min', 6 * DAY + MINUTE, 'days', 7],
    ['6 Tage', 6 * DAY, 'days', 6],
    ['24 h + 1 min', DAY + MINUTE, 'days', 2],
    ['genau 24 h', DAY, 'one_day', 1],
    ['23 h 1 min', 23 * HOUR + MINUTE, 'hours', 24],
    ['2 h', 2 * HOUR, 'hours', 2],
    ['genau 1 h', HOUR, 'one_hour', 1],
    ['59 min', 59 * MINUTE, 'less_than_hour', undefined],
    ['1 ms', 1, 'less_than_hour', undefined],
    ['0', 0, 'expired', undefined],
    ['−1 min', -MINUTE, 'expired', undefined],
  ];

  cases.forEach(([name, remaining, key, count]) => {
    it(`${name} → ${key}${count !== undefined ? ' ' + count : ''}`, () => {
      const validity = invitationValidity(expiresIn(remaining), now);
      expect(validity.key).toBe(`groups.invitation.validity.${key}`);
      expect(validity.params.count).toBe(count);
    });
  });

  it('isInvitationExpired: erst ab dem Ablaufzeitpunkt', () => {
    expect(isInvitationExpired(expiresIn(1), now)).toBeFalse();
    expect(isInvitationExpired(expiresIn(0), now)).toBeTrue();
    expect(isInvitationExpired(expiresIn(-MINUTE), now)).toBeTrue();
  });
});
