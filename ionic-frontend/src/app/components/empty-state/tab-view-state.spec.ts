import { tabViewState } from './tab-view-state';

describe('tabViewState (DIV-115)', () => {
  it('Laden hat Vorrang vor allem anderen', () => {
    expect(tabViewState({ loading: true, confirmed: false, total: 0, visible: 0 })).toBe('loading');
    expect(tabViewState({ loading: true, confirmed: true, total: 0, visible: 0 })).toBe('loading');
    expect(tabViewState({ loading: true, confirmed: true, total: 3, visible: 3 })).toBe('loading');
  });

  it('sichtbare Einträge → Inhalt', () => {
    expect(tabViewState({ loading: false, confirmed: true, total: 3, visible: 2 })).toBe('content');
  });

  it('Einträge vorhanden, Filter blendet alle aus → keine Treffer statt Empty State', () => {
    expect(tabViewState({ loading: false, confirmed: true, total: 3, visible: 0 })).toBe('no-results');
  });

  it('Daten haben Vorrang vor fehlender Bestätigung (Stand nach einem Fehler behalten, DIV-84)', () => {
    expect(tabViewState({ loading: false, confirmed: false, total: 2, visible: 2 })).toBe('content');
    expect(tabViewState({ loading: false, confirmed: false, total: 2, visible: 0 })).toBe('no-results');
  });

  it('bestätigt und leer → Empty State', () => {
    expect(tabViewState({ loading: false, confirmed: true, total: 0, visible: 0 })).toBe('empty');
  });

  it('nicht bestätigt und leer → Fehler, nie Empty State', () => {
    expect(tabViewState({ loading: false, confirmed: false, total: 0, visible: 0 })).toBe('error');
  });
});
