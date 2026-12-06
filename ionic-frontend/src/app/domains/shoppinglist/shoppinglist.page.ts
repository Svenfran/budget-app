import {
  Component, computed, effect, ElementRef, OnDestroy, OnInit, QueryList, Renderer2, signal, untracked, ViewChild, ViewChildren
} from '@angular/core';
import { CdkDrag, CdkDragDrop, CdkDragMove, CdkDropList } from '@angular/cdk/drag-drop';
import { ShoppinglistService } from './service/shoppinglist.service';
import { AddEditShoppinglistDto } from './model/add-edit-shoppinglist-dto';
import { AlertService } from 'src/app/service/alert.service';
import { AlertController, IonInput, IonItemSliding, LoadingController, ModalController } from '@ionic/angular';
import { ShoppinglistDto } from './model/shoppinglist-dto';
import { AddEditShoppingItemDto } from './model/add-edit-shopping-item-dto';
import { ShoppingitemDto } from './model/shoppingitem-dto';
import { WebSocketService } from 'src/app/service/websocket.service';
import { GroupService } from 'src/app/service/group.service';
import { openInviteSheetForActiveGroup } from 'src/app/groupoverview/members-sheet/open-invite-sheet';
import { INIT_NUMBERS, INIT_VALUES } from 'src/app/constants/default-values';
import { TranslateService } from '@ngx-translate/core';
import { deleteAllItems, deleteItem, deleteList, itemsToDelete, updateList } from './shoppinglist-events';
import { ShoppinglistOrderDto } from './model/shoppinglist-order-dto';
import { ShoppingitemOrderDto } from './model/shoppingitem-order-dto';
import { ShoppingitemMovedDto } from './model/shoppingitem-moved-dto';
import { ShoppingSuggestionsDto } from './model/shopping-suggestions-dto';
import { suggestionsSheetModalOptions } from './suggestions-sheet/suggestions-sheet-options';
import { Group } from 'src/app/model/group';
import { TabViewState, tabViewState } from 'src/app/components/empty-state/tab-view-state';
import { openGroupSelectSheet } from 'src/app/components/group-select-sheet/group-select-sheet-options';

@Component({
  selector: 'app-shoppinglist',
  templateUrl: './shoppinglist.page.html',
  styleUrls: ['./shoppinglist.page.scss'],
  standalone: false
})
export class ShoppinglistPage implements OnInit, OnDestroy {
  @ViewChildren(IonInput) inputFields!: QueryList<IonInput>; 
  @ViewChild('scrollHost', { static: true }) scrollHost!: ElementRef<HTMLElement>;
  public shoppingLists = this.shoppinglistService.getShoppingLists();
  /** Einträge mit noch nicht gespeichertem Haken (DIV-84, Indikator). */
  public pendingIds = this.shoppinglistService.pendingCompletionIds;
  /** Ein seiteninitiierter Ladevorgang läuft (Tab-Laden, Retry; DIV-115: auch für die Platzhaltergruppe) */
  public isLoading: boolean = true;
  /** Zähler der seiteninitiierten Ladevorgänge: nur der letzte beendet das Laden (DIV-115); Daten schützt der Service */
  private loadGeneration = 0;
  /** Aufklappzustand je Listen-ID (nicht Index), damit hinzukommende/entfernte Listen ihn nicht verschieben. */
  public toggleLists: { [listId: number]: boolean } = {};
  public newItemInputs: { [listId: number]: string } = {};
  /** Gerade gesendeter Eintrag je Liste: dieselbe Eingabe wird bis zur Antwort nicht erneut gesendet (DIV-84). */
  private pendingItemInputs: { [listId: number]: Set<string> } = {};
  public activeGroup = this.groupService.activeGroup();
  /** Gruppen-Icon im Header-Chip (DIV-127). */
  public activeGroupIcon = this.groupService.activeGroupIcon;
  /** Drag & Drop startet nach Antippen und kurzem Halten (DIV-1, E1); Wert am Gerät abgestimmt (Phase 4a). */
  public dragStartDelay = { touch: 300, mouse: 0 };
  /** Ende des letzten Drags: ein direkt folgender Click gehört zur Geste und wird ignoriert. */
  private dragEndedAt = 0;
  private static readonly CLICK_AFTER_DRAG_MS = 400;
  /** IDs aller Item-Container: jeder ist mit den übrigen verbunden (das CDK lässt den eigenen aus), DIV-2. */
  public connectedItemLists = computed(() => this.shoppingLists().map(list => this.itemDropListId(list.id)));
  /** Overflow-Menü der Listenaktionen: ein Popover für alle Listen; gemerkt wird nur die Listen-ID, die Einträge
   *  werden zur Aktionszeit aus dem aktuellen State gelesen. */
  public listMenuOpen = false;
  public listMenuListId: number | null = null;
  public listMenuEvent: Event | undefined;
  /** Listen, deren Einkaufsvorschläge gerade geladen werden: Spinner im Chip statt Overlay, Chip gesperrt (DIV-69). */
  public loadingSuggestions = signal<ReadonlySet<number>>(new Set());
  /** Zählt Gruppen-/Sitzungswechsel: Antworten älterer Vorschlagsanfragen ändern den Ladezustand nicht mehr. */
  private suggestionsGeneration = 0;


