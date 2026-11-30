// Anzeigezustand der Übersicht (DIV-115): reine Funktion nach der Zustandstabelle des Plans, ohne Angular testbar.
import { SpendingsOverviewDto } from './model/spendings-overview-dto';
import { SpendingsOverviewYearlyDto } from './model/spendings-overview-yearly-dto';

/**
 * - `loading`: der aktuelle Ladezyklus (Jahres- und Monatsanfrage) läuft noch
 * - `content`: das aktive Segment hat Einträge
 * - `empty`: die Gruppe hat überhaupt keine Ausgaben (Empty State)
 * - `no-period-data`: Monatssegment – die Gruppe hat Ausgaben, aber nicht im gewählten Jahr (bisheriger Hinweistext)
 * - `error`: die Anfrage des aktiven Segments ist fehlgeschlagen (Signal `null`) – Fehler + „Erneut versuchen“
 */
export type OverviewViewState = 'loading' | 'content' | 'empty' | 'no-period-data' | 'error';

export interface OverviewViewInput {
  segment: 'year' | 'month';
  loading: boolean;
  /** Jahresübersicht; `null` nach Fehler (die Seite setzt sie beim Laden auf `null`) */
  yearly: SpendingsOverviewYearlyDto | null;
  /** Monatsübersicht des gewählten Jahres; `null` nach Fehler */
  monthly: SpendingsOverviewDto | null;
}

/**
 * Jedes Segment wird für sich bewertet, Inhalt des aktiven Segments hat Vorrang. Ein Teilfehler zeigt sich nur im
 * Segment der fehlgeschlagenen Anfrage; widersprüchliche Antworten (eine Ausgabe entstand zwischen den beiden Requests)
 * zeigen je Segment die eigene Antwort.
 */
export function overviewViewState({ segment, loading, yearly, monthly }: OverviewViewInput): OverviewViewState {
  if (loading) return 'loading';
  if (segment === 'year') {
    if (yearly === null) return 'error';
    return (yearly.spendingsPerYear?.length ?? 0) > 0 ? 'content' : 'empty';
  }
  if (monthly === null) return 'error';
  if ((monthly.spendingsPerMonth?.length ?? 0) > 0) return 'content';
  return (monthly.availableYears?.length ?? 0) === 0 ? 'empty' : 'no-period-data';
}
