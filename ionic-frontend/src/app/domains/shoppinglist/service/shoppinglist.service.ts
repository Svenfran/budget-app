import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { effect, Injectable, OnDestroy, signal, untracked, WritableSignal } from '@angular/core';
import { TranslateService } from '@ngx-translate/core';
import { Observable, timeout } from 'rxjs';
import { environment } from 'src/environments/environment';
import { AddEditShoppinglistDto } from '../model/add-edit-shoppinglist-dto';
import { ShoppinglistDto } from '../model/shoppinglist-dto';
import { AddEditShoppingItemDto } from '../model/add-edit-shopping-item-dto';
import { ShoppinglistOrderDto } from '../model/shoppinglist-order-dto';
import { ShoppingitemOrderDto } from '../model/shoppingitem-order-dto';
import { MoveShoppingItemDto } from '../model/move-shopping-item-dto';
import { ShoppingitemMovedDto } from '../model/shoppingitem-moved-dto';
import { ShoppingSuggestionsDto } from '../model/shopping-suggestions-dto';
import { AddShoppingItemsDto } from '../model/add-shopping-items-dto';
import { INIT_NUMBERS, INIT_VALUES } from 'src/app/constants/default-values';
import { Group } from 'src/app/model/group';
import { LoadOptions } from 'src/app/model/load-options';
import { AlertService } from 'src/app/service/alert.service';
import { GroupService } from 'src/app/service/group.service';
import { AppUpdateService } from 'src/app/service/app-update.service';
import {
  addItem, addList, deleteAllItems, deleteItem, deleteList, locateItem, moveItem, reorderItems, reorderLists, updateItem
} from '../shoppinglist-events';
import {
  accept, acceptFromLoad, begin, confirmAdded, emptyScope, finish, OrderScope, UNKNOWN_REVISION
} from '../shoppinglist-order';
import { findItem, isTransientError, setCompleted, withCompletions } from '../shoppinglist-completion';

/**
 * Eigenes Abhaken eines Eintrags, bis der Server es bestätigt hat (DIV-84). `completed` ist der Wunsch (letzter Tap),
 * `confirmed` der zuletzt bekannte Server-Stand (Rücksprungziel; fortgeschrieben aus Antworten, GETs und Events).
 * Name, Liste und Gruppe sind der Stand beim Antippen, Fallback, wenn der Eintrag beim Senden nicht mehr in den
 * angezeigten Listen steht. `failed`: der letzte Versuch scheiterte, der Wunsch wird nachgesendet.
 * `awaitingRefresh`: 404 für einen nicht angezeigten Eintrag (andere Gruppe aktiv); erst ein erfolgreicher GET seiner
 * Gruppe entscheidet, ob er nachgesendet (Eintrag vorhanden) oder verworfen wird (inzwischen gelöscht).
 * `rejected`: dauerhaft abgelehnt; Rücksprung und Verwerfen laufen über den Drag-Puffer, damit vorher eingegangene
 * Serverinformationen `confirmed` noch fortschreiben (Codex-Implementierungsreview F-001).
 */
interface PendingCompletion {
  completed: boolean;
  confirmed: boolean;
  name: string;
  shoppingListId: number;
  groupId: number;
  inFlight: boolean;
  failed: boolean;
  awaitingRefresh: boolean;
  rejected: boolean;
}

@Injectable({
  providedIn: 'root'
})
export class ShoppinglistService implements OnDestroy {

  private shoppingLists: WritableSignal<ShoppinglistDto[]> = signal<ShoppinglistDto[]>([]);
  /**
   * DIV-115: Die Listen des aktuellen Kontexts (aktive Gruppe + Anmelde-Sitzung) wurden mindestens einmal erfolgreich
   * geladen (auch still, z. B. Resync). Unterscheidet „tatsächlich leer“ (Empty State) von „nie geladen“ (Fehlerzustand).
   * Fehler, Mutationen und WebSocket-Events ändern es nicht; ein Kontextwechsel setzt es zurück.
   */
  public listsConfirmed = signal(false);
  private apiBaseUrl = environment.apiBaseUrl;
  private shoppingListsWithItemsUrl = `${this.apiBaseUrl}/api/groups/shopping-lists-with-items`;
  private addShoppingListUrl = `${this.apiBaseUrl}/api/groups/shopping-list/add`;
  private deleteShoppingListUrl = `${this.apiBaseUrl}/api/groups/shopping-list/delete`;
  private updateShoppingListUrl = `${this.apiBaseUrl}/api/groups/shopping-list/update`;
  private reorderShoppingListsUrl = `${this.apiBaseUrl}/api/groups/shopping-list/reorder`;

  private addItemToShoppingListUrl = `${this.apiBaseUrl}/api/groups/shopping-list/add-item`;
  private addItemsToShoppingListUrl = `${this.apiBaseUrl}/api/groups/shopping-list/add-items`;
  private suggestionsUrl = `${this.apiBaseUrl}/api/groups/shopping-list/suggestions`;
  private updateItemOfShoppingListUrl = `${this.apiBaseUrl}/api/groups/shopping-list/update-item`;
  private deleteItemFromShoppingListUrl = `${this.apiBaseUrl}/api/groups/shopping-list/delete-item`;
  private deleteAllItemsFromShoppingListUrl = `${this.apiBaseUrl}/api/groups/shopping-list/delete-all-items`;
  private clearItemsOfShoppingListUrl = `${this.apiBaseUrl}/api/groups/shopping-list/clear-items`;
  private reorderShoppingItemsUrl = `${this.apiBaseUrl}/api/groups/shopping-list/reorder-items`;
  private moveItemUrl = `${this.apiBaseUrl}/api/groups/shopping-list/move-item`;

