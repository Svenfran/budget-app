import { Component, effect, Inject, NgZone, OnDestroy, signal, untracked } from '@angular/core';
import {Subscription } from 'rxjs';
import { AuthService } from './auth/auth.service';
import { Router } from '@angular/router';
import { User } from './auth/user';
import { WebSocketService } from './service/websocket.service';
import { GroupService } from './service/group.service';
import { Group } from './model/group';
import { AlertController, isPlatform, LoadingController, MenuController, ModalController, NavController, Platform } from '@ionic/angular';
import { App } from '@capacitor/app';
import { Keyboard } from '@capacitor/keyboard';
import { PluginListenerHandle } from '@capacitor/core';
import { ChangeGroupOwnerDto } from './groupmembers/model/change-group-owner-dto';
import {
  applyMemberAddedToOverview, applyMemberRemovedFromOverview, applyMembersChange, applyOwnerChange,
  applyOwnerChangeToOverview, GroupMembersEvent, applyGroupUpdate, GroupUpdateEvent, startDateField,
} from './service/group-events';
import { CategoryDto } from './model/category-dto';
import { CategoryService } from './service/category.service';
import { INIT_NUMBERS, INIT_VALUES } from './constants/default-values';
import { HealthCheckService } from './service/healthcheck.service';
import { TranslateService } from '@ngx-translate/core';
import { LanguageService } from './service/language.service';
import { ThemeService } from './service/theme.service';
import { ShoppinglistService } from './domains/shoppinglist/service/shoppinglist.service';
import { isLongBackground, ResyncThrottle } from './service/resync-throttle';
import { KeyboardOffset, offsetMinusViewportShift, visibleAreaInsets } from './service/keyboard-offset';
import { openGroupFormSheet } from './groupoverview/group-form-sheet/group-form-sheet-options';
import { openGroupJoinSheet } from './components/group-join-sheet/group-join-sheet-options';
import { groupSelectGuard } from './components/group-select-sheet/group-select-sheet-options';
import { openAfterMenuClose } from './components/side-menu-action';
import { groupIcon, GroupIcon } from './components/group-select-sheet/group-select-items';
import { AppUpdateService, UpdateState } from './service/app-update.service';
import { sameUpdateTarget } from './service/app-update';
import { AndroidAppConfigDto } from './model/app-config-dto';
import { ExternalUrlOpener, OPEN_EXTERNAL_URL } from './service/external-url';
import { AlertService } from './service/alert.service';
import { UpdateRequiredHint } from './components/update-required/update-required.component';

@Component({
  selector: 'app-root',
  templateUrl: 'app.component.html',
  styleUrls: ['app.component.scss'],
  standalone: false,
})
export class AppComponent implements OnDestroy {
  private userSub?: Subscription;
  public shoppingLists: Group[] = [];
  public sideNavGroups = this.groupService.groupsSideNav;
  public groupOverviewList = this.groupService.groupOverviewList;
  public groupMembers = this.groupService.groupMembers;
  public user!: User;
  public isOpen: boolean = false;
  public activeGroup = this.groupService.activeGroup();
  private connectedUserId: number | null = null;
  /** `connect()` für `connectedUserId` wurde aufgerufen (und seitdem kein `disconnect()`); DIV-153 verbindet ggf. später. */
  private socketRequested = false;
  /** Sync wurde wegen der Update-Sperre (DIV-153) bei angemeldetem Nutzer angehalten: bei Aufhebung nachholen. */
  private syncPaused = false;
  // Stiller Resync der live-gesyncten Daten nach Reconnect / längerem Hintergrund (DIV-36)
  private resyncThrottle = new ResyncThrottle(
    () => this.resyncLiveData(),
    () => this.webSocketService.isConnected(),
    INIT_NUMBERS.RESYNC_MIN_INTERVAL_MS,
  );
  private reconnectedSub?: Subscription;
  private appStateListeners: Promise<PluginListenerHandle>[] = [];
  private keyboardListeners: Promise<PluginListenerHandle>[] = [];
  private removeResizeListener?: () => void;
  private pausedAt: number | null = null;
  private backButtonSubscription: any;
  private updateBackButtonSubscription: any;
  /** Update-Zustand (DIV-153) für Pflichtscreen und Dialog. */
  public readonly updateState = this.appUpdate.state;
  /** Hinweis im Pflichtscreen (Download-Seite nicht geöffnet, Prüfung fehlgeschlagen) und laufende erneute Prüfung. */
  public readonly requiredHint = signal<UpdateRequiredHint>(null);
  public readonly rechecking = signal(false);
  /** Offener optionaler Dialog und die Zielversion, für die er geöffnet wurde (Codex-Review 5 F-002). */
  private optionalAlert: { target: AndroidAppConfigDto; el: HTMLIonAlertElement | null } | null = null;
  public backendStatus = this.healthService.backendStatus;

