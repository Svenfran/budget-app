import { SpendingsOverviewDto } from './model/spendings-overview-dto';
import { SpendingsOverviewYearlyDto } from './model/spendings-overview-yearly-dto';
import { overviewViewState } from './overview-view-state';

describe('overviewViewState (DIV-115)', () => {
  const total = { sumTotalYear: 0, spendingsTotalUser: [] };
  const yearlyWith = (years: number[]): SpendingsOverviewYearlyDto => ({
    year: 0, availableYears: years, spendingsTotalYear: total,
    spendingsPerYear: years.map(year => ({ year, sumTotalYear: 10, spendingsYearlyUser: [] })),
  });
  const monthlyWith = (months: number[], availableYears: number[]): SpendingsOverviewDto => ({
    year: 2025, availableYears, spendingsTotalYear: total,
    spendingsPerMonth: months.map(month => ({ month, monthName: '', sumTotalMonth: 10, spendingsMonthlyUser: [] })),
  });
  const leereGruppe = { yearly: yearlyWith([]), monthly: monthlyWith([], []) };
  const mitAusgaben = { yearly: yearlyWith([2025]), monthly: monthlyWith([6], [2025]) };

  it('Laden hat in beiden Segmenten Vorrang', () => {
    expect(overviewViewState({ segment: 'year', loading: true, ...leereGruppe })).toBe('loading');
    expect(overviewViewState({ segment: 'month', loading: true, yearly: null, monthly: null })).toBe('loading');
  });

  it('Gruppe mit Ausgaben → Inhalt in beiden Segmenten', () => {
    expect(overviewViewState({ segment: 'year', loading: false, ...mitAusgaben })).toBe('content');
    expect(overviewViewState({ segment: 'month', loading: false, ...mitAusgaben })).toBe('content');
  });

  it('leere Gruppe (erfolgreich geladen) → Empty State in beiden Segmenten', () => {
    expect(overviewViewState({ segment: 'year', loading: false, ...leereGruppe })).toBe('empty');
    expect(overviewViewState({ segment: 'month', loading: false, ...leereGruppe })).toBe('empty');
  });

  it('Monat leer, Gruppe hat Ausgaben in anderen Jahren → bisheriger Monatstext, kein Empty State', () => {
    const monthly = monthlyWith([], [2023, 2024]);
    expect(overviewViewState({ segment: 'month', loading: false, yearly: yearlyWith([2023, 2024]), monthly }))
      .toBe('no-period-data');
  });

  it('beide Anfragen fehlgeschlagen → Fehler in beiden Segmenten', () => {
    expect(overviewViewState({ segment: 'year', loading: false, yearly: null, monthly: null })).toBe('error');
    expect(overviewViewState({ segment: 'month', loading: false, yearly: null, monthly: null })).toBe('error');
  });

  it('Teilfehler: nur das Segment der fehlgeschlagenen Anfrage zeigt den Fehler', () => {
    // Jahr ok, Monat fehlgeschlagen
    expect(overviewViewState({ segment: 'year', loading: false, yearly: mitAusgaben.yearly, monthly: null })).toBe('content');
    expect(overviewViewState({ segment: 'month', loading: false, yearly: mitAusgaben.yearly, monthly: null })).toBe('error');
    // Jahr fehlgeschlagen, Monat ok
    expect(overviewViewState({ segment: 'year', loading: false, yearly: null, monthly: mitAusgaben.monthly })).toBe('error');
    expect(overviewViewState({ segment: 'month', loading: false, yearly: null, monthly: mitAusgaben.monthly })).toBe('content');
    // leere Gruppe, aber Monatsanfrage fehlgeschlagen: nie als leer im Monatssegment
    expect(overviewViewState({ segment: 'month', loading: false, yearly: leereGruppe.yearly, monthly: null })).toBe('error');
    expect(overviewViewState({ segment: 'year', loading: false, yearly: leereGruppe.yearly, monthly: null })).toBe('empty');
  });

  it('widersprüchliche Antworten (Ausgabe zwischen den Requests angelegt): jedes Segment zeigt seine Antwort', () => {
    const input = { loading: false, yearly: yearlyWith([]), monthly: monthlyWith([6], [2025]) };
    expect(overviewViewState({ segment: 'year', ...input })).toBe('empty');
    expect(overviewViewState({ segment: 'month', ...input })).toBe('content');
  });
});