  constructor(
    private shoppinglistService: ShoppinglistService,
    private alertService: AlertService,
    private alertCtrl: AlertController,
    private loadingCtrl: LoadingController,
    private modalCtrl: ModalController,
    private webSocketService: WebSocketService,
    private groupService: GroupService,
    private translate: TranslateService,
    private renderer: Renderer2
  ) {
    // Anzeige: hält den Gruppennamen aktuell (auch bei Umbenennung), ohne neu zu laden
    effect(() => {
      this.activeGroup = this.groupService.activeGroup();
    });
    // Laden: nur bei echtem Gruppenwechsel (activeGroupId), neuer Anmelde-Sitzung (session, auch bei gleicher Gruppe
    // nach Logout/Login) und den übrigen Triggern, nicht bei Umbenennung
    effect(() => {
      this.groupService.activeGroupId();
      this.groupService.session();
      const activeGroup = untracked(() => this.groupService.activeGroup());
      // ein unterbrochener Drag gibt den Puffer frei; Updates der alten Gruppe bzw. Sitzung verwirft der Service
      this.shoppinglistService.releaseUpdates();
      // Vorschlagsanfragen der alten Gruppe bzw. Sitzung sperren die Chips nicht weiter
      this.suggestionsGeneration++;
      this.loadingSuggestions.set(new Set());
      // kein Leeren vor dem Laden: bei einem Fehler bleibt der bisherige Stand stehen (DIV-84); die Listen einer
      // anderen Gruppe bzw. Sitzung leert der Service beim Kontextwechsel
      untracked(() => this.loadShoppingLists(activeGroup, true));
    });
  }

  ngOnInit() {
    // einmal registrieren; der WebSocketService abonniert nach jedem (Re-)Connect selbst neu
    this.subscribeToTopics();
  }
  
  /** Tipp auf den Gruppennamen im Header: Gruppenauswahl als Bottom Sheet (DIV-116). */
  openGroupSelect(): Promise<void> {
    return openGroupSelectSheet(this.modalCtrl, this.groupService, this.translate);
  }

  ngOnDestroy() {
    // nur die eigenen Topics, die globalen von AppComponent bleiben bestehen
    this.webSocketService.unsubscribeOwner('shoppinglist');
    this.shoppinglistService.releaseUpdates();
  }

  /**
   * Pull-to-Refresh: der Refresher endet mit der Antwort seiner Anfrage (Erfolg oder Fehler, auch wenn sie inzwischen
   * überholt ist), ein Fehler behält die Listen (DIV-84). Kein Seiten-Spinner, die Listen bleiben stehen.
   */
  refreshShoppingList(event: CustomEvent) {
    this.loadShoppingLists(this.groupService.activeGroup(), false, () => {
      (event.target as HTMLIonRefresherElement).complete();
    });
  }

