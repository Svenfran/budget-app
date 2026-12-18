import { formatDisplayDate } from 'src/app/domains/cartlist/iso-day';
import { GroupInvitationPreviewDto } from 'src/app/groupoverview/model/group-invitation-preview-dto';
import { confirmedStartFor, joinButtonLabel, previewStartInfo, startLineLabel } from './join-start';

describe('join-start (DIV-135)', () => {
  const TODAY = '2026-12-14';
  const preview = (overrides: Partial<GroupInvitationPreviewDto> = {}): GroupInvitationPreviewDto => ({
    groupName: 'WG', ownerName: 'Anna', currencyCode: 'EUR', memberCount: 3, expiresAt: '2026-12-21T10:00:00Z',
    alreadyMember: false, ...overrides,
  });
  const firstJoin = () => preview({ costShareStart: TODAY, confirmationRequired: false, startResult: 'JOIN_DATE' });
  const fixed = (day: string) => preview({ costShareStart: day, confirmationRequired: true, startResult: 'FIXED_DATE' });
  const conflict = (overrides: Partial<GroupInvitationPreviewDto> = {}) => preview({
    costShareStart: TODAY, confirmationRequired: true, startResult: 'CONFLICT_EARLIER_MEMBERSHIP',
    requestedCostShareStart: '2026-10-01', previousMembershipEnd: '2026-11-30', ...overrides,
  });

  describe('previewStartInfo', () => {
    it('Erstbeitritt ab Beitritt: Beginn heute, nicht rückwirkend', () => {
      expect(previewStartInfo(firstJoin(), TODAY)).toEqual({ kind: 'join_date', start: TODAY, retroactive: false, onToday: true });
    });

    it('fester Tag in der Vergangenheit (Erstbeitritt oder Wiedereintritt): rückwirkend', () => {
      expect(previewStartInfo(fixed('2026-10-01'), TODAY)).toEqual({ kind: 'fixed', start: '2026-10-01', retroactive: true, onToday: false });
    });

    it('fester Tag heute: nicht rückwirkend', () => {
      expect(previewStartInfo(fixed(TODAY), TODAY)).toEqual({ kind: 'fixed', start: TODAY, retroactive: false, onToday: true });
    });

    it('Konflikt mit früherer Mitgliedschaft: Beginn heute, Grund mit beiden Tagen', () => {
      expect(previewStartInfo(conflict(), TODAY)).toEqual({
        kind: 'conflict', start: TODAY, retroactive: false, onToday: true, requested: '2026-10-01', previousEnd: '2026-11-30',
      });
    });

    it('Konflikt mit unlesbaren Grund-Tagen: Tage null, Beginn bleibt', () => {
      const info = previewStartInfo(conflict({ requestedCostShareStart: null, previousMembershipEnd: '2026-02-31' }), TODAY);
      expect(info).toEqual({ kind: 'conflict', start: TODAY, retroactive: false, onToday: true, requested: null, previousEnd: null });
    });

    // D5: bereits Mitglied ohne Beginn (Backend liefert keinen)
    it('bereits Mitglied → none', () => {
      expect(previewStartInfo(preview({ alreadyMember: true, costShareStart: null, startResult: null }), TODAY)).toEqual({ kind: 'none' });
    });

    it('alte Antwort ohne die neuen Felder (Backend vor DIV-134) → none', () => {
      expect(previewStartInfo(preview(), TODAY)).toEqual({ kind: 'none' });
    });

    it('unlesbarer Beginn oder unbekanntes Ergebnis → none', () => {
      expect(previewStartInfo(fixed('01.10.2026'), TODAY)).toEqual({ kind: 'none' });
      expect(previewStartInfo(preview({ costShareStart: TODAY, startResult: 'OTHER' as never }), TODAY)).toEqual({ kind: 'none' });
    });

    // Codex-Implementierungsreview F-002: Server- und Geräte-UTC-Tag weichen ab (z. B. Geräteuhr geht am Tageswechsel nach)
    it('ab Beitritt mit anderem Server-Tag als dem Tag der Geräteuhr: nicht „heute“, nicht rückwirkend (Review 4 F-001)', () => {
      const joinOn = (day: string) => preview({ costShareStart: day, confirmationRequired: false, startResult: 'JOIN_DATE' });
      expect(previewStartInfo(joinOn('2026-12-15'), TODAY)).toEqual({ kind: 'join_date', start: '2026-12-15', retroactive: false, onToday: false });
      expect(previewStartInfo(joinOn('2026-12-13'), TODAY)).toEqual({ kind: 'join_date', start: '2026-12-13', retroactive: false, onToday: false });
    });

    it('fester Tag oder Konflikt-Alternative nach dem Tag der Geräteuhr: weder rückwirkend noch „heute“', () => {
      expect(previewStartInfo(fixed('2026-12-15'), TODAY)).toEqual({ kind: 'fixed', start: '2026-12-15', retroactive: false, onToday: false });
      expect(previewStartInfo(conflict({ costShareStart: '2026-12-15' }), TODAY)).toEqual(jasmine.objectContaining({
        kind: 'conflict', start: '2026-12-15', retroactive: false, onToday: false,
      }));
    });

    it('UTC-Tag als Grenze: derselbe feste Tag ist vor bzw. nach UTC-Mitternacht unterschiedlich rückwirkend', () => {
      expect(previewStartInfo(fixed('2026-12-13'), '2026-12-13')).toEqual({ kind: 'fixed', start: '2026-12-13', retroactive: false, onToday: true });
      expect(previewStartInfo(fixed('2026-12-13'), '2026-12-14')).toEqual({ kind: 'fixed', start: '2026-12-13', retroactive: true, onToday: false });
    });
  });

  describe('confirmedStartFor', () => {
    it('fester Tag und Konflikt: genau der angezeigte Beginn', () => {
      expect(confirmedStartFor(fixed('2026-10-01'))).toBe('2026-10-01');
      expect(confirmedStartFor(conflict())).toBe(TODAY);
    });

    it('ohne Bestätigungspflicht, bereits Mitglied oder alte Antwort → undefined', () => {
      expect(confirmedStartFor(firstJoin())).toBeUndefined();
      expect(confirmedStartFor(preview({ alreadyMember: true, confirmationRequired: true, costShareStart: TODAY }))).toBeUndefined();
      expect(confirmedStartFor(preview())).toBeUndefined();
    });

    it('Bestätigung verlangt, aber Beginn unlesbar → undefined (das Backend antwortet dann mit 409)', () => {
      expect(confirmedStartFor(preview({ confirmationRequired: true, costShareStart: null }))).toBeUndefined();
    });
  });

  describe('startLineLabel', () => {
    const line = (dto: GroupInvitationPreviewDto) => startLineLabel(previewStartInfo(dto, TODAY), formatDisplayDate);

    it('rückwirkender fester Tag: „ab dd.MM.yyyy“', () => {
      expect(line(fixed('2026-10-01'))).toEqual({ key: 'groups.join.start_from', params: { date: '01.10.2026' } });
    });

    it('ab Beitritt, fester Tag heute, Konflikt: „ab heute (Datum)“', () => {
      const todayLine = { key: 'groups.join.start_today', params: { date: '14.12.2026' } };
      expect(line(firstJoin())).toEqual(todayLine);
      expect(line(fixed(TODAY))).toEqual(todayLine);
      expect(line(conflict())).toEqual(todayLine);
    });

    it('Beginn nach dem Tag der Geräteuhr (F-002): Datum statt „heute“', () => {
      const laterLine = { key: 'groups.join.start_from', params: { date: '15.12.2026' } };
      expect(line(preview({ costShareStart: '2026-12-15', confirmationRequired: false, startResult: 'JOIN_DATE' }))).toEqual(laterLine);
      expect(line(fixed('2026-12-15'))).toEqual(laterLine);
      expect(line(conflict({ costShareStart: '2026-12-15' }))).toEqual(laterLine);
    });

    it('ohne anzeigbaren Beginn (bereits Mitglied, alte Antwort) → null', () => {
      expect(line(preview({ alreadyMember: true }))).toBeNull();
      expect(line(preview())).toBeNull();
    });
  });

  describe('joinButtonLabel', () => {
    const label = (dto: GroupInvitationPreviewDto) => joinButtonLabel(previewStartInfo(dto, TODAY), formatDisplayDate);

    it('rückwirkender fester Tag: „Ab dd.MM.yyyy beitreten“', () => {
      expect(label(fixed('2026-10-01'))).toEqual({ key: 'groups.join.btn_join_from', params: { date: '01.10.2026' } });
    });

    it('fester Tag heute und Konflikt-Alternative: „Ab heute beitreten“', () => {
      expect(label(fixed(TODAY))).toEqual({ key: 'groups.join.btn_join_today' });
      expect(label(conflict())).toEqual({ key: 'groups.join.btn_join_today' });
    });

    it('Beginn nach dem Tag der Geräteuhr (F-002): der Button nennt das gesendete Datum, nicht „heute“', () => {
      const later = { key: 'groups.join.btn_join_from', params: { date: '15.12.2026' } };
      expect(label(fixed('2026-12-15'))).toEqual(later);
      expect(label(conflict({ costShareStart: '2026-12-15' }))).toEqual(later);
    });

    it('ohne Bestätigungspflicht unverändert „Beitreten“', () => {
      expect(label(firstJoin())).toEqual({ key: 'groups.join.btn_join' });
      expect(label(preview())).toEqual({ key: 'groups.join.btn_join' });
    });
  });
});
