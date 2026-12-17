import { Component, computed, DestroyRef, effect, ElementRef, inject, OnInit, signal, untracked, ViewChild } from '@angular/core';
import { CartService } from './service/cart.service';
import { GroupService } from 'src/app/service/group.service';
import { openInviteSheetForActiveGroup } from 'src/app/groupoverview/members-sheet/open-invite-sheet';
import { User } from 'src/app/auth/user';
import { AuthService } from 'src/app/auth/auth.service';
import { AlertController, IonItemSliding, LoadingController, ModalController } from '@ionic/angular';
import { Cart } from './model/cart';
import { Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { OverviewService } from '../overview/service/overview.service';
import { CategoryService } from 'src/app/service/category.service';
import { INIT_VALUES } from 'src/app/constants/default-values';
import { CartFilter } from './model/cart-filter';
import { TranslateService } from '@ngx-translate/core';
import { CdkVirtualScrollViewport } from '@angular/cdk/scrolling';
import { exportDialogModalOptions } from './export-dialog/export-dialog-options';
import { filterSheetModalOptions } from './filter-sheet/filter-sheet-options';
import { FILTER_SHEET_APPLY_ROLE } from './filter-sheet/filter-sheet.component';
import { applyCartFilter } from './filter-sheet/cart-filter-form';
import { settlementSheetModalOptions } from './settlement-sheet/settlement-sheet-options';
import { SettlementEditData, settlementEditData } from './settlement-sheet/settlement-form';
import { AlertService } from 'src/app/service/alert.service';
import { categoryLabel } from 'src/app/service/category-label';
import { memberLabels, membersOfGroup, NamedUser } from 'src/app/service/member-label';
import { userDisplayName } from '../overview/overview-display';
import { Group } from 'src/app/model/group';
import { TabReloadTriggers, tabReloadMode } from '../tab-reload';
import { TabViewState, tabViewState } from 'src/app/components/empty-state/tab-view-state';
import { openGroupSelectSheet } from 'src/app/components/group-select-sheet/group-select-sheet-options';

@Component({
  selector: 'app-cartlist',
  templateUrl: './cartlist.page.html',
  styleUrls: ['./cartlist.page.scss'],
  standalone: false
})
export class CartlistPage implements OnInit {
  @ViewChild('viewport', { static: false }) viewport?: CdkVirtualScrollViewport;
  /** Stabiler Scroll-Container der Liste (DIV-79), immer vorhanden – der Viewport darf darin neu entstehen. */
  @ViewChild('scrollHost', { static: true }) scrollHost?: ElementRef<HTMLElement>;
  private readonly destroyRef = inject(DestroyRef);

  public cartList = this.cartService.cartList;
  public initCartList = this.cartService.initCartList;
  public activeGroup = this.groupService.activeGroup();
  /** Gruppen-Icon im Header-Chip (DIV-127). */
  public activeGroupIcon = this.groupService.activeGroupIcon;
  /** Währung aller Beträge der Liste (DIV-77) */
  public currency = this.groupService.activeCurrency;
  public filterTerm = signal<string>('');
  /** Ersteller des aktiven Schnellfilters (DIV-124), sonst `null`; liefert den Zusatz „(#id)“ im Chip. */
  private readonly filterUserId = signal<number | null>(null);
  /** Angemeldeter Nutzer mit dem Namen aus dem Profil (DIV-124: aktuellste Namensquelle für die Labels). */
  private readonly me = signal<NamedUser | null>(null);
  /**
   * Label gelöschter Nutzer in der App-Sprache; wird bei jedem Sprachwechsel neu gesetzt, damit `creatorLabels` neu
   * vergleicht (DIV-124, Review F-002: ein Name kann in einer Sprache dem Label gleichen, in einer anderen nicht).
   */
  private readonly deletedLabel = signal<string>('');
  /**
   * Unterscheidbare Ersteller (DIV-124): ich, die Mitgliederliste der aktiven Gruppe (nur wenn sie zu ihr gehört) und
   * die Ersteller aller geladenen Carts (ungefiltert, damit ein Label beim Filtern gleich bleibt). Angezeigt werden
   * Name und Zusatz immer aus diesem Label (Review F-001): weicht der Name im Cart von der aktuelleren Mitgliederliste
   * ab, passt sonst der Zusatz nicht zum sichtbaren Namen.
   */
  private readonly creatorLabels = computed(() => {
    const me = this.me();
    const deletedLabel = this.deletedLabel();
    return memberLabels([
      ...(me ? [me] : []),
      ...membersOfGroup(this.groupService.groupMembers(), this.groupService.activeGroupId()),
      ...this.initCartList().map(cart => cart.userDto),
    ], name => userDisplayName(name, deletedLabel));
  });
  /** Anzeigename des Erstellers eines Einkaufs ohne Zusatz (DIV-124). */
  creatorName(cart: Cart): string {
    return this.creatorLabels().get(cart.userDto.id)?.name ?? userDisplayName(cart.userDto.userName, this.deletedLabel());
  }
  /** Zusatz „(#id)“ des Erstellers eines Einkaufs bei Namensgleichheit, sonst leer (DIV-124). */
  creatorSuffix(cart: Cart): string {
    return this.creatorLabels().get(cart.userDto.id)?.suffix ?? '';
  }

  /**
   * Bezeichnung des Schnellfilters: beim Ersteller-Filter Name und Zusatz aus dem aktuellen Label (DIV-124, Review
   * F-001), beim Kategorie-Filter der gespeicherte Text.
   */
  public readonly filterName = computed(() => {
    const userId = this.filterUserId();
    return userId === null ? this.filterTerm() : this.creatorLabels().get(userId)?.name ?? this.filterTerm();
  });
  /** Zusatz „(#id)“ des Schnellfilters auf einen Ersteller bei Namensgleichheit, sonst leer (DIV-124). */
  public readonly filterSuffix = computed(() => {
    const userId = this.filterUserId();
    return userId === null ? '' : this.creatorLabels().get(userId)?.suffix ?? '';
  });
  public filterMode = signal<boolean>(false);
  public sum = this.cartService.sum;
  public count = this.cartService.count;
  /** Ein seiteninitiierter Ladevorgang läuft (Tab-Laden, Retry; DIV-115: auch für die Platzhaltergruppe) */
  public isLoading: boolean = true;
  /** Zähler der seiteninitiierten Ladevorgänge: nur der letzte übernimmt Daten und beendet das Laden (DIV-115) */
  private loadGeneration = 0;
  /** Ein seiteninitiierter Ladevorgang (Tab-Laden, Retry, Pull-to-Refresh, stilles Neuladen) wartet auf seine Antwort. */
  private loadInFlight = false;
  /**
   * Ein `memberUpdated` kam, während ein Ladevorgang lief (DIV-135, Codex-Reviews F-001): das stille Neuladen wartet auf
   * dessen Ende, statt ihn zu verdrängen (Details: `finishLoad`).
   */
  private silentReloadPending = false;
  public user: User | undefined;
  public visibleItems: Set<number> = new Set<number>();
  public hidden: boolean = true;
  public cartFilter: CartFilter = {};
  public cartVisible: boolean = false;
  public isAtTop: boolean = true;

  constructor(
    private cartService: CartService,
    private groupService: GroupService,
    private authService: AuthService,
    private loadingCtrl: LoadingController,
    private alertCtrl: AlertController,
    private router: Router,
    private overviewService: OverviewService,
    private categoryService: CategoryService,
    private modalCtrl: ModalController,
    private translate: TranslateService,
    private alertService: AlertService
  ) { 
    // Anzeige: hält den Gruppennamen aktuell (auch bei Umbenennung), ohne neu zu laden
    effect(() => {
      this.activeGroup = this.groupService.activeGroup();
    });
    // Laden: nur bei echtem Gruppenwechsel (activeGroupId), neuer Anmelde-Sitzung (session, auch bei gleicher Gruppe
    // nach Logout/Login) und den übrigen Triggern, nicht bei Umbenennung. Nur `memberUpdated` (Mitgliederänderung):
    // still, die Liste bleibt bis zur Antwort stehen (DIV-135, Phase 6a)
    let previousTriggers: TabReloadTriggers | null = null;
    effect(() => {
      const triggers: TabReloadTriggers = {
        groupId: this.groupService.activeGroupId(),
        session: this.groupService.session(),
        overviewRefresh: this.overviewService.overviewRefresh(),
        categoryUpdate: this.categoryService.categoryUpdate(),
        memberUpdated: this.groupService.memberUpdated(),
      };
      const mode = tabReloadMode(previousTriggers, triggers);
      previousTriggers = triggers;
      const activeGroup = untracked(() => this.groupService.activeGroup());
      if (mode === 'silent' && !activeGroup.flag?.includes(INIT_VALUES.DEFAULT)) {
        if (this.loadInFlight) this.silentReloadPending = true;
        else untracked(() => this.reloadCartListSilently(activeGroup));
        return;
      }
      this.silentReloadPending = false;
      if (!activeGroup.flag?.includes(INIT_VALUES.DEFAULT)) {
        this.cartList.set([]);
      }
      untracked(() => this.loadCartList(activeGroup, false, true));
      this.cartVisible = false;
    });
    // Aktiven Filter nach jeder erfolgreichen Änderung neu anwenden (DIV-74, Review F-001): Die Services ersetzen bzw.
    // ergänzen Einträge in der gefilterten Liste, ohne die Filterkriterien zu prüfen – ein bearbeiteter Einkauf blieb sonst
    // sichtbar, obwohl er nicht mehr passt. Grundlage ist die vollständige Liste; Chip und Filter bleiben erhalten.
    effect(() => {
      this.cartService.cartUpdated();
      untracked(() => {
        if (this.filterMode()) {
          this.cartList.set(applyCartFilter(this.initCartList(), this.cartFilter));
        }
      });
    });
    // Label gelöschter Nutzer: jetzt und nach jedem Sprachwechsel (die neue Sprache ist dann geladen; DIV-124, Review F-002)
    const updateDeletedLabel = () => this.deletedLabel.set(this.translate.instant('global.user.deleted'));
    updateDeletedLabel();
    this.translate.onLangChange.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(updateDeletedLabel);
  }

  ngOnInit() {
    this.authService.user.subscribe(user => {
      if (user) {
        this.user = user;
        this.me.set({ id: user.id, userName: user.name });
      }
    })
    this.observeScrollHostSize();
  }

  /**
   * Das CDK misst die Größe des Scroll-Containers nur bei window-resize/orientationchange neu. Ändert sich die Höhe ohne
   * Fenster-Resize (Header wächst, Filter-Chip, Sprachwechsel), würde es mit veralteter Höhe rendern (DIV-79). Der
   * Container ist stabil; gemessen wird jeweils der aktuelle Viewport (fehlt im Lade-/Leerzustand).
   */
  private observeScrollHostSize() {
    const host = this.scrollHost?.nativeElement;
    if (!host) return; // nur ohne Template (Komponententests der Seitenlogik)
    const observer = new ResizeObserver(() => this.viewport?.checkViewportSize());
    observer.observe(host);
    this.destroyRef.onDestroy(() => observer.disconnect());
  }

  /**
   * Scroll-Handler im Template (innerhalb der Angular-Zone, damit `[disabled]` des Refreshers aktualisiert wird): Pull-to-
   * Refresh nur nahe am Listenanfang, nicht beim Hochscrollen mitten in der Liste.
   */
  onHostScroll() {
    this.isAtTop = (this.scrollHost?.nativeElement.scrollTop ?? 0) <= 100;
  }

  /**
   * Seiteninitiiertes Laden (DIV-115). Nur die letzte Ladung übernimmt Daten (`isCurrent` mit Generation, Gruppe und
   * Sitzung – auch überholte Ladungen derselben Gruppe werden verworfen) und beendet das Laden. Für die Platzhalter-
   * gruppe bleibt die Seite im Ladezustand, damit nie ein Empty State für eine unbekannte Gruppe erscheint.
   *
   * @param refresh nach Erfolg `triggerUpdate()` (Pull-to-Refresh)
   * @param showSpinner Ladezustand anzeigen (Tab-Laden, Retry); Pull-to-Refresh zeigt den Refresher und lässt die Liste stehen
   * @param onDone nach der Antwort dieser Anfrage, auch wenn sie inzwischen überholt ist (Refresher schließen)
   */
  private loadCartList(group: Group, refresh: boolean, showSpinner: boolean, onDone?: () => void) {
    const generation = ++this.loadGeneration;
    if (group.flag?.includes(INIT_VALUES.DEFAULT)) {
      this.isLoading = true;
      this.loadInFlight = false;
      onDone?.();
      return;
    }
    if (showSpinner) this.isLoading = true;
    this.loadInFlight = true;
    const sameSession = this.groupService.sessionGuard();
    const isCurrent = () => generation === this.loadGeneration
      && this.groupService.activeGroupId() === group.id && sameSession();
    this.cartService.getCartListByGroupId(group, refresh, ok => {
      onDone?.();
      if (generation !== this.loadGeneration) return;
      this.isLoading = false;
      this.resetFilterParams();
      this.finishLoad(group, ok, false);
    }, { isCurrent });
  }

  /**
   * Ende des aktuellen Ladevorgangs (DIV-135): ein zurückgestelltes stilles Neuladen folgt nach Erfolg und nach einem
   * fehlgeschlagenen *stillen* Ladevorgang (dessen Fehler ließ die Anzeige stehen; das spätere Ereignis soll nicht verloren
   * gehen, Codex-Review 3 F-002). Nach einem fehlgeschlagenen sichtbaren Ladevorgang bleibt der Fehlerzustand. Keine
   * Endlosschleife: jeder weitere Versuch braucht ein neues `memberUpdated`.
   */
  private finishLoad(group: Group, ok: boolean, silent: boolean) {
    this.loadInFlight = false;
    if (!this.silentReloadPending) return;
    this.silentReloadPending = false;
    if (ok || silent) this.reloadCartListSilently(group);
  }

  /**
   * Stilles Neuladen nach einer Mitgliederänderung (DIV-135, Phase 6a): kein Leeren, kein Ladezustand, ein Fehler lässt
   * die Liste stehen. Ein aktiver Filter bleibt und wird auf die neue Liste angewendet (wie nach `cartUpdated`).
   */
  private reloadCartListSilently(group: Group) {
    const generation = ++this.loadGeneration;
    this.loadInFlight = true;
    const sameSession = this.groupService.sessionGuard();
    const isCurrent = () => generation === this.loadGeneration
      && this.groupService.activeGroupId() === group.id && sameSession();
    this.cartService.getCartListByGroupId(group, false, ok => {
      if (generation !== this.loadGeneration) return;
      this.isLoading = false;
      if (this.filterMode()) {
        this.cartList.set(applyCartFilter(this.initCartList(), this.cartFilter));
      }
      this.finishLoad(group, ok, true);
    }, { silent: true, isCurrent });
  }

  /** Anzeigezustand der Seite (DIV-115): Laden, Inhalt, keine Filtertreffer, Empty State oder Ladefehler. */
  get viewState(): TabViewState {
    return tabViewState({
      loading: this.isLoading,
      confirmed: this.cartService.cartListConfirmed(),
      total: this.initCartList().length,
      visible: this.cartList().length,
    });
  }

  /** „Erneut versuchen“ im Fehlerzustand (DIV-115): lädt die aktive Gruppe wie beim Tab-Laden. */
  /** Tipp auf den Gruppennamen im Header: Gruppenauswahl als Bottom Sheet (DIV-116). */
  openGroupSelect(): Promise<void> {
    return openGroupSelectSheet(this.modalCtrl, this.groupService, this.translate);
  }

  retry() {
    this.loadCartList(this.groupService.activeGroup(), false, true);
  }

  /** CTA des Empty States (DIV-115): dieselbe Erstellen-Funktion wie der „+“-Button im Header. */
  openNewCart() {
    this.router.navigate(['domains', 'tabs', 'cartlist', 'new-edit']);
  }

  /** Sekundäraktion „Personen einladen“ im Empty State: nur für den Admin, der allein in der aktiven Gruppe ist. */
  canInvite(): boolean {
    return this.groupService.canInviteToActiveGroup();
  }

  /** „Personen einladen“: Einladungsansicht des Mitglieder-Sheets direkt, ohne Navigation; danach bleibt die Seite. */
  openInvite() {
    return openInviteSheetForActiveGroup(this.modalCtrl, this.groupService);
  }

  getTranslationKey() {
    let key = this.translate.instant('global.user.removed');
    return ` (${key.split(' ')[1]})`;
  }

  // TODO: Evtl. nur option in Filtermodal -> Gelöschte Nutzer -> if true -> filter carts?!
  toggleCartVisability() {
    if (!this.cartVisible) {
      this.cartList.set(this.initCartList());
      this.cartVisible = true;
    } else {
      this.cartList.update(carts => 
        carts.filter(cart => 
          cart.deleted === false
        )
      )
      this.cartVisible = false;
    }
  }

  resetFilterParams() {
    this.filterMode.set(false);
    this.filterTerm.set("");
    this.filterUserId.set(null);
    this.cartFilter = {};
    this.cartVisible = false;
  }
  
  /**
   * Pull-to-Refresh: lädt sofort; der Refresher schließt mit der Antwort dieser Anfrage (Erfolg oder Fehler, auch wenn
   * sie überholt ist), wie bei den Einkaufslisten (DIV-115). Leere Liste: Ladezustand zeigen – der Service hebt die
   * Bestätigung beim Start auf, sonst stünde bis zur Antwort der Fehlerzustand da (Implementierungsreview 2 F-002);
   * vorhandene Ausgaben bleiben stehen.
   */
  refreshCartList(event: CustomEvent) {
    this.loadCartList(this.groupService.activeGroup(), true, this.initCartList().length === 0,
      () => (event.target as HTMLIonRefresherElement).complete());
    this.resetFilterParams();
  }

  toggleDescriptionVisibility(index: number) {
    if (this.visibleItems.has(index)) {
      this.visibleItems.delete(index);
    } else {
      this.visibleItems.add(index);
    }
  }

  isDescriptionVisible(index: number): boolean {
    return this.visibleItems.has(index);
  }

  onDeleteCart(cart: Cart, slidingItem: IonItemSliding) {
    slidingItem.close();
    if (cart.settlementId) {
      this.onDeleteSettlement(cart);
      return;
    }
    this.alertCtrl.create({
      header: this.translate.instant('alerts.cart.delete.header'),
      message: this.translate.instant('alerts.cart.delete.message', { cartTitle: cart.title }),
      buttons: [{
        text: this.translate.instant('alerts.cart.delete.cancel'),
        role: "cancel"
      }, {
        text: this.translate.instant('alerts.cart.delete.ok'),
        handler: () => {
          this.loadingCtrl.create({
            message: this.translate.instant('alerts.cart.delete.loading')
          }).then(loadingEl => {
            loadingEl.present(),
            this.cartService.deleteCart(cart.id!)
            loadingEl.dismiss();
          })
        }
      }]
    }).then(alertEl => alertEl.present());
  }

  /**
   * Ausgleichszahlung löschen (DIV-74): immer beide Einkäufe über den Settlement-Endpoint. Gruppe und Anmelde-Sitzung
   * werden beim Bestätigen festgehalten; eine Antwort nach einem Wechsel verwirft der Service.
   */
  private onDeleteSettlement(cart: Cart) {
    this.alertCtrl.create({
      header: this.translate.instant('alerts.cart.delete_settlement.header'),
      message: this.translate.instant('alerts.cart.delete_settlement.message', { cartTitle: cart.title }),
      buttons: [{
        text: this.translate.instant('alerts.cart.delete.cancel'),
        role: 'cancel'
      }, {
        text: this.translate.instant('alerts.cart.delete.ok'),
        handler: () => {
          const group = this.groupService.activeGroup();
          const sameSession = this.groupService.sessionGuard();
          const isCurrent = () => this.groupService.activeGroupId() === group.id && sameSession();
          this.cartService.deleteSettlementPayment(cart.settlementId!, group, isCurrent);
        }
      }]
    }).then(alertEl => alertEl.present());
  }

  /**
   * Wischaktion „Bearbeiten“: normale Einkäufe im Formular, Einkäufe einer Ausgleichszahlung im Settlement-Sheet
   * (DIV-74), vorbelegt aus dem Cart-Paar der vollständigen Liste. Fehlt der Partner-Cart (veraltete Liste), wird still
   * neu geladen und ein Hinweis gezeigt.
   */
  editCart(cart: Cart, slidingItem: IonItemSliding) {
    slidingItem.close();
    if (!cart.settlementId) {
      this.router.navigate(['domains', 'tabs', 'cartlist', 'new-edit', cart.id?.toString()]);
      return;
    }
    const settlement = settlementEditData(cart, this.initCartList());
    if (!settlement) {
      const group = this.groupService.activeGroup();
      const sameSession = this.groupService.sessionGuard();
      this.alertService.showErrorAlert(
        this.translate.instant('alerts.cart.settlement_not_found.header'),
        this.translate.instant('alerts.cart.settlement_not_found.message')
      );
      this.cartService.getCartListByGroupId(group, true, undefined, {
        silent: true, isCurrent: () => this.groupService.activeGroupId() === group.id && sameSession(),
      });
      return;
    }
    this.openSettlementSheet(settlement);
  }

  /** Sliding-Aktion „Duplizieren“ (DIV-73): Neuanlage mit den Werten dieser Ausgabe, angelegt wird erst beim Speichern. */
  duplicateCart(cart: Cart, slidingItem: IonItemSliding) {
    slidingItem.close();
    this.router.navigate(['domains', 'tabs', 'cartlist', 'new-edit'], { queryParams: { duplicateOf: cart.id } });
  }

  /** Menüpunkt „Download“: Export-Dialog als Bottom Sheet (DIV-68). */
  async openExportDialog() {
    const exporting = signal(false);
    const modal = await this.modalCtrl.create(exportDialogModalOptions(this.activeGroup, exporting));
    await modal.present();
  }

  /** Schnellfilter per Tipp auf die Kategorie eines Einkaufs: Chip mit dem Anzeigenamen der Kategorie (DIV-74). */
  onFilterCategory(cart: Cart) {
    this.onFilter({ category: [cart.categoryDto.name] }, categoryLabel(cart.categoryDto, key => this.translate.instant(key)));
  }

  /**
   * Schnellfilter per Tipp auf den Ersteller eines Einkaufs: gefiltert wird über die User-ID (DIV-124: Anzeigenamen sind
   * nicht eindeutig), Chip und Zusammenfassung zeigen das aktuelle Label (`filterName`, `filterSuffix`).
   */
  onFilterUser(cart: Cart) {
    const wasActive = this.filterMode();
    this.onFilter({ userId: [cart.userDto.id] }, this.creatorName(cart));
    if (!wasActive) this.filterUserId.set(cart.userDto.id);
  }

  /**
   * Schnellfilter mit genau einem Kriterium (Ersteller oder Kategorie); erneuter Tipp hebt ihn auf. Gefiltert wird über
   * den gespeicherten Wert; `label` ist nur die Anzeige im Chip (DIV-74: die Settlement-Kategorie in der App-Sprache).
   */
  onFilter(filter: CartFilter, label: string) {
    this.cartFilter = {};
    if (!this.filterMode()) {
      this.filterMode.set(true);
      this.cartList.update(carts => applyCartFilter(carts, filter));
      this.cartFilter = filter;
      this.filterTerm.set(label);
    } else {
      // this.cartService.getCartListByGroupId(this.activeGroup);
      this.resetFilterParams();
      this.cartList.set(this.initCartList());
    }
  }
  
  deleteFilter() {
    // this.cartService.getCartListByGroupId(this.activeGroup);
    this.resetFilterParams();
    this.cartList.set(this.initCartList());
  }

  /**
   * Menüpunkt „Ausgleichszahlung“: Bottom Sheet (DIV-70). Das Sheet speichert selbst über CartService und schließt
   * erst nach Erfolg; `saving` sperrt das Schließen, solange der Request läuft. Bei geänderten Eingaben (`dirty`) fragt
   * das Schließen über X, Backdrop oder Hardware-Back vorher nach (confirmDiscard).
   */
  async openSettlementSheet(settlement?: SettlementEditData) {
    const saving = signal(false);
    const dirty = signal(false);
    const modal = await this.modalCtrl.create(settlementSheetModalOptions({
      saving,
      dirty,
      confirmDiscard: () => this.confirmDiscard(),
      dismiss: modalId => this.modalCtrl.dismiss(undefined, 'cancel', modalId),
      settlement,
    }));
    await modal.present();
  }

  /** Laufende Rückfrage „Eingaben verwerfen?“; gleichzeitige Auslöser (z. B. Doppel-Tipp) teilen sich einen Alert. */
  private discardConfirmation: Promise<boolean> | null = null;

  /** Rückfrage vor dem Verwerfen der Ausgleichszahlung: true nur bei „Verwerfen“. */
  confirmDiscard(): Promise<boolean> {
    if (!this.discardConfirmation) {
      this.discardConfirmation = this.askDiscard().finally(() => this.discardConfirmation = null);
    }
    return this.discardConfirmation;
  }

  private async askDiscard(): Promise<boolean> {
    const alert = await this.alertCtrl.create({
      header: this.translate.instant('domains.spendings.overlay.settlementpayment.discard.header'),
      message: this.translate.instant('domains.spendings.overlay.settlementpayment.discard.message'),
      buttons: [
        { text: this.translate.instant('domains.spendings.overlay.settlementpayment.discard.btn_continue'), role: 'cancel' },
        { text: this.translate.instant('domains.spendings.overlay.settlementpayment.discard.btn_discard'), role: 'destructive' },
      ],
    });
    await alert.present();
    const { role } = await alert.onDidDismiss();
    return role === 'destructive';
  }

  /**
   * Menüpunkt „Filter“ und Filter-Chip: Filter als Bottom Sheet (DIV-71). Das Sheet bearbeitet eine Kopie des
   * angewendeten Filters; übernommen wird nur bei „Filter anwenden“ und nur, wenn aktive Gruppe und Anmelde-Sitzung
   * noch dieselben sind (sonst wurde die Liste inzwischen neu geladen und der Filter zurückgesetzt).
   */
  async openFilterSheet() {
    const groupId = this.groupService.activeGroupId();
    const sameSession = this.groupService.sessionGuard();
    const draft: CartFilter = {
      ...this.cartFilter,
      category: this.cartFilter.category?.slice(),
      userId: this.cartFilter.userId?.slice(),
    };
    const modal = await this.modalCtrl.create(filterSheetModalOptions(draft));

    modal.onDidDismiss<CartFilter>().then(({ data, role }) => {
      if (role !== FILTER_SHEET_APPLY_ROLE || !data) return;
      if (this.groupService.activeGroupId() !== groupId || !sameSession()) return;
      this.filterCarts(data);
      this.cartFilter = data;
    });

    await modal.present();
  }

  filterCarts(cartFilter: CartFilter) {
    if (Object.values(cartFilter).every(field => field == null)) {
      this.resetFilterParams();
      this.cartList.set(this.initCartList());
      return;
    }

    // Zeitraum nach Kalendertag, wie die Liste ihn anzeigt (purchaseDayOf), beide Grenzen einschließlich – siehe
    // applyCartFilter. Ein Vergleich mit Uhrzeit schloss Carts am Enddatum aus („bis“ war lokale Mitternacht).
    this.filterTerm.set('');
    this.filterUserId.set(null);
    // Merken, damit der Filter nach jeder erfolgreichen Änderung neu angewendet werden kann (DIV-74)
    this.cartFilter = cartFilter;
    this.cartList.set(applyCartFilter(this.initCartList(), cartFilter));

    this.filterMode.set(true);
  }
}