  constructor(
    private authService: AuthService,
    private router: Router,
    private webSocketService: WebSocketService,
    private groupService: GroupService,
    private loadingCtrl: LoadingController,
    private alertCtrl: AlertController,
    private modalCtrl: ModalController,
    private menuCtrl: MenuController,
    private platform: Platform,
    private navCtrl: NavController,
    private categoryService: CategoryService,
    private healthService: HealthCheckService,
    private translate: TranslateService,
    // nicht im Template genutzt: früh injiziert, damit die gespeicherte Sprache schon beim Start gilt
    private langService: LanguageService,
    private themeService: ThemeService,
    private shoppinglistService: ShoppinglistService,
    private ngZone: NgZone,
    private appUpdate: AppUpdateService,
    private alertService: AlertService,
    @Inject(OPEN_EXTERNAL_URL) private openExternalUrl: ExternalUrlOpener
  ) {
    this.initializeApp();

    // Update-Sperre (DIV-153): Live-Sync anhalten bzw. nach Aufhebung wieder aufnehmen. `required` wird mitverfolgt, weil
    // ein Restore, der erst nach dem Login eine Sperre liefert, `syncBlocked` nicht ändert (vorher schon „ungeklärt")
    effect(() => {
      const blocked = this.appUpdate.syncBlocked();
      const required = this.appUpdate.state().kind === 'required';
      untracked(() => blocked ? this.pauseSync(required) : this.resumeSync());
    });

    // Update-Hinweise (DIV-153): optionalen Dialog an den Zustand binden, Pflichtscreen-Hinweis zurücksetzen
    effect(() => {
      const state = this.appUpdate.state();
      const prompt = this.appUpdate.autoPrompt();
      untracked(() => {
        if (state.kind !== 'required') this.requiredHint.set(null);
        this.syncOptionalAlert(state, prompt);
      });
    });

    effect(() => {
      this.activeGroup = this.groupService.activeGroup();
      if (this.healthService.backendStatus() === INIT_VALUES.HEALTH_UP && this.router.url.includes(INIT_VALUES.SERVER_UNAVAILABLE)) {
        this.router.navigateByUrl('/domains/tabs/overview', { replaceUrl: true });
      }
    });
  }

  setActiveGroup(group: Group) {
    this.groupService.setActiveGroup(group);
  }

  /** Icon der Gruppe im Seitenmenü: dieselbe Regel wie Auswahl-Sheet und Header-Chip (`groupIcon`, DIV-127). */
  groupIconOf(group: Group): GroupIcon {
    return groupIcon(this.groupOverviewList().find(gr => gr.id === group.id)?.memberCount);
  }

  /**
   * Seitenmenü „Gruppe erstellen“: dasselbe Bottom Sheet wie in der Gruppenübersicht, mit Währungsauswahl (DIV-77); erst
   * nach geschlossenem Menü (DIV-127). Kontext beim Tipp erfassen, vor dem ersten await (openAfterMenuClose).
   */
  onCreateGroup() {
    const isCurrent = groupSelectGuard(this.groupService);
    return openAfterMenuClose(this.menuCtrl, isCurrent,
      ctx => openGroupFormSheet(this.modalCtrl, { mode: 'create', saving: signal(false) }, ctx));
  }

