/**
 * Aktive Einladung einer Gruppe für den Admin (DIV-125/126). Vertrag zu `dto/GroupInvitationDto.java`: Code im
 * Anzeigeformat `XXXX-XXXX`, Erstellungs- und Ablaufzeitpunkt als ISO-8601-Instant (UTC) – Zeitpunkte, keine
 * Kalendertage.
 */
export interface GroupInvitationDto {
  code: string;
  createdAt: string;
  expiresAt: string;
}
