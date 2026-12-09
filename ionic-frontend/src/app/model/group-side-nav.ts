export interface GroupSideNav {
    id: number,
    name: string,
    dateCreated: Date,
    /** Gruppenwährung (ISO 4217, DIV-77). */
    currencyCode: string,
    /** Fachlicher Gruppenbeginn `"YYYY-MM-DD"` (DIV-132/133); als Kalendertag behandeln, nie über `Date`. */
    startDate?: string,
}