  // Reihenfolge (DIV-1): bestätigter Stand und offene Requests je Bereich, siehe shoppinglist-order.ts
  private listScope: OrderScope = emptyScope(UNKNOWN_REVISION);
  private itemScopes = new Map<number, OrderScope>();
  /**
   * Kontext-Generation: steigt bei jedem Wechsel von aktiver Gruppe oder Anmelde-Sitzung (auch Logout ohne
   * anschließendes Laden). Asynchrone Callbacks, die in einer älteren Generation gestartet wurden, werden verworfen.
   */
  private generation = 0;
  private contextGroupId: number;
  private contextSession: number;
  /**
   * Während eines Drags (`holdUpdates`) werden asynchrone Änderungen der Listen zurückgestellt, damit die Indizes
   * des CDK zur dargestellten Datenbasis passen (Codex-Review F-002). Die eigene Aktion `move*` wirkt sofort.
   */
  private held = false;
  private deferredUpdates: { apply: () => void; generation: number }[] = [];
  /**
   * Verschieben zwischen Listen (DIV-2), Übergangstabelle M1–M11 im Plan. Höchstens ein offener eigener Move je
   * Eintrag; `conflict`: während des Requests kam ein fremdes `move-item` für ihn (die Antwort löst dann einen
   * Refetch aus statt eines lokalen Rücksprungs).
   */
  private pendingMoves = new Map<number, { sourceListId: number; targetListId: number; conflict: boolean }>();
  /**
   * Bestätigte Zuordnungswechsel und Status-Meldungen (DIV-84: eigene Abhak-Antwort, WebSocket `update-item`,
   * Umbenennen-Antwort), solange ein GET läuft: eine GET-Antwort mit älterem Stand bekommt sie nachgespielt. Beide
   * Logs nutzen dieselbe Sequenz `logSeq`; `openLoads` hält je laufendem GET (eindeutige `loadId`) ihren Stand beim Start.
   * Status-Meldungen bekommen ihre Sequenz beim Eingang, auch wenn ihre Verarbeitung während eines Drags zurückgestellt
   * wird (Codex-Implementierungsreview 3, F-001); im Log gilt daher je Eintrag die höchste Sequenz, nicht die Position.
   */
  private moveLog: { seq: number; itemId: number; sourceListId: number; targetListId: number }[] = [];
  private statusLog: { seq: number; itemId: number; completed: boolean }[] = [];
  /**
   * Bestätigte Listenanlagen und -löschungen (REST-Antwort oder WebSocket `add-list`/`delete-list`), solange ein GET
   * läuft: eine GET-Antwort mit älterem Stand bekommt sie nachgespielt, damit eine neue Liste nicht wieder verschwindet
   * bzw. eine gelöschte nicht zurückkehrt (DIV-115, Codex-Implementierungsreview F-001). Gleiche Sequenz `logSeq`.
   */
  private listLog: ({ seq: number; kind: 'add'; id: number; name: string } | { seq: number; kind: 'delete'; id: number })[] = [];
  private logSeq = 0;
  private openLoads = new Map<number, number>();
  private loadSeq = 0;
  /** Eigenes Abhaken je Eintrag-ID (DIV-84); überlebt Gruppenwechsel, nicht aber einen Sitzungswechsel. */
  private pendingCompletions = new Map<number, PendingCompletion>();
  /** IDs der gescheiterten, noch nicht bestätigten Haken (für den Indikator), auch solche mit `awaitingRefresh`. */
  private pendingIds = signal<ReadonlySet<number>>(new Set());
  public readonly pendingCompletionIds = this.pendingIds.asReadonly();
  /** Takt zum Nachsenden; läuft nur, solange mindestens ein Haken nachzusenden ist (ohne `awaitingRefresh`). */
  private retryTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private http: HttpClient,
    private groupService: GroupService,
    private alertService: AlertService,
    private translate: TranslateService,
    private appUpdate: AppUpdateService
  ) {
    this.contextGroupId = this.groupService.activeGroupId();
    this.contextSession = this.groupService.session();
    effect(() => {
      this.groupService.activeGroupId();
      this.groupService.session();
      untracked(() => this.syncContext());
    });
    // Sync-Sperre (DIV-153): Nachsende-Takt sofort beim Eintritt beenden, nicht erst beim nächsten Tick
    effect(() => {
      if (this.appUpdate.syncBlocked()) untracked(() => this.stopRetryTimer());
    });
  }

  public getShoppingLists() {
    return this.shoppingLists;
  }

  ngOnDestroy(): void {
    this.stopRetryTimer();
  }

  /** Drag-Start: asynchrone Änderungen der Listen bis `releaseUpdates` zurückstellen. */
  public holdUpdates(): void {
    this.syncContext();
    this.held = true;
  }

  /** Drop bzw. Drag-Ende: zurückgestellte Änderungen der aktuellen Kontext-Generation in Eingangsreihenfolge anwenden. */
  public releaseUpdates(): void {
    this.syncContext();
    this.held = false;
    const updates = this.deferredUpdates;
    this.deferredUpdates = [];
    updates.filter(update => update.generation === this.generation).forEach(update => update.apply());
  }

  /** Änderung der Listen sofort anwenden oder, während eines Drags, zurückstellen (auch für die WebSocket-Handler). */
  public applyOrDefer(apply: () => void): void {
    this.syncContext();
    if (!this.held) {
      apply();
      return;
    }
    this.deferredUpdates.push({ apply, generation: this.generation });
  }

  /**
   * Lädt die Listen der Gruppe. `onComplete(ok)` meldet nur das HTTP-Ergebnis (Erfolg `true`, Fehler `false`), auch für
   * stille und verworfene Anfragen (DIV-115); ob die Daten übernommen wurden, zeigt `listsConfirmed`.
   */
  getShoppingListsWithItems(group: Group, onComplete?: (ok: boolean) => void, options: LoadOptions = {}): void{
    if (group.flag?.includes(INIT_VALUES.DEFAULT)) {
      this.shoppingLists.set([]);
      onComplete?.(true);
      return;
    };

    const inContext = this.captureContext();
    const loadId = ++this.loadSeq;
    this.openLoads.set(loadId, this.logSeq);
    this.http
      .get<ShoppinglistDto[]>(`${this.shoppingListsWithItemsUrl}/${group.id}`)
      .subscribe({
        next: (result) => {
          // überholt (z. B. inzwischen andere Gruppe aktiv): die Listen der aktuellen Gruppe nicht überschreiben
          if (inContext() && options.isCurrent?.() !== false) {
            this.applyOrDefer(() => {
              const visible = this.shoppingLists();
              const startSeq = this.openLoads.get(loadId) ?? this.logSeq;
              // Inhalte: Antwort + seither bestätigte und offene Zuordnungswechsel + seither gemeldete Status
              // (= Serverstand); darüber die Wünsche ausstehender Haken (DIV-84). Reihenfolgen aus der rohen Antwort.
              // Listenanlagen/-löschungen seit dem Start zuerst, damit Moves in eine neue Liste greifen (DIV-115)
              const loaded = this.withLoggedStatus(
                this.withMoves(this.withListChanges(result || [], startSeq), startSeq), startSeq);
              this.acceptLoadedCompletions(group.id, loaded);
              this.shoppingLists.set(this.withWishes(loaded));
              this.acceptLoadedOrder(result || [], visible);
              // nachgespielte Anlagen fehlen in der Reihenfolge der älteren Antwort: wieder aufnehmen (idempotent)
              this.reconfirmLoggedAdds(startSeq);
              this.listsConfirmed.set(true);
              this.endLoad(loadId);
              // Netz ist da: ausstehende Haken mit den frisch geladenen Namen/Listen nachsenden (DIV-84)
              this.retryPendingCompletions();
            });
          } else {
            this.endLoad(loadId);
          }
          onComplete?.(true);
        },
        error: (err) => {
          this.endLoad(loadId);
          if (options.silent) {
            console.warn('Silent resync of shoppinglists failed:', err);
            onComplete?.(false);
            return;
          }
          // der bisherige Stand bleibt stehen (DIV-84, F-02); Listen einer anderen Gruppe leert schon syncContext
          console.error('Error fetching shoppinglists:', err);
          onComplete?.(false);
        },
      });
  }

  addShoppingList(newShoppingList: AddEditShoppinglistDto): void {
    const inContext = this.captureContext();
    this.http
      .post<AddEditShoppinglistDto>(this.addShoppingListUrl, newShoppingList)
      .subscribe({
        next: (result) => {
          if (!inContext()) return;
          const newList: ShoppinglistDto = {
              id: result.id!,
              name: result.name,
              shoppingItems: []
          }
          this.applyOrDefer(() => {
            this.shoppingLists.update(items => [...items, newList]);
            this.confirmListAdded(newList.id);
            this.logListChange({ kind: 'add', id: newList.id, name: newList.name });
          });
        },
        error: (err) => {
          console.error('Error adding shopping list:', err);
          this.alertService.showToast(this.translate.instant('alerts.shoppinglist.save.error'));
        },
    });
  }

  updateShoppingList(updateShoppingList: AddEditShoppinglistDto): void {
    this.http
      .put<AddEditShoppinglistDto>(this.updateShoppingListUrl, updateShoppingList)
      .subscribe({
        next: (result) => {
          this.applyOrDefer(() => this.shoppingLists.update(items => items.map(list =>
            list.id === result.id ? {...list, name: result.name} : list
          )));
        },
        error: (err) => {
          console.error("Error updating shopping list:", err);
          this.alertService.showToast(this.translate.instant('alerts.shoppinglist.save.error'));
        }
      })
  }

  deleteShoppingList(deleteShoppingList: AddEditShoppinglistDto): void {
    this.http
      .post<void>(this.deleteShoppingListUrl, deleteShoppingList)
      .subscribe({
        next: () => {
          this.applyOrDefer(() => {
            this.shoppingLists.update(items => items.filter(list =>
              list.id !== deleteShoppingList.id
            ));
            this.removeItemScope(deleteShoppingList.id!);
          });
        },
        error: (err) => {
          console.error('Error deleting shopping list:', err);
          this.alertService.showToast(this.translate.instant('alerts.shoppinglist.save.error'));
        }
      });
  }

  /**
   * Verschiebt eine Liste optimistisch an `toIndex` und speichert die Reihenfolge. Bei einem Fehler springt die
   * Anzeige auf die bestätigte Reihenfolge zurück (Toast, danach stiller Refetch).
   */
  moveShoppingList(group: Group, listId: number, toIndex: number): void {
    this.syncContext();
    const ids = moveId(this.shoppingLists().map(list => list.id), listId, toIndex);
    if (!ids) return;

    const inContext = this.captureContext();
    this.listScope = begin(withFallback(this.listScope, this.shoppingLists().map(list => list.id)));
    this.shoppingLists.update(lists => reorderLists(lists, ids));
    const body: ShoppinglistOrderDto = { groupId: group.id, revision: this.listScope.confirmed.revision, shoppingListIds: ids };
    this.http
      .put<ShoppinglistOrderDto>(this.reorderShoppingListsUrl, body)
      .subscribe({
        next: (result) => {
          if (!inContext()) return;
          this.applyOrDefer(() => {
            this.listScope = accept(this.listScope, result.revision, result.shoppingListIds);
            this.finishListMove(group, false);
          });
        },
        error: (err) => {
          if (!inContext()) return;
          console.error('Error reordering shopping lists:', err);
          this.alertService.showToast(this.translate.instant('alerts.shoppinglist.reorder.error'));
          this.applyOrDefer(() => this.finishListMove(group, true));
        }
      });
  }

  /** Bestätigte Listenreihenfolge (WebSocket `reorder-lists`): übernimmt sie, wenn sie neuer ist. */
  applyListOrder(data: ShoppinglistOrderDto): void {
    this.syncContext();
    this.listScope = accept(this.listScope, data.revision, data.shoppingListIds);
    this.reconcileLists();
  }

  /** WebSocket `add-list`: Liste anhängen (idempotent) und in die bestätigte Reihenfolge aufnehmen. */
  onListAdded(data: AddEditShoppinglistDto): void {
    this.syncContext();
    this.shoppingLists.update(lists => addList(lists, data));
    this.confirmListAdded(data.id!);
    this.logListChange({ kind: 'add', id: data.id!, name: data.name });
  }

  /** Nach dem Löschen einer Liste (REST oder WebSocket `delete-list`); laufende GETs spielen die Löschung nach. */
  removeItemScope(listId: number): void {
    this.syncContext();
    this.itemScopes.delete(listId);
    this.logListChange({ kind: 'delete', id: listId });
  }

  // SHOPPINGITEMS

  /**
   * 200 statt 201 (DIV-23): ein offener Eintrag gleichen Namens steht schon auf der Liste, die Antwort ist dieser
   * Eintrag. Hinweis per Toast; `appendItem` ist idempotent und ergänzt ihn nur, falls er lokal noch fehlt.
   * Ergebnis für den Aufrufer (DIV-84, Eingabefeld): `true` nach erfolgreicher Antwort – auch wenn sie wegen eines
   * Kontextwechsels verworfen oder während eines Drags zurückgestellt wird –, `false` nach einem Fehler.
   */
  addItemToShoppingList(newShoppingItem: AddEditShoppingItemDto): Promise<boolean> {
    const inContext = this.captureContext();
    return new Promise(resolve => {
      this.http
        .post<AddEditShoppingItemDto>(this.addItemToShoppingListUrl, newShoppingItem, { observe: 'response' })
        .subscribe({
          next: (response) => {
            resolve(true);
            if (!inContext()) return;
            const result = response.body!;
            if (response.status === 200) {
              this.alertService.showToast(this.translate.instant('alerts.shoppinglist.item.duplicate', { itemName: result.name }));
            }
            this.applyOrDefer(() => this.appendItem(result));
          },
          error: (err) => {
            console.error("Error adding shopping item:", err);
            this.alertService.showToast(this.translate.instant('alerts.shoppinglist.save.error'));
            resolve(false);
          }
        });
    });
  }

    /** Einkaufsvorschläge einer Liste (DIV-23); transiente Dialogdaten, kein State. */
    getSuggestions(groupId: number, shoppingListId: number): Observable<ShoppingSuggestionsDto> {
      return this.http.get<ShoppingSuggestionsDto>(`${this.suggestionsUrl}/${groupId}/${shoppingListId}`);
    }

    /**
     * Kontext beim Öffnen des Vorschlagsdialogs (DIV-23): gültig, solange Gruppe und Anmelde-Sitzung gleich sind und
     * die Liste noch existiert. Ein veralteter Dialog zeigt nichts mehr an und sendet nichts.
     */
    captureSuggestionContext(shoppingListId: number): () => boolean {
      const inContext = this.captureContext();
      return () => inContext() && this.shoppingLists().some(list => list.id === shoppingListId);
    }

    /**
     * Mehrere Einträge anlegen (DIV-23); die Antwort enthält nur die angelegten, übersprungene Namen fehlen.
     * Ergebnis für den Aufrufer (DIV-69, Vorschlags-Sheet): `true` nach erfolgreicher Antwort – auch wenn sie wegen
     * eines Kontextwechsels verworfen oder während eines Drags zurückgestellt wird –, `false` nach einem Fehler.
     */
    addItemsToShoppingList(dto: AddShoppingItemsDto): Promise<boolean> {
      const inContext = this.captureContext();
      return new Promise(resolve => {
        this.http
          .post<AddEditShoppingItemDto[]>(this.addItemsToShoppingListUrl, dto)
          .subscribe({
            next: (result) => {
              if (inContext()) this.applyOrDefer(() => result.forEach(item => this.appendItem(item)));
              resolve(true);
            },
            error: (err) => {
              console.error("Error adding shopping items:", err);
              this.alertService.showToast(this.translate.instant('alerts.shoppinglist.save.error'));
              resolve(false);
            }
          });
      });
    }

    /** Eintrag umbenennen; Abhaken läuft über `setItemCompleted`. */
    updateItemOfShoppingList(updateShoppingItem: AddEditShoppingItemDto): void {
      this.http
        .put<AddEditShoppingItemDto>(this.updateItemOfShoppingListUrl, updateShoppingItem)
        .subscribe({
          next: (result) => {
            const seq = this.nextLogSeq();
            this.applyOrDefer(() => this.applyServerItem(result, seq));
          },
          error: (err) => {
            console.error("Error updating shopping item:", err);
            this.alertService.showToast(this.translate.instant('alerts.shoppinglist.save.error'));
          }
        })
    }

  /**
   * Abhaken bzw. Reaktivieren (DIV-84, F-03): der Status wird sofort im State gesetzt (neues Objekt, keine Mutation)
   * und gespeichert. Je Eintrag läuft höchstens ein Request; weitere Taps ändern nur den Wunsch, der nach der Antwort
   * nachgesendet wird. Bei einem vorübergehenden Fehler (z. B. kein Netz) bleibt der Haken stehen und wird nachgesendet,
   * bei einem dauerhaften springt der Eintrag auf den letzten bestätigten Stand zurück (Toast).
   */
  setItemCompleted(listId: number, itemId: number, completed: boolean): void {
    this.syncContext();
    const item = findItem(this.shoppingLists(), itemId);
    if (!item) return;
    const pending = this.pendingCompletions.get(itemId);
    if (pending) {
      pending.completed = completed;
      pending.awaitingRefresh = false; // wieder angezeigt, also wieder sendbar
      pending.rejected = false; // neuer Versuch statt des zurückgestellten Rücksprungs
    } else {
      this.pendingCompletions.set(itemId, {
        completed, confirmed: item.completed, name: item.name, shoppingListId: listId,
        groupId: this.groupService.activeGroupId(), inFlight: false, failed: false, awaitingRefresh: false,
        rejected: false,
      });
    }
    this.shoppingLists.update(lists => setCompleted(lists, itemId, completed));
    if (!this.pendingCompletions.get(itemId)!.inFlight) this.sendCompletion(itemId);
  }

  /**
   * Gescheiterte Haken erneut senden (DIV-84, ÜA-1), außer es läuft für sie schon ein Request oder sie warten auf das
   * Laden ihrer Gruppe. Auslöser: Takt, erfolgreicher GET, erfolgreiches Abhaken sowie Reconnect und Resume
   * (`AppComponent`). Während der Sync-Sperre (DIV-153) wird nichts gesendet und der Takt angehalten; die Haken bleiben
   * stehen und werden nach der Aufhebung nachgesendet (`AppComponent` ruft diese Methode dann auf).
   */
  retryPendingCompletions(): void {
    this.syncContext();
    if (this.appUpdate.syncBlocked()) {
      this.stopRetryTimer();
      return;
    }
    for (const [itemId, pending] of this.pendingCompletions) {
      if (pending.failed && !pending.inFlight && !pending.awaitingRefresh) this.sendCompletion(itemId);
    }
  }

  /**
   * WebSocket `update-item` eines anderen Mitglieds (DIV-84): Serverstand übernehmen, eigene Wünsche bleiben sichtbar.
   * Der Page-Handler ruft dies direkt auf: die Sequenz gilt ab Eingang, die Verarbeitung läuft über den Drag-Puffer.
   */
  onItemUpdated(data: AddEditShoppingItemDto): void {
    this.syncContext();
    const seq = this.nextLogSeq();
    this.applyOrDefer(() => this.applyServerItem(data, seq));
  }

    deleteItemFromShoppingList(deleteShoppingItem: AddEditShoppingItemDto): void {
      this.http
        .post<void>(this.deleteItemFromShoppingListUrl, deleteShoppingItem)
        .subscribe({
          next: () => {
            this.applyOrDefer(() => this.shoppingLists.update(lists => deleteItem(lists, deleteShoppingItem)));
          },
          error: (err) => {
            console.error("Error deleting shopping item:", err);
            this.alertService.showToast(this.translate.instant('alerts.shoppinglist.save.error'));
          }
        })
    }

    /** „Erledigte löschen“: der Server löscht nur die als erledigt gesendeten Einträge. */
    deleteAllCompletedShoppingItems(deleteShoppingItems: AddEditShoppingItemDto[]): void {
      this.deleteShoppingItems(this.deleteAllItemsFromShoppingListUrl, deleteShoppingItems);
    }

    /** „Alle Einträge löschen“: der Server löscht alle gesendeten Einträge, offene wie erledigte; die Liste bleibt. */
    deleteAllShoppingItems(deleteShoppingItems: AddEditShoppingItemDto[]): void {
      this.deleteShoppingItems(this.clearItemsOfShoppingListUrl, deleteShoppingItems);
    }

    /** Gemeinsamer Löschpfad: nach Erfolg nur die gesendeten Einträge entfernen, bei Fehler State unverändert + Toast. */
    private deleteShoppingItems(url: string, deleteShoppingItems: AddEditShoppingItemDto[]): void {
      this.http
        .post<void>(url, deleteShoppingItems)
        .subscribe({
          next: () => {
            this.applyOrDefer(() => this.shoppingLists.update(lists => deleteAllItems(lists, deleteShoppingItems)));
          },
          error: (err) => {
            console.error("Error deleting shopping items:", err);
            this.alertService.showToast(this.translate.instant('alerts.shoppinglist.save.error'));
          }
        })
    }

  /** Wie `moveShoppingList`, für einen Eintrag innerhalb seiner Liste. */
  moveShoppingItem(group: Group, listId: number, itemId: number, toIndex: number): void {
    this.syncContext();
    const list = this.shoppingLists().find(l => l.id === listId);
    if (!list) return;
    const currentIds = list.shoppingItems.map(item => item.id);
    const ids = moveId(currentIds, itemId, toIndex);
    if (!ids) return;

    const inContext = this.captureContext();
    const scope = begin(withFallback(this.itemScopes.get(listId) ?? emptyScope(UNKNOWN_REVISION), currentIds));
    this.itemScopes.set(listId, scope);
    this.shoppingLists.update(lists => reorderItems(lists, listId, ids));
    const body: ShoppingitemOrderDto = {
      groupId: group.id, shoppingListId: listId, revision: scope.confirmed.revision, shoppingItemIds: ids
    };
    this.http
      .put<ShoppingitemOrderDto>(this.reorderShoppingItemsUrl, body)
      .subscribe({
        next: (result) => {
          if (!inContext()) return;
          this.applyOrDefer(() => {
            const current = this.itemScopes.get(listId);
            if (current) this.itemScopes.set(listId, accept(current, result.revision, result.shoppingItemIds));
            this.finishItemMove(group, listId, false);
          });
        },
        error: (err) => {
          if (!inContext()) return;
          console.error('Error reordering shopping items:', err);
          this.alertService.showToast(this.translate.instant('alerts.shoppinglist.reorder.error'));
          this.applyOrDefer(() => this.finishItemMove(group, listId, true));
        }
      });
  }

  /** Bestätigte Reihenfolge der Einträge einer Liste (WebSocket `reorder-items`), auch für eine noch unbekannte Liste. */
  applyItemOrder(data: ShoppingitemOrderDto): void {
    this.syncContext();
    const scope = this.itemScopes.get(data.shoppingListId) ?? emptyScope(UNKNOWN_REVISION);
    this.itemScopes.set(data.shoppingListId, accept(scope, data.revision, data.shoppingItemIds));
    this.reconcileItems(data.shoppingListId);
  }

  /**
   * Verschiebt einen Eintrag optimistisch in eine andere Liste an `toIndex` (M1). Verworfen, wenn für ihn schon ein
   * Move offen ist, Quelle = Ziel, er nicht in der Quelle steht oder das Ziel fehlt. Bei einem Fehler springt er
   * zurück (Toast, danach stiller Refetch).
   */
  moveShoppingItemToList(group: Group, itemId: number, sourceListId: number, targetListId: number, toIndex: number): void {
    this.syncContext();
    if (this.pendingMoves.has(itemId) || sourceListId === targetListId) return;
    const source = this.shoppingLists().find(list => list.id === sourceListId);
    const target = this.shoppingLists().find(list => list.id === targetListId);
    if (!source || !target || !source.shoppingItems.some(item => item.id === itemId)) return;
    const sourceIds = source.shoppingItems.map(item => item.id);
    const targetIds = target.shoppingItems.map(item => item.id);
    const ids = [...targetIds];
    ids.splice(Math.max(0, Math.min(toIndex, ids.length)), 0, itemId);

    const inContext = this.captureContext();
    this.beginItemScope(sourceListId, sourceIds);
    this.beginItemScope(targetListId, targetIds);
    this.pendingMoves.set(itemId, { sourceListId, targetListId, conflict: false });
    this.shoppingLists.update(lists => reorderItems(moveItem(lists, itemId, sourceListId, targetListId), targetListId, ids));
    const body: MoveShoppingItemDto = {
      groupId: group.id, shoppingItemId: itemId, sourceShoppingListId: sourceListId, targetShoppingListId: targetListId,
      targetShoppingItemIds: ids
    };
    this.http
      .put<ShoppingitemMovedDto>(this.moveItemUrl, body)
      .subscribe({
        next: (result) => {
          if (!inContext()) return;
          this.applyOrDefer(() => this.finishMove(group, itemId, result));
        },
        error: (err) => {
          if (!inContext()) return;
          console.error('Error moving shopping item:', err);
          this.alertService.showToast(this.translate.instant('alerts.shoppinglist.move.error'));
          this.applyOrDefer(() => this.finishMove(group, itemId, null));
        }
      });
  }

  /** Eigener Move des Eintrags noch offen (die Page sperrt ihn so lange gegen erneutes Ziehen). */
  isMovePending(itemId: number): boolean {
    return this.pendingMoves.has(itemId);
  }

  /**
   * WebSocket `move-item` (M4–M7): beide Reihenfolgen übernehmen, wenn neuer; die Zuordnung nur ändern, wenn der
   * lokale Stand zum Event passt, sonst still neu laden. Der Eintrag wird nie aus dem Event erzeugt.
   */
  applyItemMove(data: ShoppingitemMovedDto): void {
    this.syncContext();
    const itemId = data.shoppingItemId;
    const sourceListId = data.source.shoppingListId;
    const targetListId = data.target.shoppingListId;
    // überholt (M5b): das Ziel ist mindestens so neu bestätigt wie das Event und enthält den Eintrag nicht
    const confirmedTarget = this.itemScopes.get(targetListId)?.confirmed;
    const overtaken = !!confirmedTarget && confirmedTarget.revision >= data.target.revision
      && !confirmedTarget.ids.includes(itemId);
    for (const order of [data.source, data.target]) {
      const scope = this.itemScopes.get(order.shoppingListId) ?? emptyScope(UNKNOWN_REVISION);
      this.itemScopes.set(order.shoppingListId, accept(scope, order.revision, order.shoppingItemIds));
    }

    let refetch = false;
    const pending = this.pendingMoves.get(itemId);
    if (pending) {
      this.pendingMoves.set(itemId, { ...pending, conflict: true });
    } else {
      const location = locateItem(this.shoppingLists(), itemId);
      const targetExists = this.shoppingLists().some(list => list.id === targetListId);
      if (location === sourceListId && targetExists) {
        if (!overtaken) {
          this.shoppingLists.update(lists => moveItem(lists, itemId, sourceListId, targetListId));
          this.logMove(itemId, sourceListId, targetListId);
        }
      } else if (location === targetListId) {
        this.logMove(itemId, sourceListId, targetListId);
      } else {
        refetch = true;
      }
    }
    this.reconcileItems(sourceListId);
    this.reconcileItems(targetListId);
    if (refetch) this.getShoppingListsWithItems(this.groupService.activeGroup(), undefined, { silent: true });
  }

  /** WebSocket `add-item`: Eintrag anhängen (idempotent) und in die bestätigte Reihenfolge aufnehmen. */
  onItemAdded(data: AddEditShoppingItemDto): void {
    this.syncContext();
    this.appendItem(data);
  }

  // Abhaken: Hilfsmethoden (DIV-84)

  /**
   * Sendet den aktuellen Wunsch. Name und Liste kommen aus den angezeigten Listen (z. B. inzwischen umbenannt oder
   * verschoben), sonst aus dem Stand beim Antippen. Eine Antwort, deren Eintrag inzwischen verworfen ist
   * (Sitzungswechsel), ändert nichts mehr.
   */
  private sendCompletion(itemId: number): void {
    const pending = this.pendingCompletions.get(itemId);
    if (!pending) return;
    // Sync-Sperre (DIV-153): zentraler Sendepunkt aller Pfade (Abhaken, Takt, GET-Erfolg, Folge-Request). Kein Request,
    // der Haken bleibt als ausstehend stehen (Wunsch und Serverstand unverändert) und wird nach der Aufhebung nachgesendet.
    if (this.appUpdate.syncBlocked()) {
      pending.failed = true;
      this.updateRetryState();
      return;
    }
    const lists = this.shoppingLists();
    const body: AddEditShoppingItemDto = {
      id: itemId,
      name: findItem(lists, itemId)?.name ?? pending.name,
      completed: pending.completed,
      shoppingListId: locateItem(lists, itemId) ?? pending.shoppingListId,
      groupId: pending.groupId,
    };
    pending.inFlight = true;
    const isCurrent = () => {
      this.syncContext();
      return this.pendingCompletions.get(itemId) === pending;
    };
    this.http
      .put<AddEditShoppingItemDto>(this.updateItemOfShoppingListUrl, body)
      // ohne Antwort (Funkloch) nicht auf den Browser-Timeout warten; gilt als vorübergehender Fehler (F-002)
      .pipe(timeout(INIT_NUMBERS.SHOPPING_COMPLETION_TIMEOUT_MS))
      .subscribe({
        next: (result) => {
          pending.inFlight = false;
          if (isCurrent()) this.completionSaved(itemId, pending, result);
        },
        error: (err) => {
          pending.inFlight = false;
          if (isCurrent()) this.completionFailed(itemId, pending, err);
        },
      });
  }

  /**
   * Erfolg: weiterer Tap während des Requests → nachsenden, sonst Eintrag aus der Antwort übernehmen. Danach die
   * übrigen ausstehenden Haken nachsenden (Netz ist offensichtlich da). Transport (Folge-Request, Abschluss) sofort;
   * der bestätigte Serverstand (Statuslog, `confirmed`, Anzeige) in Pufferreihenfolge wie WebSocket-Meldungen und
   * GET-Antworten, damit eine während eines Drags zurückgestellte ältere Meldung ihn nicht überholt
   * (Codex-Implementierungsreview 2, F-001).
   */
  private completionSaved(itemId: number, pending: PendingCompletion, result: AddEditShoppingItemDto): void {
    const settled = pending.completed === result.completed;
    pending.failed = false;
    if (settled) {
      this.pendingCompletions.delete(itemId);
    } else {
      this.sendCompletion(itemId);
    }
    const seq = this.nextLogSeq();
    this.applyOrDefer(() => {
      this.logStatus(seq, itemId, result.completed);
      // auch ein inzwischen neu angelegter Haken desselben Eintrags, wie bei Live-Meldungen (Codex-Review 4, F-001)
      const current = this.pendingCompletions.get(itemId);
      if (current) current.confirmed = result.completed;
      if (settled) this.shoppingLists.update(lists => this.withWishes(updateItem(lists, result)));
    });
    this.updateRetryState();
    this.retryPendingCompletions();
  }

  /**
   * Vorübergehender Fehler: der Haken bleibt stehen und wird nachgesendet (kein Toast). Dauerhafter Fehler: Rücksprung
   * auf den letzten bekannten Serverstand und Toast, solange der Eintrag angezeigt wird. Ein 404 für einen nicht
   * angezeigten Eintrag (andere Gruppe aktiv) wartet auf das Laden seiner Gruppe (F-003), andere werden still verworfen.
   */
  private completionFailed(itemId: number, pending: PendingCompletion, err: unknown): void {
    if (isTransientError(err)) {
      console.warn('Saving completion of shopping item failed, will retry:', err);
      pending.failed = true;
      this.updateRetryState();
      return;
    }
    const visible = !!findItem(this.shoppingLists(), itemId);
    if (!visible && err instanceof HttpErrorResponse && err.status === 404) {
      console.warn('Saving completion of shopping item failed, waiting for its group to load:', err);
      pending.failed = true;
      pending.awaitingRefresh = true;
      this.updateRetryState();
      return;
    }
    console.error('Error saving completion of shopping item:', err);
    pending.failed = false;
    pending.rejected = true;
    this.updateRetryState();
    // in Pufferreihenfolge: während eines Drags zurückgestellte Serverinformationen schreiben `confirmed` vorher fort
    this.applyOrDefer(() => {
      if (this.pendingCompletions.get(itemId) !== pending || !pending.rejected) return; // inzwischen neu angetippt
      this.pendingCompletions.delete(itemId);
      if (!findItem(this.shoppingLists(), itemId)) return;
      this.alertService.showToast(this.translate.instant('alerts.shoppinglist.save.error'));
      this.shoppingLists.update(lists => setCompleted(lists, itemId, pending.confirmed));
    });
  }

  /**
   * Server-Stand eines Eintrags (WebSocket `update-item`, Umbenennen-Antwort): für laufende GETs protokollieren, den
   * Serverstand eines ausstehenden Hakens fortschreiben und übernehmen; der eigene Wunsch bleibt sichtbar (F-004).
   */
  private applyServerItem(data: AddEditShoppingItemDto, seq: number): void {
    this.logStatus(seq, data.id!, data.completed);
    const pending = this.pendingCompletions.get(data.id!);
    if (pending) pending.confirmed = data.completed;
    this.shoppingLists.update(lists => this.withWishes(updateItem(lists, data)));
  }

  /** Wünsche aller ausstehenden Haken über die Listen legen. */
  private withWishes(lists: ShoppinglistDto[]): ShoppinglistDto[] {
    const wishes = new Map<number, boolean>();
    for (const [itemId, pending] of this.pendingCompletions) wishes.set(itemId, pending.completed);
    return withCompletions(lists, wishes);
  }

  /**
   * GET-Erfolg der Gruppe `groupId` (Inhalte bereits mit Log, ohne Wünsche): Serverstand ausstehender Haken
   * fortschreiben; wartende Haken dieser Gruppe werden wieder sendbar (Eintrag vorhanden) oder still verworfen (F-003).
   */
  private acceptLoadedCompletions(groupId: number, loaded: ShoppinglistDto[]): void {
    for (const [itemId, pending] of this.pendingCompletions) {
      const item = findItem(loaded, itemId);
      if (item) {
        pending.confirmed = item.completed;
        pending.awaitingRefresh = false;
      } else if (pending.awaitingRefresh && pending.groupId === groupId) {
        this.pendingCompletions.delete(itemId);
      }
    }
    this.updateRetryState();
  }

  /** Indikator-IDs aktualisieren und den Takt starten bzw. stoppen, je nachdem, ob Haken nachzusenden sind. */
  private updateRetryState(): void {
    const failedIds = new Set<number>();
    let retryable = false;
    for (const [itemId, pending] of this.pendingCompletions) {
      if (!pending.failed) continue;
      failedIds.add(itemId);
      retryable ||= !pending.awaitingRefresh;
    }
    const current = this.pendingIds();
    if (failedIds.size !== current.size || [...failedIds].some(id => !current.has(id))) this.pendingIds.set(failedIds);
    if (!retryable) {
      this.stopRetryTimer();
    } else if (this.retryTimer === null && !this.appUpdate.syncBlocked()) {
      this.retryTimer = setInterval(() => this.retryPendingCompletions(), INIT_NUMBERS.SHOPPING_COMPLETION_RETRY_MS);
    }
  }

  private stopRetryTimer(): void {
    if (this.retryTimer === null) return;
    clearInterval(this.retryTimer);
    this.retryTimer = null;
  }

  // Reihenfolge: Hilfsmethoden

  /**
   * Gruppe oder Sitzung gewechselt: Generation erhöhen, den gesamten Order-Zustand verwerfen und die Listen leeren –
   * Listen der alten Gruppe bzw. Sitzung werden in der neuen nie angezeigt, auch wenn deren Laden scheitert (DIV-84).
   */
  private syncContext(): void {
    const groupId = this.groupService.activeGroupId();
    const session = this.groupService.session();
    if (groupId === this.contextGroupId && session === this.contextSession) return;
    // eigenes Abhaken überlebt einen Gruppenwechsel, nicht aber Logout bzw. Wechsel der Anmelde-Sitzung (DIV-84)
    if (session !== this.contextSession) {
      this.pendingCompletions.clear();
      this.updateRetryState();
    } else {
      // deren zurückgestellter Rücksprung wird unten mit dem Puffer verworfen
      for (const [itemId, pending] of this.pendingCompletions) {
        if (pending.rejected) this.pendingCompletions.delete(itemId);
      }
    }
    this.contextGroupId = groupId;
    this.contextSession = session;
    this.generation++;
    this.listScope = emptyScope(UNKNOWN_REVISION);
    this.itemScopes.clear();
    this.deferredUpdates = [];
    this.pendingMoves.clear();
    this.moveLog = [];
    this.statusLog = [];
    this.listLog = [];
    this.openLoads.clear();
    this.shoppingLists.set([]);
    this.listsConfirmed.set(false);
  }

  /**
   * Prüfung „noch derselbe Kontext wie beim Start?“ für asynchrone Callbacks: Generation und zusätzlich Gruppe und
   * Sitzung direkt (falls der Wechsel noch nicht durch den effect gelaufen ist).
   */
  private captureContext(): () => boolean {
    this.syncContext();
    const generation = this.generation;
    const groupId = this.contextGroupId;
    const session = this.contextSession;
    return () => generation === this.generation
      && groupId === this.groupService.activeGroupId()
      && session === this.groupService.session();
  }

  /**
   * GET: Reihenfolgen und Revisionen übernehmen (≥-Regel), offene Requests bleiben unberührt. Bereiche ohne offene
   * eigene Requests zeigen danach die bestätigte Reihenfolge (`reconcile`), Bereiche mit offenen Requests behalten die
   * bisher sichtbare, optimistische Reihenfolge (Codex-Review F-001) – tolerant auf die neuen Inhalte angewandt.
   */
  private acceptLoadedOrder(lists: ShoppinglistDto[], previous: ShoppinglistDto[]): void {
    const listRevision = lists[0]?.listOrderRevision ?? UNKNOWN_REVISION;
    this.listScope = acceptFromLoad(this.listScope, listRevision, lists.map(list => list.id));
    for (const list of lists) {
      const scope = this.itemScopes.get(list.id) ?? emptyScope(UNKNOWN_REVISION);
      this.itemScopes.set(list.id, acceptFromLoad(scope, list.itemOrderRevision ?? UNKNOWN_REVISION,
        list.shoppingItems.map(item => item.id)));
    }
    if (this.listScope.pending > 0) {
      this.shoppingLists.update(current => reorderLists(current, previous.map(list => list.id)));
    } else {
      this.reconcileLists();
    }
    for (const list of lists) {
      if ((this.itemScopes.get(list.id)?.pending ?? 0) > 0) {
        const previousIds = previous.find(p => p.id === list.id)?.shoppingItems.map(item => item.id) ?? [];
        this.shoppingLists.update(current => reorderItems(current, list.id, previousIds));
      } else {
        this.reconcileItems(list.id);
      }
    }
  }

  private confirmListAdded(listId: number): void {
    this.listScope = confirmAdded(withFallback(this.listScope, this.shoppingLists().map(list => list.id)), listId);
    // neue Listen haben serverseitig itemOrderRevision 0; ein vorher eingetroffenes reorder-items bleibt erhalten
    if (!this.itemScopes.has(listId)) this.itemScopes.set(listId, emptyScope(0));
    this.reconcileLists();
  }

  /**
   * Neuer Eintrag (REST-Antwort oder `add-item`): anhängen, wenn er in keiner Liste steht, und nur dann in die
   * bestätigte Reihenfolge seiner Liste aufnehmen. Steht er schon in einer anderen Liste (z. B. inzwischen verschoben,
   * DIV-2), bleibt deren bestätigte Reihenfolge unberührt.
   */
  private appendItem(data: AddEditShoppingItemDto): void {
    const lists = this.shoppingLists();
    const updated = addItem(lists, data);
    if (updated === lists) return;
    this.shoppingLists.set(updated);
    this.confirmItemAdded(data.shoppingListId, data.id!);
  }

  private confirmItemAdded(listId: number, itemId: number): void {
    const visibleIds = this.shoppingLists().find(list => list.id === listId)?.shoppingItems.map(item => item.id) ?? [];
    const scope = withFallback(this.itemScopes.get(listId) ?? emptyScope(UNKNOWN_REVISION), visibleIds);
    this.itemScopes.set(listId, confirmAdded(scope, itemId));
    this.reconcileItems(listId);
  }

  private finishListMove(group: Group, failed: boolean): void {
    const result = finish(this.listScope, failed);
    this.listScope = result.scope;
    if (result.reconcile) this.reconcileLists();
    if (result.refetch) this.getShoppingListsWithItems(group, undefined, { silent: true });
  }

  private finishItemMove(group: Group, listId: number, failed: boolean): void {
    const scope = this.itemScopes.get(listId);
    if (!scope) return; // Liste inzwischen gelöscht
    const result = finish(scope, failed);
    this.itemScopes.set(listId, result.scope);
    if (result.reconcile) this.reconcileItems(listId);
    if (result.refetch) this.getShoppingListsWithItems(group, undefined, { silent: true });
  }

  private beginItemScope(listId: number, currentIds: number[]): void {
    this.itemScopes.set(listId, begin(withFallback(this.itemScopes.get(listId) ?? emptyScope(UNKNOWN_REVISION), currentIds)));
  }

  /**
   * PUT-Antwort eines eigenen Moves (M2/M3), `result = null` bei einem Fehler. Ohne fremdes Event (`conflict`) springt
   * der Eintrag bei einem Fehler lokal zurück; mit `conflict` klärt ein stiller Refetch die Zuordnung.
   */
  private finishMove(group: Group, itemId: number, result: ShoppingitemMovedDto | null): void {
    const move = this.pendingMoves.get(itemId);
    if (!move) return;
    this.pendingMoves.delete(itemId);
    const failed = result === null;
    if (result) {
      for (const order of [result.source, result.target]) {
        const scope = this.itemScopes.get(order.shoppingListId);
        if (scope) this.itemScopes.set(order.shoppingListId, accept(scope, order.revision, order.shoppingItemIds));
      }
      if (!move.conflict) this.logMove(itemId, move.sourceListId, move.targetListId);
    } else if (!move.conflict) {
      this.shoppingLists.update(lists => moveItem(lists, itemId, move.targetListId, move.sourceListId));
    }
    let refetch = move.conflict;
    for (const listId of [move.sourceListId, move.targetListId]) {
      const scope = this.itemScopes.get(listId);
      if (!scope) continue; // Liste inzwischen gelöscht
      const finished = finish(scope, failed);
      this.itemScopes.set(listId, finished.scope);
      if (finished.reconcile) this.reconcileItems(listId);
      refetch ||= finished.refetch;
    }
    if (refetch) this.getShoppingListsWithItems(group, undefined, { silent: true });
  }

  /** Bestätigten Zuordnungswechsel für laufende GETs merken (nur solange einer läuft). */
  private logMove(itemId: number, sourceListId: number, targetListId: number): void {
    if (this.openLoads.size === 0) return;
    this.moveLog.push({ seq: ++this.logSeq, itemId, sourceListId, targetListId });
  }

  /** Sequenz einer Status-Meldung beim Eingang (vor einer Zurückstellung während eines Drags). */
  private nextLogSeq(): number {
    return ++this.logSeq;
  }

  /**
   * Status-Meldung des Servers mit ihrer Eingangs-Sequenz für laufende GETs merken (nur solange einer läuft, DIV-84).
   * Ein GET, der erst nach dem Eingang gestartet wurde, enthält sie schon und ignoriert sie (`seq` ≤ sein Start).
   */
  private logStatus(seq: number, itemId: number, completed: boolean): void {
    if (this.openLoads.size === 0) return;
    this.statusLog.push({ seq, itemId, completed });
  }

  /** GET-Inhalte + je Eintrag die seit `startSeq` zuletzt eingegangene Status-Meldung (höchste Sequenz). */
  private withLoggedStatus(lists: ShoppinglistDto[], startSeq: number): ShoppinglistDto[] {
    const latest = new Map<number, { seq: number; completed: boolean }>();
    for (const entry of this.statusLog) {
      if (entry.seq > startSeq && entry.seq > (latest.get(entry.itemId)?.seq ?? -1)) latest.set(entry.itemId, entry);
    }
    return withCompletions(lists, new Map([...latest].map(([itemId, entry]) => [itemId, entry.completed])));
  }

  /** GET-Inhalte + seit `startSeq` bestätigte und offene eigene Zuordnungswechsel (wirken nur bei passender Quelle). */
  private withMoves(lists: ShoppinglistDto[], startSeq: number): ShoppinglistDto[] {
    let result = lists;
    for (const entry of this.moveLog) {
      if (entry.seq > startSeq) result = moveItem(result, entry.itemId, entry.sourceListId, entry.targetListId);
    }
    for (const [itemId, move] of this.pendingMoves) {
      result = moveItem(result, itemId, move.sourceListId, move.targetListId);
    }
    return result;
  }

  /** Bestätigte Listenanlage/-löschung für laufende GETs merken (nur solange einer läuft, DIV-115). */
  private logListChange(change: { kind: 'add'; id: number; name: string } | { kind: 'delete'; id: number }): void {
    if (this.openLoads.size === 0) return;
    this.listLog.push({ ...change, seq: ++this.logSeq });
  }

  /** GET-Inhalte + seit `startSeq` bestätigte Listenanlagen und -löschungen in Eingangsreihenfolge (DIV-115). */
  private withListChanges(lists: ShoppinglistDto[], startSeq: number): ShoppinglistDto[] {
    let result = lists;
    for (const entry of this.listLog) {
      if (entry.seq <= startSeq) continue;
      const data: AddEditShoppinglistDto = {
        id: entry.id, name: entry.kind === 'add' ? entry.name : '', groupId: this.contextGroupId,
      };
      result = entry.kind === 'add' ? addList(result, data) : deleteList(result, data);
    }
    return result;
  }

  /** Seit `startSeq` angelegte und noch vorhandene Listen erneut in die bestätigte Reihenfolge aufnehmen. */
  private reconfirmLoggedAdds(startSeq: number): void {
    const present = new Set(this.shoppingLists().map(list => list.id));
    for (const entry of this.listLog) {
      if (entry.seq > startSeq && entry.kind === 'add' && present.has(entry.id)) this.confirmListAdded(entry.id);
    }
  }

  /** GET beendet (Erfolg, Fehler oder verworfen): Logs bis zum ältesten noch laufenden GET kürzen. */
  private endLoad(loadId: number): void {
    this.openLoads.delete(loadId);
    if (this.openLoads.size === 0) {
      this.moveLog = [];
      this.statusLog = [];
      this.listLog = [];
      return;
    }
    const oldestStart = Math.min(...this.openLoads.values());
    this.moveLog = this.moveLog.filter(entry => entry.seq > oldestStart);
    this.statusLog = this.statusLog.filter(entry => entry.seq > oldestStart);
    this.listLog = this.listLog.filter(entry => entry.seq > oldestStart);
  }

  /** Sichtbare Listenreihenfolge = bestätigte, solange keine eigenen Requests offen sind. */
  private reconcileLists(): void {
    if (this.listScope.pending > 0) return;
    this.shoppingLists.update(lists => reorderLists(lists, this.listScope.confirmed.ids));
  }

  private reconcileItems(listId: number): void {
    const scope = this.itemScopes.get(listId);
    if (!scope || scope.pending > 0) return;
    this.shoppingLists.update(lists => reorderItems(lists, listId, scope.confirmed.ids));
  }
}

/** Neue ID-Reihenfolge nach dem Verschieben von `id` an `toIndex`; `null`, wenn die ID fehlt oder sich nichts ändert. */
function moveId(ids: number[], id: number, toIndex: number): number[] | null {
  const from = ids.indexOf(id);
  const to = Math.max(0, Math.min(toIndex, ids.length - 1));
  if (from < 0 || from === to) return null;
  const moved = ids.filter(other => other !== id);
  moved.splice(to, 0, id);
  return moved;
}

/** Ohne bekannten Stand (noch nichts geladen oder bestätigt) gilt die aktuelle Anzeige als Rücksprungstand. */
function withFallback(scope: OrderScope, currentIds: number[]): OrderScope {
  if (scope.confirmed.ids.length > 0) return scope;
  return { ...scope, confirmed: { ...scope.confirmed, ids: currentIds } };
}
