import { computed, Injectable, signal, WritableSignal } from '@angular/core';
import { environment } from 'src/environments/environment';
import { HttpClient } from '@angular/common/http';
import { Group, NewGroupRequest } from '../model/group';
import { StorageService } from './storage.service';
import { Init, INIT_VALUES, ONBOARDING_START_URL, ONBOARDING_WELCOME_URL } from '../constants/default-values';
import { Zeitraum } from '../domains/cartlist/new-edit-cart/model/gmh-zeitraum';
import { GroupOverview } from '../groupoverview/model/group-overview';
import { User } from '../auth/user';
import { AuthService } from '../auth/auth.service';
import { AlertService } from './alert.service';
import { GroupMember, GroupMembers } from '../groupmembers/model/groupmembers-dto';
import { RemoveMemberDto } from '../groupoverview/model/remove-member';
import { ChangeGroupOwnerDto } from '../groupmembers/model/change-group-owner-dto';
import { Router } from '@angular/router';
import { TranslateService } from '@ngx-translate/core';
import { LoadOptions } from '../model/load-options';
import {
  applyMembersChange, applyOwnerChange, applyOwnerChangeToOverview, GroupMembersEvent, isOwnMembershipEvent, membershipStartsChanged,
  shouldRefetchAfterMembershipEvent, startDateField,
} from './group-events';
import { DEFAULT_CURRENCY } from '../constants/currency';
import { API_ERROR_CODES, apiErrorCode } from './api-error';
import { OnboardingService } from '../onboarding/service/onboarding.service';
import { JoinedGroupDto } from '../groupoverview/model/joined-group-dto';
import { groupIcon } from '../components/group-select-sheet/group-select-items';
import { startDateEcho } from '../groupoverview/group-form-sheet/group-form';
import { formatDisplayDate } from '../domains/cartlist/iso-day';

@Injectable({
  providedIn: 'root'
})
export class GroupService {
  private apiBaseUrl = environment.apiBaseUrl;
  private groupsSideNavUrl = `${this.apiBaseUrl}/api/groups/sidenav`;
  private addGroupUrl = `${this.apiBaseUrl}/api/groups/add`;
  private gmhUrl = `${this.apiBaseUrl}/api/groups/history-by-group-and-user`;
  private groupsOverviewUrl = `${this.apiBaseUrl}/api/groups/overview`;
  private updateGroupUrl = `${this.apiBaseUrl}/api/groups/update`;
  private deleteGroupUrl = `${this.apiBaseUrl}/api/groups/delete`;
  private groupMembersUrl = `${this.apiBaseUrl}/api/groups/members`;
  private removeMemberUrl = `${this.apiBaseUrl}/api/groups/remove-member-from-group`;
  private changeGroupOwnerUrl = `${this.apiBaseUrl}/api/groups/change-groupowner`;

  public groupsSideNav: WritableSignal<Group[]> = signal<Group[]>([]);
  public groupOverviewList: WritableSignal<GroupOverview[]> = signal<GroupOverview[]>([]);
  public activeGroup: WritableSignal<Group> = signal<Group>(Init.DEFAULT_GROUP)
  /** Meldet nur einen echten Gruppenwechsel, keine Umbenennung (setActiveGroup setzt immer ein neues Objekt). */
  public activeGroupId = computed(() => this.activeGroup().id);
  /**
   * Währung der aktiven Gruppe für alle Betragsanzeigen (DIV-77). Rückfall EUR für eine vor DIV-77 gespeicherte aktive
   * Gruppe ohne Währung; der nächste Abgleich mit der Seitenleiste ersetzt sie.
   */
  public activeCurrency = computed(() => this.activeGroup().currencyCode ?? DEFAULT_CURRENCY);
  /** Icon der aktiven Gruppe für den Header-Chip (DIV-127), gleiche Regel wie Auswahl-Sheet und Seitenmenü. */
  public activeGroupIcon = computed(() =>
    groupIcon(this.groupOverviewList().find(group => group.id === this.activeGroupId())?.memberCount));
  public groupMembershipHistory: WritableSignal<Zeitraum[]> = signal<Zeitraum[]>([]);
  public groupMembers: WritableSignal<GroupMembers> = signal<GroupMembers>(Init.DEFAULT_GROUP_MEMBERS);
  public groupMembersWithOwner = computed<GroupMember[]>(() => {
    const groupMembers = this.groupMembers();
    return [
      { id: groupMembers.ownerId, userName: groupMembers.ownerName, membershipStart: groupMembers.ownerMembershipStart },
      ...groupMembers.members,
    ];
  });
  public memberUpdated = signal(0);
  public hasNoGroups = signal<boolean>(false);
  /**
   * Anmelde-Sitzung: steigt bei jedem Wechsel der angemeldeten Identität (Login, Logout, Nutzerwechsel), nicht bei
   * erneuter Emission desselben Nutzers. Monoton, daher sieht auch eine von Ionic abgehängte Tab-View beim
   * Wiedereinhängen die Änderung – anders als `activeGroupId`, das nach Logout/Login mit derselben Gruppe wieder
   * denselben Wert hat (DIV-36).
   */
  public session = signal(0);
  /**
   * Sekundäraktion „Personen einladen“ in den Empty States der Tabs: Der Nutzer ist Admin der aktiven Gruppe (nur er darf
   * einladen, wie im Backend) und allein darin (`memberCount` zählt die Mitglieder ohne Owner). Quelle ist die Übersicht,
   * die Beitritte (Live-Event `add-group-member`, Resync) und Owner-Wechsel aktuell halten – kein eigener Request.
   * `session()` macht den Wert bei Login/Logout/Nutzerwechsel neu; ohne Übersichtseintrag nie sichtbar.
   */
  public canInviteToActiveGroup = computed(() => {
    this.session();
    const userId = this.sessionUserId;
    const overview = this.groupOverviewList().find(group => group.id === this.activeGroupId());
    return userId !== null && !!overview && overview.ownerId === userId && overview.memberCount === 0;
  });

