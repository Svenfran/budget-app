import { aShoppingItem, aShoppingList } from 'src/testing/test-data';
import { ShoppinglistDto } from './model/shoppinglist-dto';
import { findItem, setCompleted } from './shoppinglist-completion';

describe('shoppinglist-completion', () => {
  let lists: ShoppinglistDto[];

  beforeEach(() => {
    lists = [
      aShoppingList({ id: 1, shoppingItems: [aShoppingItem({ id: 11, completed: false }), aShoppingItem({ id: 12 })] }),
      aShoppingList({ id: 2, shoppingItems: [aShoppingItem({ id: 21, completed: true })] }),
    ];
  });

  describe('setCompleted', () => {
    it('setzt den Status als neues Objekt, ohne Listen oder Einträge zu verändern', () => {
      const original = lists[0].shoppingItems[0];

      const result = setCompleted(lists, 11, true);

      expect(result).not.toBe(lists);
      expect(result[0].shoppingItems[0]).toEqual({ ...original, completed: true });
      expect(original.completed).withContext('altes Objekt unverändert').toBeFalse();
      expect(lists[0].shoppingItems[0]).toBe(original);
      expect(result[0].shoppingItems[1]).withContext('andere Einträge bleiben dieselben Objekte').toBe(lists[0].shoppingItems[1]);
      expect(result[1]).withContext('andere Listen bleiben dieselben Objekte').toBe(lists[1]);
    });

    it('nimmt einen Haken zurück', () => {
      expect(setCompleted(lists, 21, false)[1].shoppingItems[0].completed).toBeFalse();
    });

    it('unbekannter Eintrag oder unveränderter Status: dasselbe Array', () => {
      expect(setCompleted(lists, 99, true)).toBe(lists);
      expect(setCompleted(lists, 21, true)).toBe(lists);
    });
  });

  describe('findItem', () => {
    it('findet den Eintrag in jeder Liste, sonst undefined', () => {
      expect(findItem(lists, 21)).toBe(lists[1].shoppingItems[0]);
      expect(findItem(lists, 99)).toBeUndefined();
    });
  });
});
