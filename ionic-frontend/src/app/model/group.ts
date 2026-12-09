export interface Group {
    id: number,
    name: string,
    dateCreated: Date,
    flag?: string,
    /**
     * Gruppenwährung (ISO 4217, DIV-77). Optional, weil eine vor DIV-77 gespeicherte aktive Gruppe (`ACTIVE_GROUP`)
     * keine hat; gelesen wird sie über `GroupService.activeCurrency` (Rückfall EUR).
     */
    currencyCode?: string,
    /**
     * Fachlicher Gruppenbeginn als Kalendertag `"YYYY-MM-DD"` (DIV-132/133). Optional: fehlt bei einer vor DIV-133 gespeicherten
     * aktiven Gruppe und bei einem Backend vor DIV-132. Nie über `new Date()`/`moment()` umwandeln (Tagesverschiebung).
     */
    startDate?: string,
    /**
     * Nur Request (`PUT /api/groups/update`, DIV-77): ausdrückliche Bestätigung eines Währungswechsels bei vorhandenen
     * Buchungen; ohne sie antwortet der Server bei Buchungen mit 409.
     */
    confirmCurrencyChange?: boolean,
}

/**
 * Request „Gruppe anlegen“ (`POST /api/groups/add`, DIV-133): ID und Gründungszeitpunkt vergibt der Server; `startDate`
 * nur bei ausdrücklich gewähltem früherem Beginn (`"YYYY-MM-DD"`), sonst bestimmt der Server den Tag.
 */
export interface NewGroupRequest {
    name: string,
    currencyCode: string,
    startDate?: string,
}