  private user: User | undefined;
  private sessionUserId: number | null = null;
  /**
   * Austritte aus dem 0-Gruppen-Zustand (DIV-112): Jeder `leaveNoGroupsState` macht noch laufende Onboarding-
   * Fortsetzungen ungültig. Ein Eintritt zählt bewusst nicht hoch, sonst verwürfe der Eintritt aus `initUser` die
   * Navigation der Registrierung.
   */
  private onboardingLeaveCount = 0;
  /** Navigationen innerhalb des 0-Gruppen-Zustands (`navigateInOnboarding`), schon beim Veranlassen gezählt. */
  private onboardingNavCount = 0;
  /**
   * Token der gerade laufenden Navigation aus dem 0-Gruppen-Zustand (`leaveNoGroupsState`, DIV-128): Bis sie abgeschlossen
   * ist, zeigt der Router noch die Onboarding-URL. Ein in dieser Zeit antwortender Gruppenabruf soll dann nicht selbst zur
   * Übersicht navigieren und so das Ziel des Austritts (z. B. die Ausgabenliste nach Anlage oder Beitritt) überschreiben.
   */
  private leaveNavigation: number | null = null;
  private leaveNavigationSeq = 0;
  /** Sitzung, für die die Gruppenliste schon erfolgreich geladen wurde (`sideNavLoaded`, Start-Guard; DIV-112). */
  private sideNavLoadedSession: number | null = null;
  /**
   * Bestätigte lokale Änderungen der eigenen Gruppen (Anlage, Löschen, Austritt, übernommene Aufnahme/Löschung/Entfernung
   * per WebSocket). Ein Gruppenabruf, der vor einer solchen Änderung gestartet wurde, darf den neueren Stand nicht mehr
   * überschreiben (Codex-Implementierungsreview 2, F-001).
   */
  private groupsChangeCount = 0;
  /**
   * Laufende Nummer der Übersichtsabrufe (DIV-127): Nur die Antwort des zuletzt gestarteten Abrufs wirkt – Erfolg wie
   * Fehler. Ein vor dem Beitritt gestarteter Abruf darf die beigetretene Gruppe nicht wieder entfernen
   * (`addJoinedGroup` startet selbst einen neuen Abruf und macht ältere damit ungültig).
   */
  private overviewRequestSeq = 0;
  private sideNavWaiters: ((groups: Group[] | null) => void)[] = [];

  constructor(
    private http: HttpClient,
    private storageService: StorageService,
    private authService: AuthService,
    private alertService: AlertService,
    private router: Router,
    private translate: TranslateService,
    private onboardingService: OnboardingService
  ) {
    this.authService.user.pipe().subscribe(user => {
      if (user) {
        this.user = user;
      } else {
        // Logout: aktive Gruppe zurücksetzen (den Storage-Eintrag löscht AuthService.logout()), damit während der
        // Abmeldung keine Tab-Page für die alte Gruppe lädt (DIV-36).
        this.activeGroup.set(Init.DEFAULT_GROUP);
        // Gruppenlisten und Mitglieder ebenfalls leeren, damit ein danach angemeldeter Nutzer bis zum Eintreffen
        // seiner eigenen Antworten nicht die Daten des abgemeldeten Nutzers sieht (DIV-59).
        this.groupsSideNav.set([]);
        this.groupOverviewList.set([]);
        this.groupMembers.set(Init.DEFAULT_GROUP_MEMBERS);
        this.groupMembershipHistory.set([]);
        this.hasNoGroups.set(false);
      }
      const userId = user?.id ?? null;
      if (userId !== this.sessionUserId) {
        this.sessionUserId = userId;
        this.session.update(session => session + 1);
      }
    })
  }

  triggerUpdate() {
    this.memberUpdated.set(this.memberUpdated() + 1);
  }

  /**
   * Prüfung „noch dieselbe Anmelde-Sitzung wie jetzt?“ – für `LoadOptions.isCurrent` beim stillen Resync (DIV-36) und
   * Standard von `getGroupsForSideNav`/`getGroupsForOverview` (DIV-58) sowie `getGroupMembers`/
   * `getGroupMembershipHistoryForGroupAndUser` (DIV-60). Setzt voraus, dass `session` vor dem Start des
   * Requests hochgezählt wurde: Der Konstruktor abonniert `authService.user` vor `AppComponent.initUser()`, das bei
   * einer Emission lädt.
   */
  sessionGuard(): () => boolean {
    const session = this.session();
    return () => this.session() === session;
  }

  /**
   * Prüfung für Onboarding-Fortsetzungen nach einem `await` (DIV-112): gültig, solange dieselbe Anmelde-Sitzung besteht,
   * kein Austritt aus dem 0-Gruppen-Zustand stattgefunden hat und weiterhin keine Gruppe bekannt ist. Ein inzwischen
   * übernommener Gruppenbeitritt gewinnt so immer.
   */
  onboardingGuard(): () => boolean {
    const isCurrent = this.sessionGuard();
    const leaveCount = this.onboardingLeaveCount;
    return () => isCurrent() && leaveCount === this.onboardingLeaveCount && this.groupsSideNav().length === 0;
  }

  /**
   * Die eigenen Gruppen haben sich lokal bestätigt geändert: Ein noch laufender Gruppenabruf liefert einen älteren Stand
   * und wird verworfen. Für Änderungen außerhalb des Service (WebSocket-Handler in `AppComponent`).
   */
  markGroupsChanged(): void {
    this.groupsChangeCount++;
  }

  /**
   * Ist die Gruppenliste in dieser Anmelde-Sitzung schon einmal vollständig geladen? Vorher ist eine leere Liste nur der
   * Ausgangszustand, kein Beleg für „keine Gruppe“ (Codex-Implementierungsreview 3, F-001).
   */
  groupsLoaded(): boolean {
    return this.sessionUserId !== null && this.sideNavLoadedSession === this.session();
  }

  /** Angemeldeter Nutzer der aktuellen Sitzung (`null` ohne Anmeldung). */
  get currentUserId(): number | null {
    return this.sessionUserId;
  }

