// Anzeigezustand der Tab-Seiten (DIV-115): reine Funktion, ohne Angular-Abhängigkeiten testbar.

/**
 * - `loading`: ein seiteninitiierter Ladevorgang läuft (Spinner)
 * - `content`: es gibt sichtbare Einträge
 * - `no-results`: Einträge vorhanden, aber ein Filter blendet alle aus
 * - `empty`: der Serverstand ist geladen und tatsächlich leer (Empty State)
 * - `error`: keine Einträge und der Serverstand wurde nie erfolgreich geladen (Fehler + „Erneut versuchen“)
 */
export type TabViewState = 'loading' | 'error' | 'empty' | 'no-results' | 'content';

export interface TabViewInput {
  /** seiteninitiierter Ladevorgang läuft */
  loading: boolean;
  /** der vollständige Serverstand des aktuellen Kontexts (Gruppe + Sitzung) wurde mindestens einmal geladen */
  confirmed: boolean;
  /** alle Einträge (ungefiltert) */
  total: number;
  /** angezeigte Einträge (nach Filter) */
  visible: number;
}

/**
 * Reihenfolge: Laden vor allem; vorhandene Einträge vor Bestätigung/Fehler (z. B. Einkaufslisten behalten bei einem
 * Fehler ihren Stand, DIV-84); „leer“ nur bei bestätigtem Serverstand, sonst Fehler.
 */
export function tabViewState({ loading, confirmed, total, visible }: TabViewInput): TabViewState {
  if (loading) return 'loading';
  if (total > 0) return visible > 0 ? 'content' : 'no-results';
  return confirmed ? 'empty' : 'error';
}
