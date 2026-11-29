import { TimeoutError } from 'rxjs';
import { ShoppinglistDto } from './model/shoppinglist-dto';
import { ShoppingitemDto } from './model/shoppingitem-dto';

/*
 * Abhaken von Einträgen (DIV-84): pure Funktionen für den optimistischen Status. Übergangslösung bis zur Queue der
 * Offline-Story (OL-9), die diese Logik ersetzt.
 */

/**
 * Setzt den Erledigt-Status eines Eintrags als neues Objekt in einem neuen Array; die übergebenen Listen und Einträge
 * werden nicht verändert. Fehlt der Eintrag oder hat er den Status schon, kommt dasselbe Array zurück.
 */
export function setCompleted(lists: ShoppinglistDto[], itemId: number, completed: boolean): ShoppinglistDto[] {
  const item = findItem(lists, itemId);
  if (!item || item.completed === completed) return lists;
  return lists.map(list =>
    list.shoppingItems.includes(item)
      ? { ...list, shoppingItems: list.shoppingItems.map(other => other === item ? { ...item, completed } : other) }
      : list
  );
}

/**
 * Setzt den Erledigt-Status je Eintrag-ID aus `completions` (z. B. Wünsche ausstehender Haken oder protokollierte
 * Server-Meldungen) als neue Objekte; nicht enthaltene Einträge und Listen bleiben dieselben Objekte. Ändert sich
 * nichts, kommt dasselbe Array zurück.
 */
export function withCompletions(lists: ShoppinglistDto[], completions: ReadonlyMap<number, boolean>): ShoppinglistDto[] {
  if (completions.size === 0) return lists;
  let changed = false;
  const result = lists.map(list => {
    let listChanged = false;
    const items = list.shoppingItems.map(item => {
      const completed = completions.get(item.id);
      if (completed === undefined || completed === item.completed) return item;
      listChanged = true;
      return { ...item, completed };
    });
    if (!listChanged) return list;
    changed = true;
    return { ...list, shoppingItems: items };
  });
  return changed ? result : lists;
}

/** Der Eintrag mit `itemId` in irgendeiner Liste, sonst `undefined`. */
export function findItem(lists: ShoppinglistDto[], itemId: number): ShoppingitemDto | undefined {
  for (const list of lists) {
    const item = list.shoppingItems.find(other => other.id === itemId);
    if (item) return item;
  }
  return undefined;
}

/**
 * Vorübergehender Fehler beim Abhaken (DIV-84, ÜA-1): kein Netz bzw. keine Antwort (Status 0, Timeout), 401 (nur
 * innerhalb derselben Sitzung relevant, das Ende der Sitzung verwirft den Haken ohnehin), 408, 429 und 5xx. Der Haken
 * bleibt dann stehen und wird nachgesendet; alle übrigen Fehler sind dauerhaft.
 */
export function isTransientError(err: unknown): boolean {
  if (err instanceof TimeoutError) return true;
  const status = (err as { status?: unknown } | null)?.status;
  if (typeof status !== 'number') return false;
  return status === 0 || status === 401 || status === 408 || status === 429 || status >= 500;
}