  /**
   * Seiteninitiiertes Laden (DIV-115). Nur der letzte Ladevorgang beendet das Laden; welche Antwort Daten übernimmt,
   * entscheidet der Service (Kontext-Generation, DIV-84). Für die Platzhaltergruppe bleibt die Seite im Ladezustand,
   * damit nie ein Empty State für eine unbekannte Gruppe erscheint.
   *
   * @param showSpinner Ladezustand anzeigen (Tab-Laden, Retry)
   * @param onDone nach der Antwort dieser Anfrage, auch wenn sie überholt ist (z. B. Refresher schließen)
   */
  private loadShoppingLists(group: Group, showSpinner: boolean, onDone?: () => void) {
    const generation = ++this.loadGeneration;
    if (group.flag?.includes(INIT_VALUES.DEFAULT)) {
      this.isLoading = true;
      onDone?.();
      return;
    }
    if (showSpinner) this.isLoading = true;
    this.shoppinglistService.getShoppingListsWithItems(group, () => {
      onDone?.();
      if (generation !== this.loadGeneration) return;
      this.isLoading = false;
    });
  }

  /** Anzeigezustand der Seite (DIV-115): Laden, Listen, Empty State oder Ladefehler (nur ohne Listen). */
  get viewState(): TabViewState {
    const count = this.shoppingLists().length;
    return tabViewState({
      loading: this.isLoading,
      confirmed: this.shoppinglistService.listsConfirmed(),
      total: count,
      visible: count,
    });
  }

  /** „Erneut versuchen“ im Fehlerzustand (DIV-115): lädt die aktive Gruppe wie beim Tab-Laden. */
  retry() {
    this.loadShoppingLists(this.groupService.activeGroup(), true);
  }

  /** Sekundäraktion „Personen einladen“ im Empty State: nur für den Admin, der allein in der aktiven Gruppe ist. */
  canInvite(): boolean {
    return this.groupService.canInviteToActiveGroup();
  }

  /** „Personen einladen“: Einladungsansicht des Mitglieder-Sheets direkt, ohne Navigation; danach bleibt die Seite. */
  openInvite() {
    return openInviteSheetForActiveGroup(this.modalCtrl, this.groupService);
  }

  onCreateList() {
    this.alertService.presentInputAlert({
      header: this.translate.instant('alerts.shoppinglist.new.header'),
      placeholder: this.translate.instant('alerts.shoppinglist.new.placeholder'),
      okText: this.translate.instant('alerts.shoppinglist.new.ok'),
      cancelText: this.translate.instant('alerts.shoppinglist.new.cancel'),
      onConfirm: async (listName) => {
        const loading = await this.alertService.presentLoading(
          this.translate.instant('alerts.shoppinglist.new.loading')
        );

        const newShoppingList: AddEditShoppinglistDto = {
          id: null,
          name: listName.trim(),
          groupId: this.activeGroup.id,
        };
        this.shoppinglistService.addShoppingList(newShoppingList);
        loading.dismiss();
      },
    });
  }

  onUpdateList(list: ShoppinglistDto, slidingItem: IonItemSliding) {
    slidingItem.close();
    this.alertCtrl.create({
      header: this.translate.instant('alerts.shoppinglist.edit.header'),
      buttons: [{
        text: this.translate.instant('alerts.shoppinglist.edit.cancel'),
        role: "cancel"
      }, {
        text: this.translate.instant('alerts.shoppinglist.edit.ok'),
        handler: (data) => {
          this.loadingCtrl.create({
            message: this.translate.instant('alerts.shoppinglist.edit.loading')
          }).then(loadingEl => {

            if (!data) return;
            const trimmedListName = data.listName.trim();
            if (trimmedListName === "") return;

            const updateShoppingList: AddEditShoppinglistDto = {
              id: list.id, 
              name: trimmedListName, 
              groupId: this.activeGroup.id
            };

            this.shoppinglistService.updateShoppingList(updateShoppingList)
            loadingEl.dismiss();
          })
        }
      }],
      inputs: [
        {
          name: "listName",
          value: list.name,
          attributes: {
            maxlength: INIT_NUMBERS.MAX_LENGTH
          }
        }
      ]
    }).then(alertEl => alertEl.present().then(() => {
      const inputField = document.querySelector('ion-alert input') as HTMLElement;
      if (inputField) {
        inputField.focus();
      }
    }))
  }

