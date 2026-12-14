/**
 * Optionen für Ladefunktionen, die der stille Resync nach Reconnect/App-Resume nutzt (DIV-36).
 * Ohne Optionen verhalten sich die Ladefunktionen wie bisher; Ausnahme ist die Sitzungsprüfung (siehe `isCurrent`).
 */
export interface LoadOptions {
  /**
   * Kein Leeren und kein Platzhalter bei Fehlern (alter Stand bleibt, nur `console.warn`). Nicht jede Ladefunktion
   * unterstützt es (z. B. `getGroupMembershipHistoryForGroupAndUser` ignoriert es) – siehe Doku der Funktion.
   */
  silent?: boolean;
  /**
   * Wird beim Eintreffen der Antwort geprüft; `false` = überholt (Nutzer oder Gruppe gewechselt), Antwort verwerfen.
   * Ohne Angabe prüfen `getGroupsForSideNav`/`getGroupsForOverview` (DIV-58) sowie `getGroupMembers`/
   * `getGroupMembershipHistoryForGroupAndUser` (DIV-60) die Anmelde-Sitzung beim Start des Requests.
   */
  isCurrent?: () => boolean;
  /**
   * Nur `getGroupMembers` (DIV-135): Antwort verwerfen (kein `set`, Promise `false`), wenn sich `groupMembers()` seit dem
   * Start des Requests geändert hat (Live-Event, Owner-Wechsel, eigene Mitgliederaktion) – ein älterer Serverstand soll
   * den neueren lokalen Stand nicht überschreiben. Verglichen wird die Referenz; alle Updates erzeugen neue Objekte.
   */
  discardIfChanged?: boolean;
  /**
   * Nur `getGroupMembers`, nur still (DIV-135, Resync der Liste der aktiven Gruppe): schließt `discardIfChanged` ein und
   * löst bei einer fachlichen Änderung (`membershipStartsChanged`) einmal `triggerUpdate()` aus, solange die Gruppe aktiv
   * ist. Übernommene Antwort: Vergleich mit dem Stand direkt vor dem Überschreiben. Verworfene Antwort (Liste inzwischen
   * geändert): nicht übernehmen, aber Vergleich mit dem Stand beim Request-Start – die Änderung soll nicht verloren gehen.
   */
  detectMembershipChange?: boolean;
}
