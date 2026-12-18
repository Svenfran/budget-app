/**
 * Aktive Einladung einer Gruppe für den Admin (DIV-125/126). Vertrag zu `dto/GroupInvitationDto.java`: Code im
 * Anzeigeformat `XXXX-XXXX`, Erstellungs- und Ablaufzeitpunkt als ISO-8601-Instant (UTC) – Zeitpunkte, keine
 * Kalendertage.
 */
export interface GroupInvitationDto {
  code: string;
  createdAt: string;
  expiresAt: string;
  /**
   * Fester Beginn der Kostenbeteiligung als ISO-Tag `YYYY-MM-DD` (DIV-134/135); `null` = ab Beitritt. Fehlt bei einem
   * Backend vor DIV-134 – dann gilt der Code ebenfalls ab Beitritt.
   */
  costShareStart?: string | null;
}

/** Beteiligungsmodus beim Erstellen einer Einladung (Backend `CostShareMode`, DIV-134). */
export type CostShareMode = 'JOIN_DATE' | 'GROUP_START' | 'CUSTOM';

/**
 * Body von `POST /api/groups/{groupId}/invitation` (Backend `CreateGroupInvitationDto`, DIV-134). `costShareStart` nur bei
 * `CUSTOM`, unverändert als ISO-Tag; `replaceExisting` nur nach ausdrücklicher Bestätigung des Owners.
 */
export interface CreateInvitationRequest {
  costShareMode: CostShareMode;
  costShareStart?: string;
  replaceExisting?: true;
}

/**
 * Einstellung des aktiven Codes aus einem 409 `INVITATION_SETTINGS_CONFLICT` (DIV-135, F-003): `known` nur bei gültigen
 * Details (`costShareStart` vorhanden, `null` oder echter Kalendertag). Unbekannt heißt nie „ab Beitritt“.
 */
export type ActiveCostShare = { known: true; costShareStart: string | null } | { known: false };