  onDeleteList(list: ShoppinglistDto, slidingItem: IonItemSliding) {
    slidingItem.close();
    this.alertCtrl.create({
      header: this.translate.instant('alerts.shoppinglist.delete.header'),
      message: this.translate.instant('alerts.shoppinglist.delete.message', {listName: list.name}),
      buttons: [{
        text: this.translate.instant('alerts.shoppinglist.delete.cancel'),
        role: "cancel"
      }, {
        text: this.translate.instant('alerts.shoppinglist.delete.ok'),
        handler: () => {
          this.loadingCtrl.create({
            message: this.translate.instant('alerts.shoppinglist.delete.loading')
          }).then(loadingEl => {
            const deletedShoppinglist: AddEditShoppinglistDto = {
              id: list.id,
              name: list.name,
              groupId: this.activeGroup.id
            }
            this.shoppinglistService.deleteShoppingList(deletedShoppinglist);
            loadingEl.dismiss();
          })
        }
      }]
    }).then(alertEl => alertEl.present());
  }
  
  /**
   * Eintrag anlegen. Das Eingabefeld wird erst nach erfolgreicher Antwort geleert und nur, wenn es noch den gesendeten
   * Text enthält; bei einem Fehler bleibt der Text stehen (DIV-84, F-04). Solange ihr Request läuft, wird dieselbe
   * Eingabe nicht erneut gesendet, auch wenn inzwischen andere gesendet wurden (früher verhinderte das sofortige Leeren
   * ein doppeltes Absenden).
   */
  onCreateItem(list: ShoppinglistDto) {
    const sentInput = this.newItemInputs[list.id];
    if (!sentInput?.trim()) return;
    const trimmedItemName = sentInput.trim();
    const pendingInputs = this.pendingItemInputs[list.id] ??= new Set<string>();
    if (pendingInputs.has(sentInput)) return;

    const newItem: AddEditShoppingItemDto = {
      id: null,
      name: trimmedItemName,
      completed: false,
      shoppingListId: list.id,
      groupId: this.activeGroup.id,
    }
    pendingInputs.add(sentInput);
    this.shoppinglistService.addItemToShoppingList(newItem).then(success => {
      pendingInputs.delete(sentInput);
      if (success && this.newItemInputs[list.id] === sentInput) this.newItemInputs[list.id] = '';
    });
    setTimeout(() => { this.focusInput(list.id); }, 300);
  }

  private focusInput(listId: number) {
    const inputElement = this.inputFields.find((_, index) => this.shoppingLists()[index].id === listId);
    if (inputElement) {
      inputElement.setFocus();
    } else {
      console.warn('Kein passendes Input-Feld gefunden für List ID:', listId);
    }
  }