  /**
   * Ziel der Navigation nach der Registrierung (DIV-113), ausgewertet nach dem Speichern des Willkommensstatus:
   * `'none'`, wenn die Sitzung inzwischen gewechselt hat oder ein Austritt aus dem 0-Gruppen-Zustand schon navigiert hat;
   * `'app'`, wenn der erste Gruppenabruf schon eine Mitgliedschaft geliefert hat (dann normaler Einstieg, keine
   * Gruppenanlage); sonst `'welcome'`. Den Navigationszähler prüft er bewusst nicht: Nach einer Registrierung ist das
   * Willkommen das richtige Ziel und darf ein älteres `start` aus `enterNoGroupsState` überschreiben.
   */
  registrationGuard(): () => RegistrationTarget {
    const isCurrent = this.sessionGuard();
    const leaveCount = this.onboardingLeaveCount;
    return () => {
      if (!isCurrent() || leaveCount !== this.onboardingLeaveCount) return 'none';
      return this.groupsSideNav().length > 0 ? 'app' : 'welcome';
    };
  }

  /** Einstieg ohne Gruppe: das Willkommen, solange es für diesen Nutzer offen ist, sonst die Ersteinrichtung (DIV-113). */
  async noGroupsEntryUrl(userId: number | null = this.sessionUserId): Promise<string> {
    const welcomePending = userId !== null && await this.onboardingService.isWelcomePending(userId);
    return welcomePending ? ONBOARDING_WELCOME_URL : ONBOARDING_START_URL;
  }

  /**
   * Navigation innerhalb des 0-Gruppen-Zustands (DIV-112). Zählt synchron vor dem Navigieren, damit ein älterer
   * `enterNoGroupsState` eine inzwischen veranlasste Navigation nicht mehr überschreibt.
   */
  navigateInOnboarding(url: string): void {
    this.onboardingNavCount++;
    this.router.navigateByUrl(url, { replaceUrl: true });
  }

  /**
   * Gruppenliste der aktuellen Anmelde-Sitzung, sobald sie geladen ist (DIV-112, für den Start-Guard): sofort, wenn sie
   * in dieser Sitzung schon geladen wurde, sonst nach dem nächsten Ladevorgang (den `AppComponent.initUser` startet).
   * `null`, wenn dieser Ladevorgang fehlschlägt. Weist nie zurück; eine Zeitgrenze setzt der Aufrufer.
   */
  sideNavLoaded(): Promise<Group[] | null> {
    if (this.groupsLoaded()) {
      return Promise.resolve(this.groupsSideNav());
    }
    return new Promise(resolve => this.sideNavWaiters.push(resolve));
  }

  private finishSideNavLoad(groups: Group[] | null): void {
    if (groups !== null) this.sideNavLoadedSession = this.session();
    const waiters = this.sideNavWaiters;
    this.sideNavWaiters = [];
    waiters.forEach(resolve => resolve(groups));
  }

  /**
   * Der Nutzer hat keine Gruppe (mehr): Zustand setzen und, falls noch nicht dort, zur Seite ohne Gruppen navigieren
   * (DIV-112). Navigiert nach dem Lesen des Willkommensstatus nur, wenn die Fortsetzung noch gilt (`onboardingGuard`)
   * und inzwischen keine andere Onboarding-Navigation veranlasst wurde.
   */
  async enterNoGroupsState(): Promise<void> {
    const stillValid = this.onboardingGuard();
    const navCount = this.onboardingNavCount;
    const userId = this.sessionUserId;
    this.hasNoGroups.set(true);
    if (this.router.url.includes(INIT_VALUES.ONBOARDING)) return;

    const url = await this.noGroupsEntryUrl(userId);
    if (!stillValid() || navCount !== this.onboardingNavCount) return;
    this.navigateInOnboarding(url);
  }

  /**
   * Der Nutzer hat wieder eine Gruppe (eigene angelegt oder aufgenommen): Zustand verlassen und navigieren (DIV-112).
   * Zustand und Zähler ändern sich synchron; den Willkommensstatus löscht er im Hintergrund, damit der Übergang nie am
   * Storage hängt. Das Promise meldet, ob die Navigation gelang (`false` auch bei einem Fehler), für Aufrufer, die bis
   * dahin gesperrt bleiben.
   */
  leaveNoGroupsState(url: string): Promise<boolean> {
    this.onboardingLeaveCount++;
    this.hasNoGroups.set(false);
    const token = ++this.leaveNavigationSeq;
    this.leaveNavigation = token;
    const navigated = this.router.navigateByUrl(url, { replaceUrl: true }).catch(() => false);
    // nur das eigene Token freigeben: ein späterer Austritt (z. B. explizit nach einem automatischen) bleibt geschützt
    navigated.then(() => {
      if (this.leaveNavigation === token) this.leaveNavigation = null;
    });
    this.clearWelcomePendingInBackground();
    return navigated;
  }

  /**
   * Automatischer Austritt nach einem Gruppenabruf mit Gruppen nötig? Noch im 0-Gruppen-Zustand bzw. auf einer
   * Onboarding-Seite – außer ein Austritt navigiert gerade (DIV-128, Codex-Review F-004): dann bleibt dessen Ziel.
   */
  private shouldLeaveOnboardingAutomatically(): boolean {
    if (this.leaveNavigation !== null) return false;
    return this.hasNoGroups() || this.router.url.includes(INIT_VALUES.ONBOARDING);
  }

  private clearWelcomePendingInBackground(): void {
    const userId = this.sessionUserId;
    if (userId !== null) this.onboardingService.clearWelcomePending(userId);
  }

  public setActiveGroup(group: Group) {
    const activeGroup: Group = {
      id: group.id,
      name: group.name,
      dateCreated: group.dateCreated,
      flag: group.flag,
      currencyCode: group.currencyCode,
      ...startDateField(group.startDate),
    }
    this.storageService.setItem("ACTIVE_GROUP", activeGroup);
    this.activeGroup.set(activeGroup);
  }

 updateActiveGroup(groups: Group[], activeGroup?: Group): void {
    const hasGroups = groups.length > 0;
    const foundGroup = groups.find(gr => activeGroup && gr.id === activeGroup.id);
  
    if (!activeGroup) {
      this.setActiveGroup(hasGroups ? groups[0] : Init.DEFAULT_GROUP);
      return;
    }
  
    if (foundGroup) {
      // Falls sich Name, Währung oder Gruppenbeginn geändert haben (oder die gespeicherte Gruppe noch keine Währung bzw.
      // keinen Beginn kennt, DIV-77/DIV-133), übernehmen
      if (activeGroupChanged(activeGroup, foundGroup)) {
        this.setActiveGroup(foundGroup);
      } else {
        this.setActiveGroup(activeGroup);
      }
    } else {
      this.setActiveGroup(hasGroups ? groups[0] : Init.DEFAULT_GROUP);
    }
  }

