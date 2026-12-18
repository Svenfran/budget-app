import { GroupInvitationDto } from '../model/group-invitation-dto';
import {
  costShareDisplay, costShareEchoMissing, costShareModeKey, costShareForm, costShareSetting, costShareValidator, initialCostShareValue, isFixedRequest,
  toCreateInvitationRequest,
} from './invitation-cost-share';

describe('invitation-cost-share (DIV-135)', () => {
  const GROUP_START = '2026-01-15';
  const invitation = (costShareStart?: string | null): GroupInvitationDto =>
    ({ code: 'K7MX-9P4R', createdAt: '2026-12-14T10:00:00Z', expiresAt: '2026-12-21T10:00:00Z', costShareStart });

  describe('toCreateInvitationRequest', () => {
    it('ab Beitritt und ab Gruppenbeginn ohne Datum, auch wenn ein eigenes Datum im Formular steht', () => {
      expect(toCreateInvitationRequest({ mode: 'JOIN_DATE', customDate: '2026-10-01' }, false)).toEqual({ costShareMode: 'JOIN_DATE' });
      expect(toCreateInvitationRequest({ mode: 'GROUP_START', customDate: '2026-10-01' }, false)).toEqual({ costShareMode: 'GROUP_START' });
    });

    it('eigenes Datum unverändert als ISO-Tag', () => {
      expect(toCreateInvitationRequest({ mode: 'CUSTOM', customDate: '2026-10-01' }, false))
        .toEqual({ costShareMode: 'CUSTOM', costShareStart: '2026-10-01' });
    });

    // T34: kein Umwandeln von „heute“ in JOIN_DATE – weder lokal heute noch UTC heute
    it('eigenes Datum = heute bleibt CUSTOM mit genau diesem Tag', () => {
      expect(toCreateInvitationRequest({ mode: 'CUSTOM', customDate: '2026-12-13' }, false))
        .toEqual({ costShareMode: 'CUSTOM', costShareStart: '2026-12-13' });
      expect(toCreateInvitationRequest({ mode: 'CUSTOM', customDate: '2026-12-14' }, false))
        .toEqual({ costShareMode: 'CUSTOM', costShareStart: '2026-12-14' });
    });

    it('replaceExisting nur nach ausdrücklicher Bestätigung', () => {
      expect(toCreateInvitationRequest({ mode: 'GROUP_START', customDate: null }, true))
        .toEqual({ costShareMode: 'GROUP_START', replaceExisting: true });
      expect(toCreateInvitationRequest({ mode: 'GROUP_START', customDate: null }, false)).not.toEqual(jasmine.objectContaining({ replaceExisting: jasmine.anything() }));
    });
  });

  describe('costShareValidator', () => {
    /** Instants mit explizitem Z, damit der UTC-Tag in jeder CI-Zeitzone feststeht. */
    const validate = (mode: 'JOIN_DATE' | 'GROUP_START' | 'CUSTOM', customDate: string | null, nowIso: string,
                      minDay: string | null = GROUP_START) =>
      costShareForm({ mode, customDate }, costShareValidator(() => minDay, () => new Date(nowIso))).errors;

    it('ohne CUSTOM nie ein Fehler', () => {
      expect(validate('JOIN_DATE', null, '2026-12-14T12:00:00Z')).toBeNull();
      expect(validate('GROUP_START', '2099-01-01', '2026-12-14T12:00:00Z')).toBeNull();
    });

    it('CUSTOM ohne Datum → Pflichtfeld', () => {
      expect(validate('CUSTOM', null, '2026-12-14T12:00:00Z')).toEqual({ costShareDateRequired: true });
    });

    it('vor dem Gruppenbeginn → außerhalb; genau der Gruppenbeginn → gültig', () => {
      expect(validate('CUSTOM', '2026-01-14', '2026-12-14T12:00:00Z')).toEqual({ costShareDateOutOfRange: true });
      expect(validate('CUSTOM', GROUP_START, '2026-12-14T12:00:00Z')).toBeNull();
    });

    it('Gruppenbeginn unbekannt → keine Untergrenze', () => {
      expect(validate('CUSTOM', '2000-01-01', '2026-12-14T12:00:00Z', null)).toBeNull();
    });

    // T34: Obergrenze ist der UTC-Tag, nicht der lokale Tag
    it('östlich von UTC nach lokaler Mitternacht: UTC noch 12.12. → 12.12. gültig, 13.12. außerhalb', () => {
      expect(validate('CUSTOM', '2026-12-12', '2026-12-12T23:30:00Z')).toBeNull();
      expect(validate('CUSTOM', '2026-12-13', '2026-12-12T23:30:00Z')).toEqual({ costShareDateOutOfRange: true });
    });

    it('westlich von UTC am Abend: UTC schon 13.12. → 13.12. gültig, 14.12. außerhalb', () => {
      expect(validate('CUSTOM', '2026-12-13', '2026-12-13T01:00:00Z')).toBeNull();
      expect(validate('CUSTOM', '2026-12-14', '2026-12-13T01:00:00Z')).toEqual({ costShareDateOutOfRange: true });
    });

    it('Wechsel auf einen anderen Modus macht das Formular sofort gültig', () => {
      const form = costShareForm({ mode: 'CUSTOM', customDate: null }, costShareValidator(() => GROUP_START));
      expect(form.valid).toBeFalse();
      form.controls.mode.setValue('JOIN_DATE');
      expect(form.valid).toBeTrue();
    });
  });

  describe('costShareSetting', () => {
    it('null/fehlend → ab Beitritt', () => {
      expect(costShareSetting(null, GROUP_START)).toEqual({ kind: 'join_date' });
      expect(costShareSetting(undefined, GROUP_START)).toEqual({ kind: 'join_date' });
    });

    it('gleich dem Gruppenbeginn → ab Gruppenbeginn', () => {
      expect(costShareSetting(GROUP_START, GROUP_START)).toEqual({ kind: 'group_start', day: GROUP_START });
    });

    it('anderer Tag oder Gruppenbeginn unbekannt → eigenes Datum', () => {
      expect(costShareSetting('2026-10-01', GROUP_START)).toEqual({ kind: 'custom', day: '2026-10-01' });
      expect(costShareSetting(GROUP_START, undefined)).toEqual({ kind: 'custom', day: GROUP_START });
    });
  });

  describe('costShareEchoMissing (T39, Backend-Rollback)', () => {
    it('fester Beginn angefordert, Antwort ohne bzw. mit null → true', () => {
      expect(costShareEchoMissing({ costShareMode: 'GROUP_START' }, invitation(undefined))).toBeTrue();
      expect(costShareEchoMissing({ costShareMode: 'CUSTOM', costShareStart: '2026-10-01' }, invitation(null))).toBeTrue();
    });

    it('ab Beitritt angefordert → false', () => {
      expect(costShareEchoMissing({ costShareMode: 'JOIN_DATE' }, invitation(undefined))).toBeFalse();
    });

    it('fester Beginn in der Antwort → false', () => {
      expect(costShareEchoMissing({ costShareMode: 'GROUP_START' }, invitation(GROUP_START))).toBeFalse();
    });

    it('isFixedRequest: nur JOIN_DATE ist nicht fest', () => {
      expect(isFixedRequest({ costShareMode: 'JOIN_DATE' })).toBeFalse();
      expect(isFixedRequest({ costShareMode: 'GROUP_START' })).toBeTrue();
      expect(isFixedRequest({ costShareMode: 'CUSTOM', costShareStart: '2026-10-01' })).toBeTrue();
    });
  });

  // DIV-156: Modus und Tag für Einstellungskarte und Vergleich beim Ersetzen
  it('costShareModeKey: Modus-Key wie in der Auswahl (DIV-156)', () => {
    expect(costShareModeKey('JOIN_DATE')).toBe('groups.invitation.cost_share.join_date');
    expect(costShareModeKey('GROUP_START')).toBe('groups.invitation.cost_share.group_start');
    expect(costShareModeKey('CUSTOM')).toBe('groups.invitation.cost_share.custom');
  });

  describe('costShareDisplay', () => {
    it('ab Beitritt: Modus ohne Tag', () => {
      expect(costShareDisplay({ kind: 'join_date' })).toEqual({ modeKey: 'groups.invitation.cost_share.join_date', day: null });
    });

    it('ab Gruppenbeginn bzw. eigenem Datum: Modus mit Tag', () => {
      expect(costShareDisplay({ kind: 'group_start', day: GROUP_START }))
        .toEqual({ modeKey: 'groups.invitation.cost_share.group_start', day: GROUP_START });
      expect(costShareDisplay({ kind: 'custom', day: '2026-10-01' }))
        .toEqual({ modeKey: 'groups.invitation.cost_share.custom', day: '2026-10-01' });
    });

    it('zusammen mit costShareSetting: null → ab Beitritt, Gruppenbeginn → ab Gruppenbeginn, anderer Tag → eigenes Datum', () => {
      expect(costShareDisplay(costShareSetting(null, GROUP_START)).modeKey).toBe('groups.invitation.cost_share.join_date');
      expect(costShareDisplay(costShareSetting(GROUP_START, GROUP_START)).modeKey).toBe('groups.invitation.cost_share.group_start');
      expect(costShareDisplay(costShareSetting('2026-10-01', GROUP_START)).modeKey).toBe('groups.invitation.cost_share.custom');
    });
  });

  describe('initialCostShareValue', () => {
    it('ohne Code oder Code ab Beitritt → ab Beitritt', () => {
      expect(initialCostShareValue(null, GROUP_START)).toEqual({ mode: 'JOIN_DATE', customDate: null });
      expect(initialCostShareValue(invitation(null), GROUP_START)).toEqual({ mode: 'JOIN_DATE', customDate: null });
    });

    it('Code ab Gruppenbeginn bzw. eigenem Datum → passender Modus', () => {
      expect(initialCostShareValue(invitation(GROUP_START), GROUP_START)).toEqual({ mode: 'GROUP_START', customDate: null });
      expect(initialCostShareValue(invitation('2026-10-01'), GROUP_START)).toEqual({ mode: 'CUSTOM', customDate: '2026-10-01' });
    });
  });
});