  onUpdateItem(list: ShoppinglistDto, item: ShoppingitemDto) {
    if (this.isClickAfterDrag()) return;
    this.alertCtrl.create({
      header: this.translate.instant('alerts.shoppinglist.item.edit.header'),
      buttons: [{
        text: this.translate.instant('alerts.shoppinglist.item.edit.cancel'),
        role: "cancel"
      }, {
        text: this.translate.instant('alerts.shoppinglist.item.edit.ok'),
        handler: (data) => {
          this.loadingCtrl.create({
            message: this.translate.instant('alerts.shoppinglist.item.edit.loading')
          }).then(loadingEl => {
            if (!data) return;
            const trimmedItemName = data.itemName.trim();
            if (trimmedItemName === "") return;

            const updateShoppingItem: AddEditShoppingItemDto = {
              id: item.id,
              name: trimmedItemName,
              completed: item.completed,
              groupId: this.activeGroup.id,
              shoppingListId: list.id
            };
            
            this.shoppinglistService.updateItemOfShoppingList(updateShoppingItem);
            loadingEl.dismiss();
          })
        }
      }],
      inputs: [
        {
          name: "itemName",
          value: item.name,
          attributes: {
            maxlength: INIT_NUMBERS.MAX_LENGTH
          }
        }
      ]
    }).then(alertEl => alertEl.present().then(() => {
      const inputField = document.querySelector('ion-alert input') as HTMLElement;
      if (inputField) {
        inputField.focus();
      }
    }));
  }

  onDeleteItem(list: ShoppinglistDto, item: ShoppingitemDto) {
    if (this.isClickAfterDrag()) return;
    const deletedItem: AddEditShoppingItemDto = {
      id: item.id,
      name: item.name,
      completed: item.completed,
      shoppingListId: list.id,
      groupId: this.activeGroup.id,
    }
    this.shoppinglistService.deleteItemFromShoppingList(deletedItem);
  }

  toggleList(list: ShoppinglistDto) {
    if (this.isClickAfterDrag()) return;
    this.toggleLists[list.id] = !this.toggleLists[list.id];
  }

  /** Abhaken bzw. Reaktivieren; der Service setzt den Status im State, das Item-Objekt bleibt unverändert (DIV-84). */
  markAsDone(list: ShoppinglistDto, item: ShoppingitemDto) {
    if (this.isClickAfterDrag()) return;
    this.shoppinglistService.setItemCompleted(list.id, item.id, !item.completed);
  }

  /**
   * Einkaufsvorschläge (DIV-23): laden und im Bottom Sheet (DIV-69) zur Auswahl anbieten; das Sheet fügt nur die
   * ausgewählten hinzu. Der Kontext (Gruppe, Sitzung, Liste) wird beim Öffnen festgehalten: nach einem Wechsel erscheint
   * kein Sheet mehr, und ein noch offenes Sheet sendet beim Bestätigen nichts.
   */
  onShowSuggestions(list: ShoppinglistDto): void {
    if (this.loadingSuggestions().has(list.id)) return;
    const inContext = this.shoppinglistService.captureSuggestionContext(list.id);
    const groupId = this.activeGroup.id;
    const generation = this.suggestionsGeneration;
    // nach einem Gruppen-/Sitzungswechsel gehört der Ladezustand bereits einer neuen Anfrage (oder keiner)
    const done = () => {
      if (generation === this.suggestionsGeneration) this.setSuggestionsLoading(list.id, false);
    };
    this.setSuggestionsLoading(list.id, true);
    this.shoppinglistService.getSuggestions(groupId, list.id).subscribe({
      next: (suggestions) => {
        done();
        if (inContext()) this.presentSuggestions(groupId, list, suggestions, inContext);
      },
      error: (err) => {
        done();
        console.error("Error loading shopping suggestions:", err);
        if (inContext()) this.alertService.showToast(this.translate.instant('alerts.shoppinglist.suggestions.error'));
      }
    });
  }

  private setSuggestionsLoading(listId: number, loading: boolean) {
    this.loadingSuggestions.update(ids => {
      const next = new Set(ids);
      if (loading) next.add(listId); else next.delete(listId);
      return next;
    });
  }

  private presentSuggestions(groupId: number, list: ShoppinglistDto, suggestions: ShoppingSuggestionsDto, inContext: () => boolean) {
    const props = { listName: list.name, suggestions, groupId, listId: list.id, inContext };
    return this.modalCtrl.create(suggestionsSheetModalOptions(props, signal(false))).then(modalEl => {
      // create() ist asynchron: ist der Kontext inzwischen weg, das Sheet gar nicht erst zeigen
      if (!inContext()) {
        modalEl.remove();
        return;
      }
      return modalEl.present();
    });
  }