  getGroupsForSideNav(options: LoadOptions = {}): void {
    // Antworten aus einer inzwischen beendeten Anmelde-Sitzung verwerfen (DIV-58)
    const isCurrent = options.isCurrent ?? this.sessionGuard();
    // Antwort (Erfolg oder Fehler) älter als eine inzwischen bestätigte Gruppenänderung: Sie ändert nichts und gilt nicht
    // als geladen; stattdessen sofort neu laden. Nur eine aktuelle Antwort schließt `sideNavLoaded()` ab – sonst würde
    // ein unvollständiger Stand (z. B. nur per WebSocket geändert, nie geladen) als vollständig bestätigt
    // (Codex-Implementierungsreviews 2 und 3).
    const changeCount = this.groupsChangeCount;
    const outdated = () => changeCount !== this.groupsChangeCount;
    const reload = () => this.getGroupsForSideNav({ silent: options.silent, isCurrent });
    this.http
      .get<Group[]>(this.groupsSideNavUrl)
      .subscribe({
        next: async (result) => {
          if (options.silent) {
            if (!isCurrent()) return;
            if (outdated()) {
              reload();
              return;
            }
            this.applyGroupsSilently(result || []);
            this.finishSideNavLoad(this.groupsSideNav());
            return;
          }
          if (!isCurrent()) return;
          if (outdated()) {
            reload();
            return;
          }
          this.groupsSideNav.set(result || []);

          const activeGroup: Group = await this.storageService.getItem('ACTIVE_GROUP') as Group;
          // erneut prüfen: Logout während des Storage-Lesens darf aktive Gruppe, Storage und Navigation nicht mehr ändern
          if (!isCurrent()) return;
          // eine Gruppenänderung während des Storage-Lesens: deren aktive Gruppe nicht mit dem älteren Stand überschreiben
          if (outdated()) {
            reload();
            return;
          }
          const groups = this.groupsSideNav();

          this.updateActiveGroup(groups, activeGroup);
          this.finishSideNavLoad(groups);

          if (groups.length === 0) {
            this.enterNoGroupsState();
          } else if (this.shouldLeaveOnboardingAutomatically()) {
            // Mitgliedschaft erst jetzt bekannt (z. B. Aufnahme vor dem WebSocket-Connect), Onboarding schon offen:
            // verlassen wie beim stillen Abgleich, sonst hinge der Nutzer dort fest (Codex-Implementierungsreview F-001)
            this.leaveNoGroupsState('/domains/tabs/overview');
          } else {
            // ein veralteter Willkommensstatus (z. B. Gruppe auf einem anderen Gerät angelegt) soll später nicht mehr greifen
            this.clearWelcomePendingInBackground();
          }
        },
        error: (err) => {
          if (!isCurrent()) return;
          // ein veralteter Fehler (still oder regulär) ändert nichts, neu laden (Codex-Implementierungsreviews 3/4, F-002)
          if (outdated()) {
            reload();
            return;
          }
          if (options.silent) {
            console.warn("Silent resync of groups failed:", err);
            return;
          }
          console.error("Error fetching groups:", err);
          // Nur der allererste Abruf der Sitzung hinterlässt eine leere Liste; danach bleibt der zuletzt bestätigte Stand
          // stehen (wie beim stillen Abgleich) – sonst schickte ein fehlgeschlagener Abruf den Nutzer trotz Gruppe ins
          // Onboarding (Codex-Implementierungsreview 4, F-001).
          if (!this.groupsLoaded()) this.groupsSideNav.set([]);
          this.finishSideNavLoad(null);
        }
      });
  }

  /**
   * Stiller Resync der Seitenleiste: die aktive Gruppe wird nur neu gesetzt, wenn sich ihr Name, ihre Währung (DIV-77)
   * oder ihr Gruppenbeginn (DIV-133, z. B. gespeicherte Gruppe von vor dem Update) geändert hat oder sie nicht mehr existiert; gibt es nach einer Zeit ohne Gruppen wieder welche, wird die Ersteinrichtung verlassen.
   */
  private applyGroupsSilently(groups: Group[]): void {
    this.groupsSideNav.set(groups);
    const activeGroup = this.activeGroup();
    const wasPlaceholder = !!activeGroup.flag?.includes(INIT_VALUES.DEFAULT);

    if (groups.length === 0) {
      if (!wasPlaceholder) this.setActiveGroup(Init.DEFAULT_GROUP);
      this.enterNoGroupsState();
      return;
    }

    const foundGroup = wasPlaceholder ? undefined : groups.find(group => group.id === activeGroup.id);
    if (foundGroup) {
      if (activeGroupChanged(activeGroup, foundGroup)) {
        // setActiveGroup übernimmt startDate nur, wenn vorhanden (fehlt es in der Antwort, entfällt es auch hier)
        this.setActiveGroup({
          ...activeGroup, name: foundGroup.name, currencyCode: foundGroup.currencyCode, startDate: foundGroup.startDate,
        });
      }
    } else {
      this.updateActiveGroup(groups, activeGroup);
    }

    if (this.shouldLeaveOnboardingAutomatically()) {
      this.leaveNoGroupsState('/domains/tabs/overview');
    } else {
      this.clearWelcomePendingInBackground();
    }
  }


  getGroupsForOverview(options: LoadOptions = {}): void {
    // Antworten aus einer inzwischen beendeten Anmelde-Sitzung verwerfen (DIV-58)
    const isCurrent = options.isCurrent ?? this.sessionGuard();
    const seq = ++this.overviewRequestSeq;
    const isLatest = () => seq === this.overviewRequestSeq;
    this.http
      .get<GroupOverview[]>(this.groupsOverviewUrl)
      .subscribe({
        next: async (result) => {
          if (!isCurrent() || !isLatest()) return;
          this.groupOverviewList.set(result || []);
        },
        error: (err) => {
          if (options.silent) {
            console.warn("Silent resync of group overview failed:", err);
            return;
          }
          if (!isCurrent() || !isLatest()) return;
          console.error("Error fetching groups:", err);
          this.groupOverviewList.set([]);
        }
      })
  }

