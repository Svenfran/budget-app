import { Component, effect, OnInit, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { ModalController } from '@ionic/angular';
import { GroupService } from 'src/app/service/group.service';
import { openInviteSheetForActiveGroup } from 'src/app/groupoverview/members-sheet/open-invite-sheet';
import { OverviewService } from './service/overview.service';
import { CartService } from '../cartlist/service/cart.service';
import { User } from 'src/app/auth/user';
import { AuthService } from 'src/app/auth/auth.service';
import { INIT_VALUES } from 'src/app/constants/default-values';
import { SpendingsOverviewUserDto } from './model/spendings-overview-user-dto';
import { SpendingsOverviewTotalYearDto } from './model/spendings-overview-total-year-dto';
import { TranslateService } from '@ngx-translate/core';
import { isDeletedMarker, isInactiveMember, userDisplayName, userInitials } from './overview-display';
import { MemberLabel, memberLabels, membersOfGroup, NamedUser } from 'src/app/service/member-label';
import { StatisticsService } from 'src/app/statistics/service/statistics.service';
import { statisticsFilterForOverview } from 'src/app/statistics/model/statistics-filter';
import { Group } from 'src/app/model/group';
import { TabReloadTriggers, tabReloadMode } from '../tab-reload';
import { OverviewViewState, overviewViewState } from './overview-view-state';
import { openGroupSelectSheet } from 'src/app/components/group-select-sheet/group-select-sheet-options';

/** Zeitraum der Gesamt- und Personenkarte als Rohwerte; Monatsnamen formatiert das Template (monthName-Pipe). */
export interface PeriodRange {
  from: number;
  to: number;
  year?: number;
}

@Component({
  selector: 'app-overview',
  templateUrl: './overview.page.html',
  styleUrls: ['./overview.page.scss'],
  standalone: false
})
export class OverviewPage implements OnInit {

  public activeGroup = this.groupService.activeGroup();
  /** Gruppen-Icon im Header-Chip (DIV-127). */
  public activeGroupIcon = this.groupService.activeGroupIcon;
  /** Währung aller Beträge der Übersicht (DIV-77) */
  public currency = this.groupService.activeCurrency;
  // Monthly
  public spendingsOverviewMonthly = this.overviewService.spendingsOverview;
  public spendingsPerMonth = this.overviewService.spendingsPerMonth;
  public spendingsTotalYearMonthly = this.overviewService.spendingsTotalYearMonthly;
  public year = this.overviewService.year;
  // Yearly
  public spendingsOverviewYearly = this.overviewService.spendingsOverviewYearly;
  public spendingsPerYear = this.overviewService.spendingsPerYear;
  public spendingsTotalYearYearly = this.overviewService.spendingsTotalYearYearly;
  public availableYears = this.overviewService.availableYears;

  public segment: 'year' | 'month' = 'year';
  /** Der aktuelle Ladezyklus (Jahres- und Monatsanfrage) läuft; auch für die Platzhaltergruppe (DIV-115) */
  public isLoading: boolean = true;
  /** Zähler der seiteninitiierten Ladezyklen: nur der letzte übernimmt Daten und beendet das Laden (DIV-115) */
  private loadGeneration = 0;
  /** Ein seiteninitiierter Ladezyklus (Tab-Laden, Jahresauswahl, Retry, Pull-to-Refresh, still) wartet auf Antworten. */
  private loadInFlight = false;
  /**
   * Ein `memberUpdated` kam, während ein Ladezyklus lief (DIV-135, Codex-Reviews F-001): das stille Neuladen wartet auf
   * dessen Ende, statt ihn zu verdrängen, und läuft, wenn beide Anfragen erfolgreich waren oder der Zyklus selbst still war.
   */
  private silentReloadPending = false;
  /** Jahr der Monatsansicht des letzten Ladezyklus (für „Erneut versuchen“) */
  private selectedYear = new Date().getFullYear();
  public currentYear = new Date().getFullYear();
  public hidden: boolean = true;
  public user: User | undefined;
  public translatedRemoved!: string;
  /** Zwischenspeicher der Namenslabels (DIV-124, siehe overviewLabels). */
  private labelCache: { inputs: unknown[]; labels: Map<number, MemberLabel> } | null = null;

  constructor(
    private groupService: GroupService,
    private overviewService: OverviewService,
    private cartService: CartService,
    private authService: AuthService,
    private translate: TranslateService,
    private statisticsService: StatisticsService,
    private router: Router,
    private modalCtrl: ModalController
  ) { 
    // Anzeige: hält den Gruppennamen aktuell (auch bei Umbenennung), ohne neu zu laden
    effect(() => {
      this.activeGroup = this.groupService.activeGroup();
    });
    // Laden: nur bei echtem Gruppenwechsel (activeGroupId), neuer Anmelde-Sitzung (session, auch bei gleicher Gruppe
    // nach Logout/Login) und den übrigen Triggern, nicht bei Umbenennung. Nur `memberUpdated` (Mitgliederänderung):
    // still mit dem gewählten Jahr, die Anzeige bleibt bis zur Antwort und bei einem Fehler stehen (DIV-135, Phase 6a)
    let previousTriggers: TabReloadTriggers | null = null;
    effect(() => {
      const triggers: TabReloadTriggers = {
        groupId: this.groupService.activeGroupId(),
        session: this.groupService.session(),
        cartUpdated: this.cartService.cartUpdated(),
        memberUpdated: this.groupService.memberUpdated(),
      };
      const mode = tabReloadMode(previousTriggers, triggers);
      previousTriggers = triggers;
      const activeGroup = untracked(() => this.groupService.activeGroup());
      if (mode === 'silent') {
        if (this.loadInFlight) this.silentReloadPending = true;
        else untracked(() => this.loadOverview(activeGroup, this.selectedYear, { silent: true }));
        return;
      }
      this.silentReloadPending = false;
      untracked(() => this.loadOverview(activeGroup, this.currentYear, { showSpinner: true }));
    });
  }

  ngOnInit() {
    this.authService.user.subscribe(user => {
      if (user) {
        this.user = user;
      }
    });

    this.loadTranslations();
    // Sprache wechseln -> Werte aktualisieren
    this.translate.onLangChange.subscribe(() => this.loadTranslations());
  }

  /** Gesamtwerte (Summe + Mitglieder) des aktiven Segments. */
  get spendingsTotal(): SpendingsOverviewTotalYearDto {
    return this.segment === 'year' ? this.spendingsTotalYearYearly() : this.spendingsTotalYearMonthly();
  }

  get spendingsUsers(): SpendingsOverviewUserDto[] {
    return this.spendingsTotal.spendingsTotalUser;
  }

  // Einzelmitglied-Gruppe: Personen-Icon statt Gruppen-Icon, Zeilen fett
  get isSingleMember(): boolean {
    return this.spendingsUsers.length <= 1;
  }

  get membersIcon(): string {
    return this.isSingleMember ? 'person-outline' : 'people-outline';
  }

  
  private loadTranslations() {
    this.translate.get(['global.user.removed']).subscribe(translations => {
      this.translatedRemoved = translations['global.user.removed'];
    });
  }

  /** Zeitraum (ältester – neuester Eintrag) des aktiven Segments; null ohne Daten. */
  get periodRange(): PeriodRange | null {
    if (this.segment === 'year') {
      const years = this.spendingsPerYear();
      return years?.length ? { from: years[years.length - 1].year, to: years[0].year } : null;
    }
    const months = this.spendingsPerMonth();
    return months?.length ? { from: months[months.length - 1].month, to: months[0].month, year: this.year() } : null;
  }

  /** Tipp auf den Gruppennamen im Header: Gruppenauswahl als Bottom Sheet (DIV-116). */
  openGroupSelect(): Promise<void> {
    return openGroupSelectSheet(this.modalCtrl, this.groupService, this.translate);
  }

  isDeletedUser(userName: string): boolean {
    return isInactiveMember(userName);
  }

  isDeletedMarker(userName: string): boolean {
    return isDeletedMarker(userName);
  }

  getUserDisplayName(userName: string): string {
    return userDisplayName(userName, this.translate.instant('global.user.deleted'));
  }

  /**
   * Zusatz „(#id)“ bei Namensgleichheit (DIV-124), sonst leer. Kollisionsmenge: ich (Profilname), die Mitgliederliste
   * der aktiven Gruppe (nur wenn sie zu ihr gehört) und alle Personen der gerade angezeigten Ansicht (Gesamt- und
   * Periodenzeilen des aktiven Segments; die Jahres-/Monatsansicht kann ehemalige Mitglieder enthalten).
   */
  nameSuffix(userSpendings: SpendingsOverviewUserDto): string {
    return this.overviewLabels().get(userSpendings.userId)?.suffix ?? '';
  }

  /**
   * Anzeigename ohne Zusatz aus demselben Label wie `nameSuffix` (DIV-124, Review F-001): weicht der Name in den Salden
   * von der aktuelleren Mitgliederliste ab, passt sonst der Zusatz nicht zum sichtbaren Namen.
   */
  memberName(userSpendings: SpendingsOverviewUserDto): string {
    return this.overviewLabels().get(userSpendings.userId)?.name ?? this.getUserDisplayName(userSpendings.userName);
  }

  /** Initialen des angezeigten Namens (`memberName`). */
  memberInitials(userSpendings: SpendingsOverviewUserDto): string {
    return userInitials(this.memberName(userSpendings));
  }

  /**
   * Labels der angezeigten Ansicht, bei jedem Rendern aus den aktuellen Daten gebildet (Segment und Sprache sind keine
   * Signals); zwischengespeichert, solange sich keine Eingabe geändert hat.
   */
  private overviewLabels(): Map<number, MemberLabel> {
    const me: NamedUser[] = this.user ? [{ id: this.user.id, userName: this.user.name }] : [];
    const periods = this.segment === 'year'
      ? this.spendingsPerYear().map(year => year.spendingsYearlyUser)
      : this.spendingsPerMonth().map(month => month.spendingsMonthlyUser as SpendingsOverviewUserDto[]);
    const deletedLabel = this.translate.instant('global.user.deleted');
    const inputs = [this.user, this.groupService.groupMembers(), this.activeGroup.id, this.spendingsUsers, ...periods,
      deletedLabel];
    if (this.labelCache && this.labelCache.inputs.length === inputs.length
        && this.labelCache.inputs.every((input, i) => input === inputs[i])) {
      return this.labelCache.labels;
    }
    const people: NamedUser[] = [...me, ...membersOfGroup(this.groupService.groupMembers(), this.activeGroup.id)];
    for (const users of [this.spendingsUsers, ...periods]) {
      people.push(...users.map(user => ({ id: user.userId, userName: user.userName })));
    }
    const labels = memberLabels(people, name => userDisplayName(name, deletedLabel));
    this.labelCache = { inputs, labels };
    return labels;
  }

  /** Jahresauswahl im Menü: Monatsansicht des Jahres (lädt Jahres- und Monatsübersicht neu). */
  getSpendingsOverview(year: number) {
    this.segment = 'month';
    this.loadOverview(this.groupService.activeGroup(), year, { showSpinner: true });
  }

  /**
   * Ein Ladezyklus aus Jahres- und Monatsanfrage (DIV-115). Beide teilen eine Generation: nur der letzte Zyklus übernimmt
   * Daten (`isCurrent` mit Generation, Gruppe und Sitzung – auch überholte Zyklen derselben Gruppe, z. B. schnelle
   * Jahresauswahl) und beendet das Laden, sobald beide Antworten da sind. Für die Platzhaltergruppe bleibt die Seite im
   * Ladezustand, damit nie ein Empty State für eine unbekannte Gruppe erscheint.
   *
   * @param showSpinner Ladezustand zeigen und beide Übersichten vorher leeren (Tab-Laden, Jahresauswahl, Retry);
   *   Pull-to-Refresh lässt die Anzeige stehen
   * @param silent ein Fehler lässt die Anzeige stehen (stilles Neuladen nach einer Mitgliederänderung, DIV-135)
   * @param refresh nach Erfolg `triggerUpdate()` (Pull-to-Refresh)
   * @param onDone wenn beide Antworten dieses Zyklus da sind, auch wenn er inzwischen überholt ist (Refresher schließen)
   */
  private loadOverview(group: Group, year: number,
                       options: { showSpinner?: boolean; silent?: boolean; refresh?: boolean; onDone?: () => void } = {}) {
    const generation = ++this.loadGeneration;
    this.selectedYear = year;
    if (group.flag?.includes(INIT_VALUES.DEFAULT)) {
      this.isLoading = true;
      this.loadInFlight = false;
      options.onDone?.();
      return;
    }
    this.loadInFlight = true;
    if (options.showSpinner) {
      this.isLoading = true;
      this.spendingsOverviewMonthly.set(null);
      this.spendingsOverviewYearly.set(null);
    }
    const sameSession = this.groupService.sessionGuard();
    const isCurrent = () => generation === this.loadGeneration
      && this.groupService.activeGroupId() === group.id && sameSession();
    let pending = 2;
    let allOk = true;
    const done = (ok: boolean) => {
      allOk &&= ok;
      if (--pending > 0) return;
      options.onDone?.();
      if (generation !== this.loadGeneration) return;
      this.isLoading = false;
      this.loadInFlight = false;
      if (this.silentReloadPending) {
        this.silentReloadPending = false;
        // nach Erfolg oder nach einem fehlgeschlagenen stillen Zyklus (Anzeige blieb stehen; Codex-Review 3 F-002)
        if (allOk || options.silent) this.loadOverview(group, year, { silent: true });
      }
    };
    const loadOptions = options.silent ? { isCurrent, silent: true } : { isCurrent };
    this.overviewService.getSpendingsOverviewYearly(group, options.refresh, done, loadOptions);
    this.overviewService.getSpendingsOverview(year, group, options.refresh, done, loadOptions);
  }

  /** Anzeigezustand des aktiven Segments (DIV-115): Laden, Inhalt, Empty State, kein Eintrag im Jahr oder Ladefehler. */
  get viewState(): OverviewViewState {
    return overviewViewState({
      segment: this.segment,
      loading: this.isLoading,
      yearly: this.spendingsOverviewYearly(),
      monthly: this.spendingsOverviewMonthly(),
    });
  }

  /** „Erneut versuchen“ im Fehlerzustand (DIV-115): lädt beide Übersichten des zuletzt gewählten Jahres neu. */
  retry() {
    this.loadOverview(this.groupService.activeGroup(), this.selectedYear, { showSpinner: true });
  }

  /** CTA des Empty States (DIV-115): Formular für eine neue Ausgabe; nach dem Speichern geht es wie bisher zur Liste. */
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

  ionViewWillEnter() {
    this.segment = 'year';
  }

  /** Statistik mit Gruppe und Zeitraum der aktuellen Ansicht öffnen (DIV-67). */
  openStatistics() {
    this.statisticsService.presetFilter(statisticsFilterForOverview(
      this.statisticsService.filter(), this.activeGroup.id, this.segment, this.year()
    ));
    this.router.navigateByUrl('/statistics');
  }

  hide() {
    this.hidden = !this.hidden;
  }

  /**
   * Pull-to-Refresh: lädt sofort; der Refresher schließt, wenn beide Antworten dieses Zyklus da sind (Erfolg oder
   * Fehler, auch wenn er überholt ist), wie bei den Einkaufslisten (DIV-115). Die Anzeige bleibt bis dahin stehen.
   */
  refreshSpendings(event: CustomEvent) {
    this.loadOverview(this.groupService.activeGroup(), this.currentYear, {
      refresh: true,
      onDone: () => (event.target as HTMLIonRefresherElement).complete(),
    });
  }
}