  deleteListOfItems(list: ShoppinglistDto) {
    const items = itemsToDelete(list, this.activeGroup.id, true);
    if (items.length === 0) return;
    this.shoppinglistService.deleteAllCompletedShoppingItems(items);
  }

  /** Öffnet das Overflow-Menü einer Liste; der Klick erreicht weder Auf-/Zuklappen noch Sliding. */
  openListMenu(event: Event, list: ShoppinglistDto) {
    event.stopPropagation();
    this.listMenuListId = list.id;
    this.listMenuEvent = event;
    this.listMenuOpen = true;
  }

  closeListMenu() {
    this.listMenuOpen = false;
  }

  /** Aktueller Stand der Liste des Menüs (nicht der beim Öffnen gesehene), `undefined` wenn inzwischen gelöscht. */
  menuList(): ShoppinglistDto | undefined {
    return this.shoppingLists().find(list => list.id === this.listMenuListId);
  }

  hasCompletedItems(list: ShoppinglistDto | undefined): boolean {
    return !!list?.shoppingItems.some(item => item.completed);
  }

  /** „Erledigte löschen“ aus dem Menü, mit dem aktuellen Stand der Liste. */
  onDeleteCompletedFromMenu() {
    const list = this.menuList();
    if (list) this.deleteListOfItems(list);
  }

  onDeleteAllItemsFromMenu() {
    if (this.listMenuListId !== null) this.onDeleteAllItems(this.listMenuListId);
  }

  /**
   * „Alle Einträge löschen“: Bestätigungsdialog, dann alle beim Bestätigen angezeigten Einträge der Liste löschen
   * (offene wie erledigte). Der Kontext (Gruppe, Sitzung, Liste) wird wie bei den Vorschlägen beim Öffnen festgehalten:
   * ein noch offener Dialog sendet nach einem Wechsel oder nach dem Löschen der Liste nichts.
   */
  onDeleteAllItems(listId: number): Promise<void> {
    const inContext = this.shoppinglistService.captureSuggestionContext(listId);
    const groupId = this.activeGroup.id;
    const list = this.shoppingLists().find(l => l.id === listId);
    if (!inContext() || !list || list.shoppingItems.length === 0) return Promise.resolve();
    return this.alertCtrl.create({
      header: this.translate.instant('alerts.shoppinglist.delete_all_items.header'),
      message: this.translate.instant('alerts.shoppinglist.delete_all_items.message', { listName: list.name }),
      buttons: [{
        text: this.translate.instant('alerts.shoppinglist.delete_all_items.cancel'),
        role: 'cancel'
      }, {
        text: this.translate.instant('alerts.shoppinglist.delete_all_items.ok'),
        role: 'destructive',
        // Ionic färbt `destructive` nur im iOS-Stil; die Danger-Farbe kommt aus global.scss
        cssClass: 'alert-button-danger',
        handler: () => {
          if (!inContext()) return;
          const current = this.shoppingLists().find(l => l.id === listId);
          if (!current || current.shoppingItems.length === 0) return;
          this.shoppinglistService.deleteAllShoppingItems(itemsToDelete(current, groupId, false));
        }
      }]
    }).then(alertEl => {
      // create() ist asynchron: ist der Kontext inzwischen weg, den Dialog gar nicht erst zeigen
      if (!inContext()) {
        alertEl.remove();
        return;
      }
      return alertEl.present();
    });
  }

  // Drag & Drop (DIV-1). Das CDK löst synchron erst `ended`, dann `dropped` aus; der Move wird deshalb im Drop-Handler
  // gegen den während der Geste unveränderten Zustand berechnet, erst danach gibt der Service zurückgestellte
  // Änderungen (WebSocket, GET, REST, PUT-Antworten) frei.

