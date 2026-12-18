/**
 * Ergebnis der Beginn-Ermittlung in der Vorschau (Backend `InvitationStartResult`, DIV-134): ab Beitritt, fester Tag der
 * Einladung, oder Konflikt mit einer früheren Mitgliedschaft (dann nur „ab heute“ möglich).
 */
export type InvitationStartResult = 'JOIN_DATE' | 'FIXED_DATE' | 'CONFLICT_EARLIER_MEMBERSHIP';

/**
 * Vorschau einer Gruppe vor dem Beitritt per Einladungscode (DIV-125/127). Vertrag zu
 * `dto/GroupInvitationPreviewDto.java`: nur die Angaben für die Entscheidung – keine IDs, keine E-Mail, keine
 * Finanzdaten. `memberCount` zählt Owner und aktuelle Mitglieder; `alreadyMember` ist für Owner und Mitglieder `true`.
 * `expiresAt` (ISO-8601-Instant, UTC) zeigt die App in V1 nicht an.
 *
 * DIV-134/135: Die Beginn-Felder fehlen bei einem Backend vor DIV-134 (dann normaler Beitritt ohne Beginn) und sind für
 * bereits aktive Mitglieder `null`. Alle Tage sind ISO-Tage `YYYY-MM-DD`.
 */
export interface GroupInvitationPreviewDto {
  groupName: string;
  ownerName: string;
  currencyCode: string;
  memberCount: number;
  expiresAt: string;
  alreadyMember: boolean;
  /** Effektiver Beginn der Kostenbeteiligung für den Beitretenden. */
  costShareStart?: string | null;
  /** `true`: der Beitritt muss `costShareStart` als `confirmedCostShareStart` bestätigen. */
  confirmationRequired?: boolean;
  startResult?: InvitationStartResult | null;
  /** Beginn laut Einladung (bei Konflikt der nicht mögliche Tag). */
  requestedCostShareStart?: string | null;
  /** Ende der letzten Mitgliedschaft in der Gruppe (Konfliktgrund). */
  previousMembershipEnd?: string | null;
}
