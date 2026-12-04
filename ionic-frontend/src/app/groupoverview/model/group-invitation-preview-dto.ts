/**
 * Vorschau einer Gruppe vor dem Beitritt per Einladungscode (DIV-125/127). Vertrag zu
 * `dto/GroupInvitationPreviewDto.java`: nur die Angaben für die Entscheidung – keine IDs, keine E-Mail, keine
 * Finanzdaten. `memberCount` zählt Owner und aktuelle Mitglieder; `alreadyMember` ist für Owner und Mitglieder `true`.
 * `expiresAt` (ISO-8601-Instant, UTC) zeigt die App in V1 nicht an.
 */
export interface GroupInvitationPreviewDto {
  groupName: string;
  ownerName: string;
  currencyCode: string;
  memberCount: number;
  expiresAt: string;
  alreadyMember: boolean;
}