  /**
   * `itemDrag` (DIV-2): Die Klasse für die Ablagefläche leerer Listen wird synchron gesetzt, nicht per Binding – das
   * CDK misst die Container direkt nach `started`, ohne Change Detection dazwischen.
   */
  onDragStarted(slidingItem?: IonItemSliding, itemDrag = false) {
    this.shoppinglistService.holdUpdates();
    slidingItem?.close();
    if (itemDrag) this.renderer.addClass(this.scrollHost.nativeElement, 'item-drag-active');
  }

  /**
   * Item-Drag (DIV-2, Codex-Review F-001): Das CDK lässt den Platzhalter in der zuletzt betretenen Liste bzw. in der
   * Ursprungsliste, auch wenn der Zeiger sie wieder verlässt; ein Drop dort ändert aber nichts (siehe `onItemDropped`).
   * Liegt der Zeiger nicht über der Liste mit dem Platzhalter, wird er deshalb als inaktiv dargestellt. Läuft bei jeder
   * Bewegung (das CDK meldet sie innerhalb der Angular-Zone).
   *
   * Geprüft wird die tatsächliche Zeigerposition wie beim Drop (`isPointerOverContainer`), nicht `pointerPosition`:
   * die ist wegen `cdkDropListLockAxis="y"` auf die x-Koordinate beim Aufnehmen festgelegt (Codex-Review 2, F-001).
   */
  onItemDragMoved(event: CdkDragMove<number>) {
    const container = this.scrollHost.nativeElement.querySelector('.cdk-drag-placeholder')?.parentElement;
    const rect = container?.getBoundingClientRect();
    const pointer = 'touches' in event.event ? event.event.touches[0] ?? event.event.changedTouches[0] : event.event;
    const x = pointer?.clientX ?? event.pointerPosition.x;
    const y = pointer?.clientY ?? event.pointerPosition.y;
    const outside = !!container && !!rect && !(x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom);
    if (outside) {
      this.renderer.addClass(this.scrollHost.nativeElement, 'item-drop-outside');
    } else {
      this.renderer.removeClass(this.scrollHost.nativeElement, 'item-drop-outside');
    }
  }

  onDragEnded() {
    this.renderer.removeClass(this.scrollHost.nativeElement, 'item-drag-active');
    this.renderer.removeClass(this.scrollHost.nativeElement, 'item-drop-outside');
    this.dragEndedAt = Date.now();
    // Rückfall für einen Drag ohne Drop; nach einem Drop ist der Puffer schon leer
    queueMicrotask(() => this.shoppinglistService.releaseUpdates());
  }

  /** Drop einer Liste: die gezogene ID wird im aktuellen Zustand neu aufgelöst, eine inzwischen gelöschte verworfen. */
  onListDropped(event: CdkDragDrop<unknown, unknown, number>) {
    const listId = event.item.data;
    if (this.shoppingLists().some(list => list.id === listId)) {
      this.shoppinglistService.moveShoppingList(this.activeGroup, listId, event.currentIndex);
    }
    this.shoppinglistService.releaseUpdates();
  }

  /**
   * Drop eines Eintrags: innerhalb seiner Liste nur umsortieren (Liste und Eintrag werden im aktuellen Zustand neu
   * aufgelöst), aus einer anderen Liste verschieben (DIV-2; Quelle/Ziel aus den Container-Daten, der Service verwirft
   * den Move, wenn Eintrag oder Liste inzwischen fehlen). Das CDK meldet als Ziel den zuletzt betretenen Container
   * bzw. die Ursprungsliste, auch wenn außerhalb losgelassen wurde: dann gilt der Drop als Abbruch, der Eintrag bleibt
   * an seiner Ausgangsposition (Codex-Review F-001; für die Ursprungsliste Benutzerentscheidung nach PR #46).
   */
  onItemDropped(list: ShoppinglistDto, event: CdkDragDrop<number, number, number>) {
    const itemId = event.item.data;
    const sameList = event.previousContainer === event.container;
    if (event.isPointerOverContainer && sameList) {
      const current = this.shoppingLists().find(l => l.id === list.id);
      if (current?.shoppingItems.some(item => item.id === itemId)) {
        this.shoppinglistService.moveShoppingItem(this.activeGroup, list.id, itemId, event.currentIndex);
      }
    } else if (event.isPointerOverContainer) {
      this.shoppinglistService.moveShoppingItemToList(this.activeGroup, itemId, event.previousContainer.data,
        event.container.data, event.currentIndex);
    }
    this.shoppinglistService.releaseUpdates();
  }