  /**
   * Legt die Gruppe an; State erst nach Erfolg, die neue Gruppe wird aktiv und als `ACTIVE_GROUP` gespeichert. Das
   * Promise weist nie zurück (DIV-80): `'ok'`, `'error'` (mit Hinweis) oder `'stale'`, wenn die Antwort erst nach einem
   * Logout bzw. Nutzerwechsel eintrifft – dann ändert sie weder State noch Storage und zeigt keinen Hinweis (DIV-112).
   * Navigiert selbst nicht; das übernimmt der Aufrufer (Bottom Sheet, Ersteinrichtung).
   *
   * Gruppenbeginn (DIV-133): ein ungültiges `startDate` (400 `GROUP_START_DATE_INVALID`) meldet einen eigenen Hinweis.
   * Fehlt der gewünschte Beginn in der Antwort oder weicht er ab, bleibt die angelegte Gruppe bestehen (Ergebnis `'ok'`,
   * kein zweiter Request); ein Alert sagt, welcher Beginn tatsächlich gilt.
   */
  addGroup(group: NewGroupRequest): Promise<AddGroupResult> {
    const isCurrent = this.sessionGuard();
    return new Promise(resolve => this.http
      .post<Group>(this.addGroupUrl, group)
      .subscribe({
        next: (result) => {
          if (!isCurrent()) {
            resolve('stale');
            return;
          }
          // groups for sidenav
          const newGroupSidenav: Group = {
            id: result.id,
            name: result.name,
            dateCreated: result.dateCreated,
            currencyCode: result.currencyCode ?? DEFAULT_CURRENCY,
            ...startDateField(result.startDate),
          }
          this.groupsSideNav.update(groups => [...groups, newGroupSidenav]);
          this.markGroupsChanged();
          this.setActiveGroup(newGroupSidenav);

          //groups for overview
          const newGroupOverview: GroupOverview = {
            id: result.id,
            name: result.name,
            dateCreated: result.dateCreated,
            ownerName: this.user?.name!,
            ownerId: this.user?.id!,
            memberCount: 0,
            currencyCode: newGroupSidenav.currencyCode!,
            ...startDateField(newGroupSidenav.startDate),
            hasBookings: false
          }
          this.groupOverviewList.update(groups => [...groups, newGroupOverview]);
          this.reportStartDateEcho(group.startDate, result);
          resolve('ok');
        },
        error: (err) => {
          if (!isCurrent()) {
            resolve('stale');
            return;
          }
          console.error("Error adding group:", err);
          this.showErrorToast(apiErrorCode(err) === API_ERROR_CODES.GROUP_START_DATE_INVALID
            ? "alerts.group.error.start_date_invalid"
            : "alerts.group.error.add_group");
          resolve('error');
        }
      }));
  }

  /**
   * Übernimmt die per Einladungscode beigetretene Gruppe (DIV-127) – nur nach erfolgreichem
   * `GroupInvitationService.acceptInvitation`. Muster `addGroup`, ohne eigenen Request:
   * - Seitenleiste: anhängen, falls die Gruppe noch fehlt (ein paralleler Resync kann sie schon geladen haben);
   *   `markGroupsChanged()` verwirft ältere Sidenav-Abrufe.
   * - Die Gruppe wird aktiv und als `ACTIVE_GROUP` gespeichert; navigiert wird nicht.
   * - Übersicht: vorläufiger Eintrag mit dem Owner aus der Antwort, `memberCount: 1` (mindestens der Beitretende; die
   *   Übersicht zählt Mitglieder ohne Owner), `hasBookings` unbekannt. Danach still neu laden – der neue Abruf macht
   *   ältere ungültig (`overviewRequestSeq`); scheitert er, bleibt der vorläufige Eintrag.
   */
  addJoinedGroup(dto: JoinedGroupDto): void {
    const group: Group = {
      id: dto.id,
      name: dto.name,
      dateCreated: dto.dateCreated,
      currencyCode: dto.currencyCode ?? DEFAULT_CURRENCY,
      ...startDateField(dto.startDate),
    };
    if (!this.groupsSideNav().some(existing => existing.id === group.id)) {
      this.groupsSideNav.update(groups => [...groups, group]);
    }
    this.markGroupsChanged();
    this.setActiveGroup(group);

    if (!this.groupOverviewList().some(existing => existing.id === group.id)) {
      const overview: GroupOverview = {
        id: group.id,
        name: group.name,
        dateCreated: group.dateCreated,
        ownerName: dto.userDto.userName,
        ownerId: dto.userDto.id,
        memberCount: 1,
        currencyCode: group.currencyCode!,
        ...startDateField(group.startDate),
      };
      this.groupOverviewList.update(groups => [...groups, overview]);
    }
    this.getGroupsForOverview({ silent: true });
  }

  /**
   * Ändert Name und Währung der Gruppe; State erst nach Erfolg, weist nie zurück (DIV-80). Ergebnis (DIV-77):
   * `'ok'`; `'confirmation-required'`, wenn der Server einen Währungswechsel ohne Bestätigung ablehnt (Code
   * `CURRENCY_CHANGE_CONFIRMATION_REQUIRED`, 409; DIV-108): kein Hinweis, die Gruppe gilt in der Übersicht danach als „mit Buchungen“, das Sheet fragt
   * nach und sendet erneut; sonst `'error'` mit Hinweis.
   */
  updateGroup(group: Group): Promise<UpdateGroupResult> {
    return new Promise(resolve => this.http
      .put<Group>(this.updateGroupUrl, group)
      .subscribe({
        next: (result) => {
          // Name und Währung übernehmen; hasBookings der Übersicht bleibt erhalten (DIV-77)
          const changes = { name: result.name, ...(result.currencyCode ? { currencyCode: result.currencyCode } : {}) };
          this.groupsSideNav.update(groups => groups.map(gr =>
            gr.id === result.id ? {...gr, ...changes} : gr
          ));
          this.groupOverviewList.update(groups => groups.map(gr =>
            gr.id === result.id ? {...gr, ...changes} : gr
          ));
          
          // aktive Gruppe muss nochmal gesetzt werden, damit Überschriften der einzelnen Views aktualisiert wird.
          if (this.activeGroup().id === result.id)  this.setActiveGroup(result);
          resolve('ok');
        },
        error: (err) => {
          if (apiErrorCode(err) === API_ERROR_CODES.CURRENCY_CHANGE_CONFIRMATION_REQUIRED) {
            // Inzwischen gibt es Buchungen: hasBookings nachziehen, damit der nächste Wechsel gleich nachfragt
            this.groupOverviewList.update(groups => groups.map(gr => gr.id === group.id ? {...gr, hasBookings: true} : gr));
            resolve('confirmation-required');
            return;
          }
          console.error("Error updating group:", err);
          this.showErrorToast("alerts.group.error.update_group");
          resolve('error');
        }
      }));
  }

