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

/** Der Eintrag mit `itemId` in irgendeiner Liste, sonst `undefined`. */
export function findItem(lists: ShoppinglistDto[], itemId: number): ShoppingitemDto | undefined {
  for (const list of lists) {
    const item = list.shoppingItems.find(other => other.id === itemId);
    if (item) return item;
  }
  return undefined;
}