  /** Seitenmenü „Gruppe beitreten“ (DIV-127): Beitritts-Sheet erst nach geschlossenem Menü, Kontext beim Tipp. */
  onJoinGroup() {
    const isCurrent = groupSelectGuard(this.groupService);
    return openAfterMenuClose(this.menuCtrl, isCurrent, ctx => openGroupJoinSheet(this.modalCtrl, ctx, this.translate));
  }

  onCreateCategory() {
    this.alertCtrl.create({
      header: this.translate.instant('alerts.category.new.header'),
      buttons: [{
        text: this.translate.instant('alerts.category.new.cancel'),
        role: "cancel"
      }, {
        text: this.translate.instant('alerts.category.new.ok'),
        handler: (data) => {
          this.loadingCtrl.create({
            message: this.translate.instant('alerts.category.new.loading')
          }).then(loadingEl => {
            if (!data) return;
            const trimmedCategoryName = data.categoryName.trim();
            if (trimmedCategoryName === "") return;

            const newCategory: CategoryDto = {
              name: trimmedCategoryName,
              groupId: this.activeGroup.id
            };
            this.categoryService.addCategory(newCategory);
            loadingEl.dismiss();
          })
        }
      }],
      inputs: [
        {
          name: "categoryName",
          placeholder: this.translate.instant('alerts.category.new.placeholder'),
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

  async initializeApp() {
    // Dark Mode und Sprache stellt man seit DIV-112 (Phase 5) im Profil ein; hier wird nur die gespeicherte Wahl angewendet
    this.platform.ready().then(() => this.themeService.init());
    // Update-Hinweise (DIV-153): gespeicherten Stand lesen und prüfen, ohne zu warten; bis zur Klärung bleibt der
    // Live-Sync über `syncBlocked` aus (kein Zeitlimit, das eine gespeicherte Sperre umgehen könnte)
    void this.appUpdate.restore();
    void this.appUpdate.check();
    this.initBackButton();
    this.initUser();
    this.initResync();
    this.initKeyboardOffset();
  }

  initUser() {
    if (this.userSub) {
      this.userSub.unsubscribe();
    }

    this.userSub = this.authService.user.subscribe(user => {
      if (!user) {
        // Logout (manuell, Auto-Logout, Konto löschen …): Verbindung trennen
        if (this.connectedUserId !== null) {
          this.connectedUserId = null;
          this.syncPaused = false;
          this.resyncThrottle.reset();
          this.disconnectSocket();
        }
        return;
      }

      this.user = user;
      if (user.id !== this.connectedUserId) {
        if (this.connectedUserId !== null) {
          this.resyncThrottle.reset();
          this.disconnectSocket();
        }
        this.connectedUserId = user.id;
        // Login während einer bekannten Sperre: was ab jetzt verpasst wird, holt der Resync bei Aufhebung nach
        this.syncPaused = this.appUpdate.state().kind === 'required';
        this.subscribeToTopics();
        // während der Update-Sperre (DIV-153) nicht verbinden; resumeSync() verbindet nach der Aufhebung
        if (!this.appUpdate.syncBlocked()) this.connectSocket();
      }
      this.groupService.getGroupsForSideNav();
      this.groupService.getGroupsForOverview();
      this.healthService.getHealthStatus();
    });
  }

  /** Auslöser für den stillen Resync: jedes Wiederverbinden und ein Resume nach längerem Hintergrund. */
  private initResync() {
    this.reconnectedSub = this.webSocketService.reconnected$.subscribe(() => {
      // Update-Prüfung nachholen, falls die letzte fehlschlug (DIV-153)
      this.appUpdate.checkIfPending();
      if (this.appUpdate.syncBlocked()) return;
      // ausstehende Haken sofort nachsenden, ungedrosselt (DIV-84)
      if (this.connectedUserId !== null) this.shoppinglistService.retryPendingCompletions();
      this.resyncThrottle.request();
    });
    this.appStateListeners = [
      App.addListener('pause', () => this.pausedAt = Date.now()),
      App.addListener('resume', () => this.ngZone.run(() => this.onResume())),
    ];
  }

  private onResume() {
    const longBackground = isLongBackground(this.pausedAt, Date.now(), INIT_NUMBERS.RESYNC_AFTER_BACKGROUND_MS);
    this.pausedAt = null;
    // Update-Prüfung (DIV-153) auch ohne Anmeldung, gedrosselt bzw. sofort nach einem Fehler
    this.appUpdate.checkOnResume();
    if (this.connectedUserId === null) return;
    // während der Update-Sperre kein Reconnect, kein Nachsenden, kein Resync (DIV-153)
    if (this.appUpdate.syncBlocked()) return;
    // WebSocket nach gescheitertem Token-Refresh (Backoff läuft) sofort neu versuchen (DIV-65)
    this.webSocketService.reconnectNow();
    // ausstehende Haken sofort nachsenden, ungedrosselt (DIV-84)
    this.shoppinglistService.retryPendingCompletions();
    // einzelne unsichtbare Abfrage, unabhängig von Verbindung und Drossel; aktualisiert nur backendStatus
    this.healthService.getHealthStatus();
    if (longBackground) {
      this.resyncThrottle.request();
    }
  }

  /**
   * WebSocket für den angemeldeten Nutzer verbinden (DIV-65: vor jedem (Re-)Connect gültigen Access Token holen). Mit
   * `resyncOnConnect` meldet schon der erste Connect `reconnected$` und löst so den Resync nach den Subscriptions aus.
   */
  private connectSocket(resyncOnConnect = false) {
    this.socketRequested = true;
    this.webSocketService.connect(() => this.authService.webSocketAuthorization(), { reportFirstConnect: resyncOnConnect });
  }

  private disconnectSocket() {
    this.socketRequested = false;
    this.webSocketService.disconnect();
  }

  /**
   * Update-Sperre (DIV-153): Verbindung trennen und Resync verwerfen; Haken pausiert der ShoppinglistService selbst. Nur
   * eine bekannte Pflicht (`required`) merkt den Resync vor – solange der Start nur ungeklärt ist, lädt der Login ohnehin.
   */
  private pauseSync(required: boolean) {
    if (this.connectedUserId === null) return;
    if (required) this.syncPaused = true;
    this.resyncThrottle.reset();
    if (this.socketRequested) this.disconnectSocket();
  }

  /**
   * Aufhebung der Update-Sperre (DIV-153): für die aktuelle Sitzung verbinden und ausstehende Haken nachsenden. War der
   * Sync angehalten, meldet der erste Connect `reconnected$`: der Resync läuft so erst, wenn die Subscriptions stehen
   * (Codex-Implementierungsreview F-003), und nicht zusätzlich sofort (die Drossel wurde beim Anhalten zurückgesetzt).
   */
  private resumeSync() {
    if (this.connectedUserId === null) return;
    const paused = this.syncPaused;
    this.syncPaused = false;
    if (!this.socketRequested) this.connectSocket(paused);
    else if (paused) this.resyncThrottle.request();
    this.shoppinglistService.retryPendingCompletions();
  }

  /**
   * Lädt die live-gesyncten Daten still neu (kein Leeren, kein Spinner, Fehler behalten den alten Stand): Gruppen,
   * Übersicht, Einkaufslisten der aktiven Gruppe und – falls geöffnet – die Mitglieder. Carts, Kategorien und
   * Statistiken nicht (nicht live-gesynct). Antworten aus einer inzwischen beendeten Anmelde-Sitzung (Logout/Login,
   * auch desselben Nutzers) bzw. für eine andere aktive Gruppe werden verworfen.
   */
  private resyncLiveData() {
    if (this.connectedUserId === null) return;
    const sameSession = this.groupService.sessionGuard();

    this.groupService.getGroupsForSideNav({ silent: true, isCurrent: sameSession });
    this.groupService.getGroupsForOverview({ silent: true, isCurrent: sameSession });

    const group = this.groupService.activeGroup();
    if (!group.flag?.includes(INIT_VALUES.DEFAULT)) {
      this.shoppinglistService.getShoppingListsWithItems(group, undefined, {
        silent: true,
        isCurrent: () => sameSession() && this.groupService.activeGroup().id === group.id,
      });
    }

    // DIV-135: Liste der aktiven Gruppe mit Vergleich der Mitgliedschaftsbeginne (Entscheidung im GroupService)
    this.groupService.resyncGroupMembers(sameSession);
  }

  /**
   * Setzt `--keyboard-offset` (global.scss) auf den von der Tastatur verdeckten Teil der WebView, damit Bottom Sheets
   * mit Eingabefeld über der Tastatur stehen – ab dem zweiten Öffnen synchron mit der Tastatur-Animation,
   * beim ersten Öffnen nach dem Einblenden (Geräteverhalten wird dabei gemessen, siehe KeyboardOffset).
   * Alerts richten sich dagegen direkt nach dem sichtbaren Bereich (`--alert-inset-top/-bottom`, visibleAreaInsets,
   * DIV-121): ohne Messung und sofort, auch beim ersten Öffnen.
   * Hat die WebView den sichtbaren Bereich zum fokussierten Feld hochgeschoben (`visualViewport.offsetTop`), wird diese
   * Verschiebung abgezogen, sonst stünden die Bottom Sheets zu hoch (DIV-70, offsetMinusViewportShift).
   */
  private initKeyboardOffset() {
    if (!isPlatform('capacitor')) return;
    const root = document.documentElement;
    const keyboardOffset = new KeyboardOffset(window.innerHeight, window.innerWidth);
    // zuletzt von KeyboardOffset gelieferter Offset (null: Tastatur zu oder Verhalten noch unbekannt)
    let baseOffset: number | null = null;
    const applyOffset = () => {
      if (baseOffset === null) return;
      const shifted = offsetMinusViewportShift(baseOffset, window.visualViewport?.offsetTop ?? 0);
      root.style.setProperty('--keyboard-offset', `${shifted}px`);
    };
    // Alerts (DIV-121): Abstände aus dem sichtbaren Bereich, bei jeder Änderung sofort
    const applyAlertInsets = () => {
      const viewport = window.visualViewport;
      if (!viewport) return;
      const insets = visibleAreaInsets(window.innerHeight, viewport.offsetTop, viewport.height);
      root.style.setProperty('--alert-inset-top', `${insets.top}px`);
      root.style.setProperty('--alert-inset-bottom', `${insets.bottom}px`);
    };
    const setOffset = (px: number | null) => {
      if (px === null) return;
      baseOffset = px;
      applyOffset();
    };
    this.keyboardListeners = [
      Keyboard.addListener('keyboardWillShow', info => setOffset(keyboardOffset.willShow(info.keyboardHeight))),
      Keyboard.addListener('keyboardDidShow', info => setOffset(keyboardOffset.didShow(info.keyboardHeight, window.innerHeight))),
      Keyboard.addListener('keyboardWillHide', () => {
        keyboardOffset.willHide();
        baseOffset = null;
        root.style.removeProperty('--keyboard-offset');
      }),
      Keyboard.addListener('keyboardDidHide', () => keyboardOffset.didHide(window.innerHeight)),
    ];
    // Größenänderung: bei offener Tastatur neu messen (die WebView wird ggf. erst nach keyboardDidShow verkleinert), bei
    // geschlossener Tastatur nach einer Drehung die Höhe ohne Tastatur aktualisieren (KeyboardOffset.viewportResized)
    const onResize = () => {
      setOffset(keyboardOffset.viewportResized(window.innerWidth, window.innerHeight));
      applyAlertInsets();
    };
    // Verschiebung des sichtbaren Bereichs (hoch beim Fokussieren, zurück per Wischen): Offset nachführen
    const onViewportScroll = () => {
      applyOffset();
      applyAlertInsets();
    };
    // Größe des sichtbaren Bereichs (Tastatur unter Edge-to-Edge ändert nur ihn, nicht das Fenster)
    const onViewportResize = () => applyAlertInsets();
    window.addEventListener('resize', onResize);
    window.visualViewport?.addEventListener('scroll', onViewportScroll);
    window.visualViewport?.addEventListener('resize', onViewportResize);
    applyAlertInsets();
    this.removeResizeListener = () => {
      window.removeEventListener('resize', onResize);
      window.visualViewport?.removeEventListener('scroll', onViewportScroll);
      window.visualViewport?.removeEventListener('resize', onViewportResize);
    };
  }

  initBackButton() {
    if (this.backButtonSubscription) {
      this.backButtonSubscription.unsubscribe();
    }
    this.updateBackButtonSubscription?.unsubscribe();
    // Pflichtscreen (DIV-153): vor allen anderen Handlern (Overlays 100, Formular 50, App 10) – Back beendet die App
    // statt zu navigieren oder ein Overlay darunter zu schließen
    this.updateBackButtonSubscription = this.platform.backButton.subscribeWithPriority(1000, processNext => {
      if (this.appUpdate.state().kind === 'required') {
        this.exitApp();
        return;
      }
      processNext();
    });

    this.backButtonSubscription = this.platform.backButton.subscribeWithPriority(10, () => {
      const currentUrl = this.router.url;
      const pattern = new RegExp('auth|domains/tabs/overview|onboarding');

      if (pattern.test(currentUrl)) {
        App.exitApp();
      } 
      
      this.navCtrl.back();
    });

  }

  private exitApp() {
    App.exitApp();
  }

  /** Pflichtscreen „Jetzt aktualisieren": Download-Seite extern öffnen; scheitert das, Hinweis im Screen. */
  async onRequiredUpdate() {
    const url = this.appUpdate.state().target?.downloadUrl;
    if (!url) return;
    this.requiredHint.set(null);
    if (!(await this.openExternalUrl(url))) this.requiredHint.set('open_failed');
  }

  /** Pflichtscreen „Erneut prüfen": eine Prüfung (kein Polling); eine gelungene ohne Sperre blendet den Screen aus. */
  async onRequiredRecheck() {
    if (this.rechecking()) return;
    this.rechecking.set(true);
    this.requiredHint.set(null);
    const result = await this.appUpdate.check();
    this.rechecking.set(false);
    if (result === 'error') this.requiredHint.set('recheck_failed');
  }

  /**
   * Optionaler Dialog (DIV-153, Codex-Review 5 F-002): ein offener Dialog gilt nur für seine Zielversion. Ist der
   * Zustand nicht mehr `optional` mit genau diesem Ziel (kein Update, Pflicht, andere Version), wird er geschlossen;
   * danach entscheidet `autoPrompt` über einen neuen.
   */
  private syncOptionalAlert(state: UpdateState, prompt: AndroidAppConfigDto | null) {
    const open = this.optionalAlert;
    if (open && !(state.kind === 'optional' && sameUpdateTarget(state.target, open.target))) {
      this.optionalAlert = null;
      void open.el?.dismiss();
    }
    if (!this.optionalAlert && prompt) void this.showOptionalAlert(prompt);
    // schon offen für dieses Ziel (z. B. manuelle Prüfung während des automatischen Dialogs): Anforderung erledigt
    else if (this.optionalAlert && prompt) this.appUpdate.markPrompted(prompt.latestVersionCode);
  }

  /**
   * Die Buttons nutzen nur die Werte des Dialogs: „Später" stellt genau seine Version zurück (auch verspätet; ein
   * älterer Code überschreibt keinen neueren), „Jetzt aktualisieren" eines inzwischen ersetzten Dialogs öffnet nichts.
   * Schließen ohne Wahl (Hardware-Back) zählt nicht als „Später" (kein `role: 'cancel'`).
   */
  private async showOptionalAlert(target: AndroidAppConfigDto) {
    const entry: { target: AndroidAppConfigDto; el: HTMLIonAlertElement | null } = { target, el: null };
    this.optionalAlert = entry;
    this.appUpdate.markPrompted(target.latestVersionCode);
    const alert = await this.alertCtrl.create({
      header: this.translate.instant('app_update.optional.header'),
      message: this.translate.instant('app_update.optional.message', { version: target.latestVersion }),
      backdropDismiss: false,
      buttons: [
        {
          text: this.translate.instant('app_update.action.later'),
          role: 'later',
          handler: () => this.appUpdate.defer(target.latestVersionCode),
        },
        {
          text: this.translate.instant('app_update.action.update'),
          handler: () => {
            if (this.optionalAlert === entry) void this.openFromOptionalAlert(target.downloadUrl);
          },
        },
      ],
    });
    if (this.optionalAlert !== entry) return; // inzwischen ersetzt oder geschlossen
    entry.el = alert;
    alert.onDidDismiss().then(() => {
      if (this.optionalAlert === entry) this.optionalAlert = null;
    });
    await alert.present();
  }

  private async openFromOptionalAlert(url: string) {
    if (!(await this.openExternalUrl(url))) {
      this.alertService.showToast(this.translate.instant('app_update.open_failed', { url }));
    }
  }

  onLogout() {
    this.authService.logout();
    this.router.navigateByUrl("/auth", { replaceUrl: true });
  }

  ngOnDestroy() {
    this.userSub?.unsubscribe();
    this.reconnectedSub?.unsubscribe();
    this.updateBackButtonSubscription?.unsubscribe();
    this.resyncThrottle.reset();
    this.appStateListeners.forEach(listener => listener.then(handle => handle.remove()));
    this.keyboardListeners.forEach(listener => listener.then(handle => handle.remove()));
    this.removeResizeListener?.();
  }

  subscribeToTopics() {
    this.webSocketService.subscribe<GroupUpdateEvent>(
      `/user/notification/update-group`,
      data => {
        // Name und Währung (DIV-77) in Seitenleiste, Übersicht und aktiver Gruppe
        this.sideNavGroups.update(groups => applyGroupUpdate(groups, data));
        this.groupOverviewList.update(groups => applyGroupUpdate(groups, data));

        if (this.activeGroup.id === data.id) {
          this.groupService.setActiveGroup(applyGroupUpdate([this.activeGroup], data)[0]);
        }
      },
      { owner: 'app' }
    );

    this.webSocketService.subscribe<Group>(
      `/user/notification/delete-group`,
      data => {
        this.sideNavGroups.update(groups => 
          groups.filter(group => group.id !== data.id)
        );
        // ein laufender Gruppenabruf mit älterem Stand darf diese Änderung nicht überschreiben (DIV-112)
        this.groupService.markGroupsChanged();

        this.groupOverviewList.update(groups => 
          groups.filter(group => group.id !== data.id)
        );
        
        if (this.activeGroup.id === data.id) {
          this.groupService.updateActiveGroup(this.sideNavGroups(), this.activeGroup);
        }

        // nur aus einer schon vollständig geladenen Liste auf „keine Gruppe“ schließen; vor dem ersten Laden entscheidet
        // der laufende Abruf (er wird wegen markGroupsChanged neu gestartet; Codex-Implementierungsreview 3, F-001)
        if (this.sideNavGroups().length === 0 && this.groupService.groupsLoaded()) {
          this.groupService.enterNoGroupsState();
        }
      },
      { owner: 'app' }
    );

    this.webSocketService.subscribe<GroupMembersEvent>(
      `/user/notification/remove-group-member`,
      parsedData => {
        console.log(parsedData);
        // Übersicht und offene Mitgliederliste (DIV-80) über pure Funktionen (group-events.ts)
        this.groupOverviewList.update(groups => applyMemberRemovedFromOverview(groups, parsedData, this.user?.id));
        this.groupMembers.update(groupMembers => applyMembersChange(groupMembers, parsedData));

        if (parsedData.updatedMember.id === this.user?.id) {
          this.sideNavGroups.update(
            groups => groups.filter(group => group.id !== parsedData.id)
          );
          this.groupService.markGroupsChanged();
          this.groupService.updateActiveGroup(this.sideNavGroups(), this.activeGroup);
        }

        // nur aus einer schon vollständig geladenen Liste auf „keine Gruppe“ schließen; vor dem ersten Laden entscheidet
        // der laufende Abruf (er wird wegen markGroupsChanged neu gestartet; Codex-Implementierungsreview 3, F-001)
        if (this.sideNavGroups().length === 0 && this.groupService.groupsLoaded()) {
          this.groupService.enterNoGroupsState();
        }
        // Entfernen eines anderen Mitglieds der aktiven Gruppe: Übersicht und Ausgaben still neu laden (DIV-135, 6b)
        this.groupService.refreshAfterMemberRemoved(parsedData, this.user);
      },
      { owner: 'app' }
    );
    
    this.webSocketService.subscribe<GroupMembersEvent>(
      `/user/notification/add-group-member`,
      parsedData => {
        console.log(parsedData);
        const group: Group = {
          id: parsedData.id, name: parsedData.name, dateCreated: parsedData.dateCreated, currencyCode: parsedData.currencyCode,
          ...startDateField(parsedData.startDate),
        };
        // Übersicht (inkl. ownerId) und offene Mitgliederliste (DIV-80) über pure Funktionen (group-events.ts)
        this.groupOverviewList.update(groups => applyMemberAddedToOverview(groups, parsedData, this.user?.id));
        this.groupMembers.update(groupMembers => applyMembersChange(groupMembers, parsedData));

        // wie in der Übersicht nicht doppelt aufnehmen (z. B. nach einem Resync vor dem Event)
        if (parsedData.updatedMember.id === this.user?.id && !this.sideNavGroups().some(g => g.id === group.id)) {
          this.sideNavGroups.update(groups => [...groups, group]);
          this.groupService.markGroupsChanged();
        }

        if (this.router.url.includes(INIT_VALUES.ONBOARDING)) {
          this.groupService.setActiveGroup(group);
          this.groupService.leaveNoGroupsState("/domains/tabs/overview");
        }
        // Eigene Aufnahme: still neu laden, falls die Währung inzwischen gewechselt wurde (DIV-77, D8)
        this.groupService.refreshAfterMembershipEvent(parsedData, this.user);
      
      },
      { owner: 'app' }
    );

    this.webSocketService.subscribe<ChangeGroupOwnerDto>(
      `/user/notification/change-group-owner`,
      data => {
        this.groupMembers.update(groupMembers => applyOwnerChange(groupMembers, data));
        this.groupOverviewList.update(groups => applyOwnerChangeToOverview(groups, data));
      },
      { owner: 'app' }
    );

    this.webSocketService.subscribe(
      `/notification/health`,
      (parsedData: any) => {
        this.backendStatus.set(parsedData.status);
        // this.backendStatus.set(INIT_VALUES.HEALTH_DOWN);

        if (this.backendStatus() === INIT_VALUES.HEALTH_DOWN) {
          this.router.navigateByUrl("/server-unavailable", { replaceUrl: true });
        } else if (this.backendStatus() === INIT_VALUES.HEALTH_UP && this.router.url.includes(INIT_VALUES.SERVER_UNAVAILABLE)) {
          this.router.navigateByUrl("/domains/tabs/overview", { replaceUrl: true });
        }

        console.log(parsedData);
      },
      { owner: 'app' }
    );

  }
}
