/**
 * Antwort auf den Beitritt per Einladungscode (`POST /api/invitations/accept`, DIV-125/127). Vertrag zu
 * `dto/GroupSideNavDto.java` mit dem Owner als `dto/UserDto.java` (`userEmail` ist hier leer und wird nicht
 * modelliert). `GroupService.addJoinedGroup` bildet daraus die Gruppe der Seitenleiste und den vorläufigen
 * Eintrag der Übersicht (mit Owner).
 */
export interface JoinedGroupDto {
  id: number;
  name: string;
  dateCreated: Date;
  /** Gruppenwährung (ISO 4217); fehlt sie, gilt EUR. */
  currencyCode?: string;
  /** Fachlicher Gruppenbeginn `"YYYY-MM-DD"` (DIV-132/133). */
  startDate?: string;
  userDto: {
    id: number;
    userName: string;
  };
}
