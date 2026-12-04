/*
 * Anwendungsfälle der Ersteinrichtung (DIV-114). Sie sind nur Vorschläge für den Gruppennamen: Es entsteht immer eine
 * normale Gruppe, kein technischer Gruppentyp.
 */

export type UseCaseKey = 'own' | 'household' | 'travel';

export interface UseCase {
  key: UseCaseKey;
  icon: string;
}

export const USE_CASES: readonly UseCase[] = [
  { key: 'own', icon: 'wallet-outline' },
  { key: 'household', icon: 'home-outline' },
  { key: 'travel', icon: 'airplane-outline' },
];

/**
 * Vierte Option der Ersteinrichtung (DIV-128): einer bestehenden Gruppe per Einladungscode beitreten. Kein
 * Anwendungsfall (schlägt keinen Namen vor); Icon wie im Beitritts-Sheet.
 */
export const JOIN_OPTION = {
  key: 'join',
  icon: 'enter-outline',
  title: 'onboarding.start.join.title',
  description: 'onboarding.start.join.description',
} as const;

/** Auswahl in der Ersteinrichtung: ein Anwendungsfall oder „Gruppe beitreten“. */
export type OnboardingOption = UseCaseKey | typeof JOIN_OPTION.key;

/** Vorausgewählt (E3): Haushalt. */
export const DEFAULT_USE_CASE: UseCaseKey = 'household';

/** i18n-Schlüssel eines Anwendungsfalls: Titel, Beschreibung oder vorgeschlagener Gruppenname. */
export function useCaseText(key: UseCaseKey, field: 'title' | 'description' | 'default_name'): string {
  return `onboarding.start.use_cases.${key}.${field}`;
}

/**
 * Gruppenname nach einem Kartenwechsel: Der neue Vorschlag ersetzt den Namen nur, wenn das Feld leer ist oder noch den
 * Vorschlag der vorherigen Karte enthält (Leerzeichen am Rand zählen nicht). Einen selbst eingegebenen Namen behält es.
 */
export function nameAfterSelection(currentName: string, previousSuggestion: string, nextSuggestion: string): string {
  const current = currentName.trim();
  return current === '' || current === previousSuggestion.trim() ? nextSuggestion : currentName;
}