  /** Löscht die Gruppe; State erst nach Erfolg, Promise wie `addGroup` (DIV-80). */
  deleteGroup(group: Group): Promise<boolean> {
    return new Promise(resolve => this.http
      .delete<void>(`${this.deleteGroupUrl}/${group.id}`)
      .subscribe({
        next: () => {
          this.groupsSideNav.update(groups => groups.filter(gr => 
            gr.id !== group.id
          ));
          this.groupOverviewList.update(groups => groups.filter(gr => 
            gr.id !== group.id
          ));
          this.markGroupsChanged();

          const groups = this.groupsSideNav();
          const hasGroups = groups.length > 0;

          if (this.activeGroup().id === group.id) {
            this.setActiveGroup(hasGroups ? groups[0] : Init.DEFAULT_GROUP);
          };
          resolve(true);
        },
        error: (err) => {
          console.error("Error deleting group:", err);
          this.showErrorToast("alerts.group.error.delete_group");
          resolve(false);
        }
      }));
  }

  /**
   * Nach dem `add-group-member`-Event (DIV-77, D8): Wurde der angemeldete Nutzer selbst aufgenommen, Seitenleiste und
   * Übersicht still neu laden (bestehende `LoadOptions`; Fehler behalten den Stand, kein Toast). Holt eine Währung nach,
   * die das Event veraltet trug oder deren `update-group` vor der Aufnahme kam. Läuft bewusst nicht über den
   * Resync-Throttle (einmaliges, ereignisgebundenes Laden).
   * DIV-135: Ist jemand anderes der aktiven Gruppe beigetreten (ggf. rückwirkend), einmal `triggerUpdate()`, damit
   * Übersicht und Ausgaben die neue Aufteilung laden; andere Gruppen lösen nichts aus.
   */
  refreshAfterMembershipEvent(data: Pick<GroupMembersEvent, 'id' | 'updatedMember'>, user: Pick<User, 'id'> | undefined): void {
    if (isOwnMembershipEvent(data, user)) {
      this.getGroupsForSideNav({ silent: true });
      this.getGroupsForOverview({ silent: true });
      return;
    }
    if (shouldRefetchAfterMembershipEvent(data, user, this.activeGroupId())) this.triggerUpdate();
  }

  /**
   * Nach dem `remove-group-member`-Event (DIV-135, Phase 6b): Wurde jemand anderes aus der aktiven Gruppe entfernt, einmal
   * `triggerUpdate()`, damit Übersicht und Ausgaben (still, Phase 6a) den neuen Stand laden. Die Mitgliederliste hat der
   * Handler schon übernommen, ein späterer Resync sieht dort keinen Unterschied mehr. Eigene Entfernung und andere
   * Gruppen lösen nichts aus.
   */
  refreshAfterMemberRemoved(data: Pick<GroupMembersEvent, 'id' | 'updatedMember'>, user: Pick<User, 'id'> | undefined): void {
    if (shouldRefetchAfterMembershipEvent(data, user, this.activeGroupId())) this.triggerUpdate();
  }

  /**
   * Mitgliederliste beim Resync still neu laden (DIV-36; DIV-135): Platzhalter → kein Request; Liste der aktiven Gruppe →
   * mit `detectMembershipChange` (Änderung von Menge oder Beginn löst einmal `memberUpdated` aus); Liste einer anderen
   * Gruppe → wie bisher ohne Vergleich.
   */
  resyncGroupMembers(isCurrent: () => boolean): void {
    const members = this.groupMembers();
    if (members.flag?.includes(INIT_VALUES.DEFAULT)) return;
    const detectMembershipChange = members.id === this.activeGroupId();
    this.getGroupMembers(members.id, { silent: true, isCurrent, ...(detectMembershipChange ? { detectMembershipChange } : {}) });
  }

  /**
   * Gruppen still nachladen, nachdem ein Beitritt mit zunächst unbekanntem Ausgang (Status 0/5xx) sich als committet
   * erwiesen hat (DIV-127: erneuter Versuch liefert „bereits Mitglied“). Die Mitgliedschaft ist bestätigt geändert:
   * `markGroupsChanged()` verwirft ältere, noch laufende Sidenav-Abrufe, die sonst die nachgeladene Gruppe wieder
   * entfernen könnten (Codex-Implementierungsreview DIV-127, F-001); die Übersicht schützt `overviewRequestSeq`.
   */
  reloadAfterConfirmedJoin(): void {
    this.markGroupsChanged();
    this.getGroupsForSideNav({ silent: true });
    this.getGroupsForOverview({ silent: true });
  }

  /**
   * Lädt die Mitgliedschaftszeiträume des Nutzers in der Gruppe. Wertet von `options` nur `isCurrent` aus (Standard:
   * Sitzungsprüfung, DIV-60); `silent` wird ignoriert, weil kein Aufrufer es braucht – ein Fehler leert die Liste.
   */
  getGroupMembershipHistoryForGroupAndUser(group: Group, options: LoadOptions = {}): void {
    // Antworten aus einer inzwischen beendeten Anmelde-Sitzung verwerfen (DIV-60)
    const isCurrent = options.isCurrent ?? this.sessionGuard();
    this.http
      .get<Zeitraum[]>(`${this.gmhUrl}/${group.id}`)
      .subscribe({
        next: (result) => {
          if (!isCurrent()) return;
          this.groupMembershipHistory.set(result || []);
        },
        error: (err) => {
          if (!isCurrent()) return;
          console.error("Error fetching group membership history:", err);
          this.groupMembershipHistory.set([]);
        }
      })
  }

