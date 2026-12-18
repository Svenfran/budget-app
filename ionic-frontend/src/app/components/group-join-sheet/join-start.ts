import { isValidIsoDay } from 'src/app/domains/cartlist/iso-day';
import { GroupInvitationPreviewDto } from 'src/app/groupoverview/model/group-invitation-preview-dto';

/**
 * Beginn der Kostenbeteiligung, wie die Vorschau ihn zeigt (DIV-135, E8/E20). Alle Tage sind ISO-Tage `YYYY-MM-DD`, nie
 * über `Date`. `retroactive`: Beginn liegt vor dem UTC-Tag der Geräteuhr – dann der generische Hinweis auf bestehende
 * Ausgaben (ohne Finanzdaten). `onToday`: Beginn ist genau dieser Tag – nur dann heißt er „heute“; jeder andere Tag
 * (auch ein späterer, z. B. bei abweichender Geräteuhr am Tageswechsel) wird als Datum genannt (Codex-Review F-002).
 * - `none`: kein Beginn anzeigbar (bereits Mitglied, D5; Backend vor DIV-134; unlesbare Antwort) – Beitritt wie bisher,
 * - `join_date`: ab Beitritt (heute),
 * - `fixed`: fester Tag der Einladung,
 * - `conflict`: der Tag der Einladung liegt vor dem Ende der letzten Mitgliedschaft → nur ab heute; `requested` und
 *   `previousEnd` für die Begründung (`null`, wenn das Backend sie nicht lesbar liefert).
 */
export type PreviewStartInfo =
  | { kind: 'none' }
  | { kind: 'join_date'; start: string; retroactive: false; onToday: boolean }
  | { kind: 'fixed'; start: string; retroactive: boolean; onToday: boolean }
  | { kind: 'conflict'; start: string; retroactive: boolean; onToday: boolean; requested: string | null;
      previousEnd: string | null };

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
      return { kind: 'join_date', start, retroactive: false, onToday: start === today };
    case 'FIXED_DATE':
      return { kind: 'fixed', start, retroactive: start < today, onToday: start === today };
    case 'CONFLICT_EARLIER_MEMBERSHIP':
      return {
        kind: 'conflict',
        start,
        retroactive: start < today,
        onToday: start === today,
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
 * Zeile „Kostenbeteiligung ab …“ der Vorschau: „ab heute (Datum)“ für ab Beitritt und einen Beginn genau heute (fester
 * Tag, Konflikt-Alternative; auch ab Beitritt nur, wenn der Server-Tag dem Gerätetag entspricht – Codex-Review 4 F-001),
 * sonst das Datum. `null` ohne anzeigbaren Beginn (z. B. bereits Mitglied, D5).
 */
export function startLineLabel(info: PreviewStartInfo, displayDate: (isoDay: string) => string): I18nLabel | null {
  if (info.kind === 'none') return null;
  const params = { date: displayDate(info.start) };
  return info.onToday ? { key: 'groups.join.start_today', params } : { key: 'groups.join.start_from', params };
}

/**
 * Text des Beitrittsbuttons: benennt bei einer Bestätigung den bestätigten Beginn – „Ab heute beitreten“ für einen Beginn
 * genau heute (fester Tag, Konflikt-Alternative), sonst „Ab 01.10.2026 beitreten“ (rückwirkend oder bei abweichender
 * Geräteuhr auch ein späterer Tag). Ohne
 * Bestätigungspflicht unverändert „Beitreten“. `date` ist bereits im Anzeigeformat.
 */
export function joinButtonLabel(info: PreviewStartInfo, displayDate: (isoDay: string) => string): I18nLabel {
  if (info.kind === 'fixed' || info.kind === 'conflict') {
    return info.onToday
      ? { key: 'groups.join.btn_join_today' }
      : { key: 'groups.join.btn_join_from', params: { date: displayDate(info.start) } };
  }
  return { key: 'groups.join.btn_join' };
}