  /** Ein Eintrag mit offenem Move ist bis zur Antwort nicht erneut ziehbar (höchstens ein Move je Eintrag). */
  isMovePending(itemId: number): boolean {
    return this.shoppinglistService.isMovePending(itemId);
  }

  itemDropListId(listId: number): string {
    return `item-list-${listId}`;
  }

  /** Einträge nur in aufgeklappte Listen ablegen (E1); das CDK prüft das schon beim Start des Drags. */
  canEnterItemList = (_drag: CdkDrag, drop: CdkDropList<number>): boolean => !!this.toggleLists[drop.data];

  private isClickAfterDrag(): boolean {
    return Date.now() - this.dragEndedAt < ShoppinglistPage.CLICK_AFTER_DRAG_MS;
  }

  private subscribeToTopics() {
    const options = { owner: 'shoppinglist', filterByActiveGroup: true };
    // alle Handler laufen über den Puffer des Service: während eines Drags werden sie zurückgestellt (DIV-1)
    const on = <T>(action: string, handler: (data: T) => void) =>
      this.webSocketService.subscribe<T>(`/user/notification/${action}`,
        data => this.shoppinglistService.applyOrDefer(() => handler(data)), options);
    const onList = (action: string, apply: (lists: ShoppinglistDto[], data: AddEditShoppinglistDto) => ShoppinglistDto[]) =>
      on<AddEditShoppinglistDto>(action, data => this.shoppingLists.update(lists => apply(lists, data)));
    const onItem = (action: string, apply: (lists: ShoppinglistDto[], data: AddEditShoppingItemDto) => ShoppinglistDto[]) =>
      on<AddEditShoppingItemDto>(action, data => this.shoppingLists.update(lists => apply(lists, data)));

    on<AddEditShoppinglistDto>('add-list', data => this.shoppinglistService.onListAdded(data));
    onList('update-list', updateList);
    on<AddEditShoppinglistDto>('delete-list', data => {
      this.shoppingLists.update(lists => deleteList(lists, data));
      this.shoppinglistService.removeItemScope(data.id!);
    });
    on<AddEditShoppingItemDto>('add-item', data => this.shoppinglistService.onItemAdded(data));
    // Abhaken (DIV-84): der Service schreibt den Serverstand fort, eigene ausstehende Haken bleiben sichtbar
    // direkt, nicht über `on`: der Service vergibt die Status-Sequenz beim Eingang und puffert selbst (DIV-84)
    this.webSocketService.subscribe<AddEditShoppingItemDto>('/user/notification/update-item',
      data => this.shoppinglistService.onItemUpdated(data), options);
    onItem('delete-item', deleteItem);
    on<AddEditShoppingItemDto[]>('delete-all-items', data => this.shoppingLists.update(lists => deleteAllItems(lists, data)));
    // Reihenfolge (DIV-1): der Service übernimmt nur neuere Revisionen
    on<ShoppinglistOrderDto>('reorder-lists', data => this.shoppinglistService.applyListOrder(data));
    on<ShoppingitemOrderDto>('reorder-items', data => this.shoppinglistService.applyItemOrder(data));
    // Verschieben zwischen Listen (DIV-2): der Service ändert die Zuordnung nur bei passendem lokalem Stand
    on<ShoppingitemMovedDto>('move-item', data => this.shoppinglistService.applyItemMove(data));
  }

  trackByListId(_: number, list: ShoppinglistDto): number {
    return list.id;
  }

  trackByItemId(_: number, item: ShoppingitemDto): number {
    return item.id;
  }
}