  /**
   * Lädt die Mitglieder der Gruppe. Das Promise meldet, ob die Antwort übernommen wurde (DIV-80, Ladezustand des
   * Mitglieder-Sheets): `false` bei Fehler und bei verworfener Antwort; weist nie zurück. Bisherige Aufrufer ignorieren es.
   * Mit `discardIfChanged` wird die Antwort auch verworfen, wenn sich die Liste seit dem Start geändert hat (DIV-135);
   * `detectMembershipChange` schließt das ein und löst bei fachlicher Änderung einmal `triggerUpdate()` aus (siehe Option).
   */
  getGroupMembers(groupId: number, options: LoadOptions = {}): Promise<boolean> {
    // Antworten aus einer inzwischen beendeten Anmelde-Sitzung verwerfen (DIV-60)
    const isCurrent = options.isCurrent ?? this.sessionGuard();
    const atStart = this.groupMembers();
    return new Promise(resolve => this.http
      .get<GroupMembers>(`${this.groupMembersUrl}/${groupId}`)
      .subscribe({
        next: (result) => {
          // still: nur übernehmen, wenn inzwischen keine andere Mitgliederliste geöffnet wurde
          if ((options.silent && this.groupMembers().id !== groupId) || !isCurrent()) {
            resolve(false);
            return;
          }
          const detect = !!options.detectMembershipChange;
          if ((options.discardIfChanged || detect) && this.groupMembers() !== atStart) {
            // Überholt (Live-Event o. Ä.): neuerer Stand bleibt; eine verpasste Änderung trotzdem melden
            if (detect && this.membershipChangedInActiveGroup(groupId, atStart, result)) this.triggerUpdate();
            resolve(false);
            return;
          }
          const changed = detect && this.membershipChangedInActiveGroup(groupId, this.groupMembers(), result);
          this.groupMembers.set(result);
          if (changed) this.triggerUpdate();
          resolve(true);
        },
        error: (err) => {
          resolve(false);
          if (options.silent) {
            console.warn("Silent resync of group members failed:", err);
            return;
          }
          if (!isCurrent()) return;
          console.error("Error fetching group members:", err);
          this.groupMembers.set(Init.DEFAULT_GROUP_MEMBERS);
        }
      }));
  }

  private membershipChangedInActiveGroup(groupId: number, previous: GroupMembers, next: GroupMembers): boolean {
    return this.activeGroupId() === groupId && membershipStartsChanged(previous, next);
  }

  /**
   * Entfernt ein Mitglied; State erst nach Erfolg (DIV-80, vorher änderte GroupmembersPage ihn vor der Antwort).
   * Entfernt sich der Nutzer selbst, verschwindet die Gruppe aus Seitenleiste und Übersicht und die aktive Gruppe wird
   * neu bestimmt. Promise wie `addGroup`.
   * DIV-162: Ein 403 wegen veralteten Stands wird still aufgelöst – nur bei Status 403 und nur in der Sitzung des Requests:
   * eigener Austritt mit `NOT_GROUP_OWNER_OR_MEMBER` (schon nicht mehr Mitglied) wirkt wie ein erfolgreicher Austritt
   * (`true`, kein Toast); Entfernen eines anderen mit `NOT_GROUP_MEMBER` lädt die Mitglieder still nach und zeigt nur dann
   * einen Hinweis (`true`), wenn die übernommene Serverantwort die Person nicht mehr enthält. Alles andere: Fehler-Toast.
   * Eine Erfolgsantwort aus einer inzwischen beendeten Sitzung ändert nichts (`false`). Eigener Austritt (Erfolg wie 403)
   * endet gleich: `finishOwnLeave`.
   */
  removeMemberFromGroup(removeMemberDto: RemoveMemberDto): Promise<boolean> {
    const isCurrent = this.sessionGuard();
    // DIV-162 (Implementierungsreview F-002): eine seither bestätigte Änderung der eigenen Gruppen (z. B. erneuter Beitritt)
    // darf eine verspätete 403 zum eigenen Austritt nicht mehr lokal rückgängig machen
    const groupsChangeAtStart = this.groupsChangeCount;
    return new Promise(resolve => this.http
      .post<GroupMembers>(this.removeMemberUrl, removeMemberDto)
      .subscribe({
        next: (result) => {
          if (!isCurrent()) return resolve(false);
          this.groupOverviewList.update(groups => groups.map(gr =>
            gr.id === result.id ? {...gr, memberCount: result.members.length} : gr
          ));
          this.groupMembers.update(members => applyMembersChange(members, result));

          if (this.isOwnRemoval(removeMemberDto)) {
            this.finishOwnLeave(removeMemberDto.id, isCurrent);
          } else {
            this.triggerUpdate();
          }
          resolve(true);
        },
        error: (err) => {
          const code = err?.status === 403 ? apiErrorCode(err) : null;
          const staleStateCode = code === API_ERROR_CODES.NOT_GROUP_OWNER_OR_MEMBER || code === API_ERROR_CODES.NOT_GROUP_MEMBER;
          // Sitzung vor der Einordnung prüfen: `own` vergleicht mit dem jetzt angemeldeten Nutzer (Review F-001)
          if (staleStateCode && !isCurrent()) return resolve(false);
          const own = this.isOwnRemoval(removeMemberDto);
          if (own && code === API_ERROR_CODES.NOT_GROUP_OWNER_OR_MEMBER) {
            if (groupsChangeAtStart !== this.groupsChangeCount) {
              this.reloadGroupsSilently(isCurrent);
              return resolve(false);
            }
            console.warn("Already left group, removing it locally:", removeMemberDto.id);
            this.finishOwnLeave(removeMemberDto.id, isCurrent);
            return resolve(true);
          }
          if (!own && code === API_ERROR_CODES.NOT_GROUP_MEMBER) {
            this.confirmAlreadyRemovedMember(removeMemberDto, isCurrent).then(resolve);
            return;
          }
          console.error("Error removing member from group:", err);
          this.showErrorToast("alerts.group.error.remove_member");
          resolve(false);
        }
      }));
  }

