import { isValidIsoDay } from 'src/app/domains/cartlist/iso-day';
import { GroupInvitationPreviewDto } from 'src/app/groupoverview/model/group-invitation-preview-dto';

/**
 * Beginn der Kostenbeteiligung, wie die Vorschau ihn zeigt (DIV-135, E8/E20). Alle Tage sind ISO-Tage `YYYY-MM-DD`, nie
 * über `Date`. `retroactive`: Beginn liegt vor dem UTC-Tag der Geräteuhr – dann der generische Hinweis auf bestehende
 * Ausgaben (ohne Finanzdaten).
 * - `none`: kein Beginn anzeigbar (bereits Mitglied, D5; Backend vor DIV-134; unlesbare Antwort) – Beitritt wie bisher,
 * - `join_date`: ab Beitritt (heute),
 * - `fixed`: fester Tag der Einladung,
 * - `conflict`: der Tag der Einladung liegt vor dem Ende der letzten Mitgliedschaft → nur ab heute; `requested` und
 *   `previousEnd` für die Begründung (`null`, wenn das Backend sie nicht lesbar liefert).
 */
export type PreviewStartInfo =
  | { kind: 'none' }
  | { kind: 'join_date'; start: string; retroactive: false }
  | { kind: 'fixed'; start: string; retroactive: boolean }
  | { kind: 'conflict'; start: string; retroactive: boolean; requested: string | null; previousEnd: string | null };

/** i18n-Key mit Parametern (Beginn-Zeile, Beitrittsbutton). */
export interface I18nLabel {
  key: string;
  params?: { date: string };
}

/** Anzeige-Info zum Beginn aus der Vorschau; `today` ist der UTC-Tag der Geräteuhr (`utcToday()`). */
export function previewStartInfo(preview: GroupInvitationPreviewDto, today: string): PreviewStartInfo {
  const start = preview.costShareStart;
  if (preview.alreadyMember || !isValidIsoDay(start)) return { kind: 'none' };
  switch (preview.startResult) {
    case 'JOIN_DATE':
      return { kind: 'join_date', start, retroactive: false };
    case 'FIXED_DATE':
      return { kind: 'fixed', start, retroactive: start < today };
    case 'CONFLICT_EARLIER_MEMBERSHIP':
      return {
        kind: 'conflict',
        start,
        retroactive: start < today,
        requested: isValidIsoDay(preview.requestedCostShareStart) ? preview.requestedCostShareStart : null,
        previousEnd: isValidIsoDay(preview.previousMembershipEnd) ? preview.previousMembershipEnd : null,
      };
    default:
      return { kind: 'none' };
  }
}

/**
 * Wert für `confirmedCostShareStart` beim Beitritt: genau der angezeigte Beginn, nur wenn die Vorschau eine Bestätigung
 * verlangt (fester Tag oder Konflikt). Sonst `undefined` – der Request bleibt `{ code }`.
 */
export function confirmedStartFor(preview: GroupInvitationPreviewDto): string | undefined {
  if (preview.alreadyMember || preview.confirmationRequired !== true) return undefined;
  return isValidIsoDay(preview.costShareStart) ? preview.costShareStart : undefined;
}

/**
 * Zeile „Kostenbeteiligung ab …“ der Vorschau: ein rückwirkender fester Tag als Datum, sonst (ab Beitritt, fester Tag
 * heute, Konflikt-Alternative) „ab heute (Datum)“. `null` ohne anzeigbaren Beginn (z. B. bereits Mitglied, D5).
 */
export function startLineLabel(info: PreviewStartInfo, displayDate: (isoDay: string) => string): I18nLabel | null {
  if (info.kind === 'none') return null;
  const params = { date: displayDate(info.start) };
  return info.retroactive ? { key: 'groups.join.start_from', params } : { key: 'groups.join.start_today', params };
}

/**
 * Text des Beitrittsbuttons: benennt bei einer Bestätigung den bestätigten Beginn – „Ab 01.10.2026 beitreten“ für einen
 * rückwirkenden festen Tag, „Ab heute beitreten“ für einen festen Tag heute und die Konflikt-Alternative. Ohne
 * Bestätigungspflicht unverändert „Beitreten“. `date` ist bereits im Anzeigeformat.
 */
export function joinButtonLabel(info: PreviewStartInfo, displayDate: (isoDay: string) => string): I18nLabel {
  if (info.kind === 'fixed' && info.retroactive) {
    return { key: 'groups.join.btn_join_from', params: { date: displayDate(info.start) } };
  }
  if (info.kind === 'fixed' || info.kind === 'conflict') return { key: 'groups.join.btn_join_today' };
  return { key: 'groups.join.btn_join' };
}
