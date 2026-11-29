import { HttpErrorResponse } from '@angular/common/http';
import { TimeoutError } from 'rxjs';
import { aShoppingItem, aShoppingList } from 'src/testing/test-data';
import { ShoppinglistDto } from './model/shoppinglist-dto';
import { findItem, isTransientError, setCompleted, withCompletions } from './shoppinglist-completion';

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

  describe('withCompletions', () => {
    it('setzt den Status je ID als neue Objekte, übrige Einträge und Listen bleiben dieselben Objekte', () => {
      const result = withCompletions(lists, new Map([[11, true], [21, false]]));

      expect(result[0].shoppingItems[0]).toEqual({ ...lists[0].shoppingItems[0], completed: true });
      expect(result[0].shoppingItems[1]).toBe(lists[0].shoppingItems[1]);
      expect(result[1].shoppingItems[0].completed).toBeFalse();
      expect(lists[0].shoppingItems[0].completed).withContext('nicht mutiert').toBeFalse();
    });

    it('nur unbekannte IDs oder unveränderter Status: dasselbe Array; unveränderte Listen bleiben dieselben Objekte', () => {
      expect(withCompletions(lists, new Map())).toBe(lists);
      expect(withCompletions(lists, new Map([[99, true], [21, true]]))).toBe(lists);
      expect(withCompletions(lists, new Map([[11, true]]))[1]).toBe(lists[1]);
    });
  });

  describe('findItem', () => {
    it('findet den Eintrag in jeder Liste, sonst undefined', () => {
      expect(findItem(lists, 21)).toBe(lists[1].shoppingItems[0]);
      expect(findItem(lists, 99)).toBeUndefined();
    });
  });

  describe('isTransientError', () => {
    const httpError = (status: number, error: unknown = null) => new HttpErrorResponse({ status, error });

    it('Timeout, kein Netz, 401, 408, 429 und 5xx sind vorübergehend', () => {
      expect(isTransientError(new TimeoutError())).toBeTrue();
      expect(isTransientError(httpError(0, new ProgressEvent('error')))).toBeTrue();
      for (const status of [401, 408, 429, 500, 502, 503]) {
        expect(isTransientError(httpError(status))).withContext(`Status ${status}`).toBeTrue();
      }
    });

    it('übrige 4xx sind dauerhaft', () => {
      for (const status of [400, 403, 404, 409]) {
        expect(isTransientError(httpError(status))).withContext(`Status ${status}`).toBeFalse();
      }
    });

    it('Fehler ohne Status gelten als dauerhaft', () => {
      expect(isTransientError(new Error('kaputt'))).toBeFalse();
      expect(isTransientError(new ProgressEvent('error'))).toBeFalse();
      expect(isTransientError(null)).toBeFalse();
      expect(isTransientError(undefined)).toBeFalse();
    });
  });
});
