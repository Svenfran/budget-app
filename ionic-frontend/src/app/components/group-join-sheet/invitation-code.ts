/**
 * Einladungscodes in der App (DIV-127): dieselben Regeln wie `GroupInvitationCodes.normalize` im Backend (DIV-125), damit
 * ein formal ungültiger Code gar nicht erst gesendet wird – jeder Request zählt für das Rate-Limit.
 *
 * - Alphabet: 31 Zeichen ohne die verwechselbaren `0 O 1 I L`.
 * - Normalisierung: Großschreibung, Whitespace (auch Unicode-Leerzeichen), Bindestrich, Unicode-Dashes (U+2010–U+2015)
 *   und Minus (U+2212) entfernen – überall, nicht nur zwischen den Blöcken; danach genau 8 Zeichen des Alphabets.
 */
export const INVITATION_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const INVITATION_CODE_LENGTH = 8;

/**
 * Whitespace, Bindestrich, Unicode-Dashes, Minus. JavaScripts `\s` umfasst alle Unicode-Leerzeichen (`\p{Z}` des
 * Backends, inkl. geschütztem Leerzeichen) und zusätzlich das BOM; gesendet wird ohnehin der normalisierte Code.
 */
const SEPARATORS = /[\s\-‐-―−]/g;
const WELL_FORMED = new RegExp(`^[${INVITATION_CODE_ALPHABET}]{${INVITATION_CODE_LENGTH}}$`);

/** Normalisierter Code (8 Zeichen ohne Trennstrich) oder `null`, wenn die Eingabe danach kein gültiger Code ist. */
export function normalizeInvitationCode(input: string | null | undefined): string | null {
  if (input == null) return null;
  const normalized = input.toUpperCase().replace(SEPARATORS, '');
  return WELL_FORMED.test(normalized) ? normalized : null;
}

/** Anzeigeformat `XXXX-XXXX` eines normalisierten Codes. */
export function formatInvitationCode(normalized: string): string {
  const half = INVITATION_CODE_LENGTH / 2;
  return `${normalized.slice(0, half)}-${normalized.slice(half)}`;
}