  private isOwnRemoval(removeMemberDto: RemoveMemberDto): boolean {
    return !!this.user && removeMemberDto.member.id === this.user.id;
  }

  /**
   * Eigene Gruppe lokal entfernen (Austritt): Seitenleiste und Übersicht ohne sie, laufende Gruppen- und Übersichtsabrufe
   * mit älterem Stand verwerfen (`markGroupsChanged`, `overviewRequestSeq`), aktive Gruppe neu bestimmen.
   */
  private removeOwnGroupLocally(groupId: number): void {
    this.groupOverviewList.update(groups => groups.filter(gr => gr.id !== groupId));
    this.groupsSideNav.update(groups => groups.filter(gr => gr.id !== groupId));
    this.markGroupsChanged();
    this.overviewRequestSeq++;
    this.updateActiveGroup(this.groupsSideNav(), this.activeGroup());
  }

  /**
   * DIV-162: Die eigenen Gruppen haben sich seit dem Austritts-Request bestätigt geändert – der lokale Stand ist neuer als die
   * 403. Nichts lokal entfernen, sondern Seitenleiste und Übersicht still vom Server abgleichen (ohne Toast).
   */
  private reloadGroupsSilently(isCurrent: () => boolean): void {
    console.warn("Leave answered 403 after a newer group change, reloading groups instead of removing locally");
    this.getGroupsForSideNav({ silent: true, isCurrent });
    this.getGroupsForOverview({ silent: true, isCurrent });
  }

  /**
   * Abschluss des eigenen Austritts (Erfolg oder 403 „schon ausgetreten“, DIV-162): Gruppe lokal entfernen, Änderung
   * melden und die Übersicht still neu laden (ersetzt einen durch die lokale Entfernung verworfenen Abruf). „Keine Gruppen“
   * nur aus einer vollständig geladenen Seitenleiste, wie der WebSocket-Handler in `AppComponent`; vor dem ersten Laden
   * entscheidet der laufende Abruf, den `markGroupsChanged()` neu startet (Codex-Implementierungsreview 2, F-001).
   */
  private finishOwnLeave(groupId: number, isCurrent: () => boolean): void {
    this.removeOwnGroupLocally(groupId);
    this.triggerUpdate();
    this.getGroupsForOverview({ silent: true, isCurrent });
    if (this.groupsSideNav().length === 0 && this.groupsLoaded()) {
      this.enterNoGroupsState();
    }
  }

  /**
   * DIV-162: Der Server kennt die Person nicht mehr als Mitglied. Mitglieder still nachladen (Übersicht läuft unabhängig
   * mit); Hinweis und `true` nur, wenn die Antwort übernommen wurde und die Person nicht enthält – sonst der Fehler-Toast.
   */
  private async confirmAlreadyRemovedMember(removeMemberDto: RemoveMemberDto, isCurrent: () => boolean): Promise<boolean> {
    const groupId = removeMemberDto.id;
    const memberId = removeMemberDto.member.id;
    this.getGroupsForOverview({ silent: true, isCurrent });
    const adopted = await this.getGroupMembers(groupId, { silent: true, detectMembershipChange: true, isCurrent });
    if (!isCurrent()) return false;
    const members = this.groupMembers();
    if (adopted && members.id === groupId && !members.members.some(member => member.id === memberId)) {
      this.alertService.showToast(this.translate.instant("alerts.group.member_already_removed",
        { memberName: removeMemberDto.member.userName }));
      return true;
    }
    console.error("Removing member failed, server still lists the member or the members could not be reloaded:", groupId);
    this.showErrorToast("alerts.group.error.remove_member");
    return false;
  }

  /**
   * Wechselt den Gruppenadmin; geladene Mitgliederliste und Übersicht erst nach Erfolg (DIV-80). Promise wie `addGroup`.
   */
  changeGroupOwner(newOwner: ChangeGroupOwnerDto): Promise<boolean> {
    return new Promise(resolve => this.http
      .post<void>(this.changeGroupOwnerUrl, newOwner)
      .subscribe({
        next: () => {
          this.groupMembers.update(members => applyOwnerChange(members, newOwner));
          this.groupOverviewList.update(groups => applyOwnerChangeToOverview(groups, newOwner));
          resolve(true);
        },
        error: (err) => {
          console.error("Error changing group owner:", err);
          this.showErrorToast("alerts.group.error.change_owner");
          resolve(false);
        }
      }));
  }

  /** Hinweis, wenn die Anlage den gewünschten Gruppenbeginn nicht übernommen hat (DIV-133, `startDateEcho`). */
  private reportStartDateEcho(requested: string | undefined, response: Group): void {
    const echo = startDateEcho(requested, response);
    if (echo === 'missing') {
      this.alertService.showErrorAlert(
        this.translate.instant("alerts.group.start_date_not_saved.header"),
        this.translate.instant("alerts.group.start_date_not_saved.message"));
    } else if (echo === 'differs') {
      this.alertService.showErrorAlert(
        this.translate.instant("alerts.group.start_date_differs.header"),
        this.translate.instant("alerts.group.start_date_differs.message", { date: formatDisplayDate(response.startDate!) }));
    }
  }

  private showErrorToast(key: string): void {
    this.alertService.showToast(this.translate.instant(key));
  }
}

/** Ergebnis von `GroupService.updateGroup` (DIV-77). */
export type UpdateGroupResult = 'ok' | 'confirmation-required' | 'error';

/** Ziel nach der Registrierung (`GroupService.registrationGuard`, DIV-113). */
export type RegistrationTarget = 'welcome' | 'app' | 'none';

/** Ergebnis von `addGroup` (DIV-112): `'stale'` = Antwort einer beendeten Anmelde-Sitzung, ohne jede Wirkung verworfen. */
export type AddGroupResult = 'ok' | 'error' | 'stale';

/**
 * Muss die gespeicherte aktive Gruppe aus der geladenen übernommen werden? Name, Währung (DIV-77) oder fachlicher
 * Gruppenbeginn (DIV-133) weichen ab – auch, wenn die gespeicherte Gruppe ein Feld noch gar nicht kennt.
 */
function activeGroupChanged(active: Group, loaded: Group): boolean {
  return active.name !== loaded.name || active.currencyCode !== loaded.currencyCode || active.startDate !== loaded.startDate;
}
