/*
 * Schließ-Rollen des Beitritts-Sheets (DIV-127). Eigene Datei, damit Sheet und Opener sie ohne Zirkelimport teilen.
 */

/**
 * Kontext verloren (Logout, Nutzerwechsel, keine Gruppen mehr): Das Sheet schließt mit dieser Rolle, und `canDismiss`
 * lässt sie **auch während eines laufenden Beitritts** durch (Muster `GROUP_GONE_ROLE`; Ionic prüft `canDismiss` auch
 * beim programmatischen dismiss()).
 */
export const JOIN_CONTEXT_LOST_ROLE = 'context-lost';

/** Beitritt erfolgreich; `saving` ist vor dem Schließen schon zurückgesetzt. */
export const JOIN_SUCCESS_ROLE = 'joined';
