import { Component, computed, DestroyRef, effect, Input, OnDestroy, OnInit, signal, untracked, WritableSignal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { AlertController, ModalController } from '@ionic/angular';
import { TranslateService } from '@ngx-translate/core';
import { AuthService } from 'src/app/auth/auth.service';
import { UserDto } from 'src/app/model/user-dto';
import { GroupMember } from 'src/app/groupmembers/model/groupmembers-dto';
import { formatDisplayDate, groupMinDay, isValidIsoDay } from 'src/app/domains/cartlist/iso-day';
import { GroupService } from 'src/app/service/group.service';
import { memberActions, MemberActions } from '../group-permissions';
import { GROUP_GONE_ROLE } from '../group-sheet-roles';
import { OverviewService } from 'src/app/domains/overview/service/overview.service';
import { ScientificCurrencyPipe } from 'src/app/pipe/scientific.pipe';
import { DEFAULT_CURRENCY } from 'src/app/constants/currency';
import { labelText, MemberLabel, memberLabels } from 'src/app/service/member-label';
import { AlertService } from 'src/app/service/alert.service';
import { GroupInvitationService } from 'src/app/service/group-invitation.service';
import { ShareService } from 'src/app/service/share.service';
import { ActiveCostShare, GroupInvitationDto } from '../model/group-invitation-dto';
import {
  costShareDisplay, costShareEchoMissing, costShareForm, costShareModeKey, costShareSetting, costShareValidator,
  initialCostShareValue, toCreateInvitationRequest,
} from './invitation-cost-share';
import { invitationValidity, isInvitationExpired } from './invitation-validity';

export type MembersSheetView = 'list' | 'invite';
/**
 * Einstieg: `manage` = „Mitglieder verwalten“ (Gruppenübersicht), `invite` = direkt „Personen einladen“ aus dem Empty State
 * einer Tab-Seite – nur die Einladungsansicht, ohne Wechsel zur Mitgliederliste.
 */
export type MembersSheetEntry = 'manage' | 'invite';
export type MembersLoadState = 'loading' | 'loaded' | 'error';
/** Einladungsstatus (DIV-126): `idle` = nicht geladen (kein Admin), `loaded` = bestätigter Stand (auch „keine“). */
export type InvitationState = 'idle' | 'loading' | 'loaded' | 'error';
/**
 * Unterschritt der Einladungsansicht (DIV-135, D1): `code` = Code anzeigen bzw. Status laden, `settings` = Auswahl des
 * Beteiligungsbeginns mit „Code erstellen“, `conflict` = aktiver Code mit anderer Einstellung (409), ausdrücklich ersetzen.
 */
export type InviteStep = 'code' | 'settings' | 'conflict';

/** Anzeige einer Einstellung (DIV-156): Modus als i18n-Key, Datum bereits als dd.MM.yyyy. */
export interface SettingDisplay {
  modeKey: string;
  date: string | null;
}
/**
 * Gegenüberstellung im Konfliktschritt (DIV-156): bisherige Einstellung des aktiven Codes (`null` = Details unbekannt)
 * und die gewünschte aus der Auswahl.
 */
export interface ConflictComparison {
  previous: SettingDisplay | null;
  requested: SettingDisplay;
}

/** Intervall, in dem die Restgültigkeit der Einladung neu berechnet wird, solange das Sheet offen ist. */
export const INVITATION_TICK_MS = 60_000;

/** Rolle, mit der das Sheet nach dem eigenen Austritt schließt. */
export const MEMBERS_SHEET_LEFT_ROLE = 'left';

/**
 * Rolle, mit der das Sheet im Einstieg `invite` schließt, wenn es dort nichts mehr zu tun gibt (Einladung deaktiviert,
 * keine Admin-Rolle): `canDismiss` lässt sie wie GROUP_GONE_ROLE vor allen Sperren durch.
 */
export const MEMBERS_SHEET_INVITE_DONE_ROLE = 'invite-done';

/**
 * „Mitglieder verwalten“ als Bottom Sheet (DIV-80, ersetzt GroupmembersPage). Ein Sheet mit internem View-State
 * (`view`, geteilt mit membersSheetModalOptions): Mitgliederliste oder „Personen einladen“ – nie ein zweites Sheet.
 *
 * - Laden (Codex F-003, F-005): `groupMembers` ist ein globaler State und kann noch eine andere Gruppe enthalten. Liste
 *   und Aktionen erscheinen nur bei `loadState === 'loaded'` und passender Gruppen-ID; Antworten nach dem Schließen
 *   verwirft `isCurrent`. Ein Ladefehler zeigt eine Meldung mit „Erneut versuchen“.
 * - Aktionen (Rechte: memberActions): „Zum Admin machen“ (Bestätigungs-Alert, E1), „Mitglied entfernen“ (bisheriger
 *   Bestätigungs-Alert). Den State ändert GroupService erst nach Erfolg; Live-Events halten die Liste aktuell (E5).
 * - Hinzufügen nur per Einladung (DIV-129): Das direkte Hinzufügen per E-Mail ist entfernt.
 * - Verschwindet die Gruppe (gelöscht, Nutzer entfernt), schließt das Sheet mit GROUP_GONE_ROLE; spätere Ergebnisse
 *   bewirken nichts mehr (Codex F-002).
 * - Einladungen (DIV-126, nur Admin): „Personen einladen“ ist die zweite Ansicht (`'invite'`); die Liste zeigt die aktive
 *   Einladung. Seit DIV-135 (D1) erstellt das Öffnen keinen Code mehr: Mit bestätigtem gültigem Code zeigt die Ansicht ihn
 *   samt Einstellung (Status wird frisch geladen), ohne gültigen Code die Auswahl des Beteiligungsbeginns
 *   (`inviteStep`), bei unbekanntem Status erst nach dem Laden eins von beiden. Ein 409 führt in den Konfliktschritt; erst
 *   „Neuen Code … erstellen“ sendet `replaceExisting`. Nach dem Deaktivieren geht es zurück zur Liste. Der Einladungsstatus lebt nur in diesem Sheet (nicht live synchronisiert). `invitationGeneration` ist die
 *   einzige Quelle für „Antwort noch gültig?“: erhöht beim Start jedes Ladens, jeder Mutation, bei Admin-Verlust und
 *   beim Schließen – ältere Antworten überschreiben so nie einen neueren Stand. Toasts zu Aktionsfehlern zeigt das Sheet,
 *   und nur für noch gültige Ergebnisse.
 * - Einstieg `invite` (Empty States der Tabs): Das Sheet startet in der Einladungsansicht und zeigt den Code, sobald die
 *   geladene Liste den Nutzer als Admin bestätigt (erst dann der Abruf – der Empty State selbst sendet nichts).
 *   Statt zur Liste zurückzukehren (Deaktivieren, Admin-Verlust) schließt es mit MEMBERS_SHEET_INVITE_DONE_ROLE; ein
 *   Ladefehler der Mitglieder zeigt „Erneut versuchen“ in der Ansicht.
 */
@Component({
  selector: 'app-members-sheet',
  templateUrl: './members-sheet.component.html',
  styleUrls: ['./members-sheet.component.scss'],
  standalone: false,
})
export class MembersSheetComponent implements OnInit, OnDestroy {

  /** ID des eigenen Modals (membersSheetModalOptions): Schließen trifft nur dieses Sheet. */
  @Input() modalId!: string;
  @Input() groupId!: number;
  @Input() groupName = '';
  @Input() saving!: WritableSignal<boolean>;
  @Input() view!: WritableSignal<MembersSheetView>;
  @Input() entry: MembersSheetEntry = 'manage';

  readonly userId = signal<number | undefined>(undefined);
  readonly loadState = signal<MembersLoadState>('loading');

  /** Geladene Mitgliederliste genau dieser Gruppe – sonst null (Ladezustand). */
  readonly members = computed(() => {
    const groupMembers = this.groupService.groupMembers();
    return this.loadState() === 'loaded' && groupMembers.id === this.groupId ? groupMembers : null;
  });
  /** Admin zuerst, dann die Mitglieder (wie GroupService.groupMembersWithOwner). */
  readonly rows = computed(() => this.members() ? this.groupService.groupMembersWithOwner() : []);
  /** Angemeldeter Nutzer mit dem Namen aus dem Profil (DIV-124: aktuellste Namensquelle). */
  private readonly userName = signal('');
  /**
   * Unterscheidbare Namen (DIV-124): gleichnamige Personen mit „(#id)“. Ich zuerst (Profilname), dann Owner und
   * Mitglieder dieser Gruppe (`rows` ist nur gefüllt, wenn die geladene Liste zu `groupId` gehört).
   */
  private readonly labels = computed(() => {
    const userId = this.userId();
    return memberLabels([...(userId !== undefined ? [{ id: userId, userName: this.userName() }] : []), ...this.rows()]);
  });
  readonly isAdmin = computed(() => {
    const members = this.members();
    return !!members && members.ownerId === this.userId();
  });

  /** Einladung des letzten bestätigten Stands (`null` = keine aktive). */
  readonly invitation = signal<GroupInvitationDto | null>(null);
  readonly invitationState = signal<InvitationState>('idle');
  /** „Jetzt“ für die Restgültigkeit; tickt alle INVITATION_TICK_MS, solange das Sheet offen ist. */
  readonly now = signal(new Date());
  /** Widerruf läuft (ab dem Tipp, auch während der Bestätigung): sperrt Einladungsaktionen, nicht das Schließen. */
  readonly revokePending = signal(false);
  /** Teilen-Dialog offen: sperrt einen zweiten Tipp auf „Einladung teilen“, nicht das Schließen des Sheets. */
  readonly sharing = signal(false);
  /**
   * „Zum Admin machen“/„Mitglied entfernen“ läuft (ab dem Tipp: Saldo-Abfrage, Bestätigung, Request) – wie `revokePending`
   * gegen einen zweiten Dialog vor oder während der Bestätigung; sperrt nicht das Schließen.
   */
  readonly memberActionPending = signal(false);
  /** Einladungsaktionen gesperrt (Request läuft, Widerruf oder Mitglieder-Aktion in Bestätigung). */
  readonly invitationBusy = computed(() => this.saving() || this.revokePending() || this.memberActionPending());
  /** Mitglieder-Aktionen gesperrt: wie `invitationBusy`, so ist nie mehr als ein Bestätigungsdialog offen. */
  readonly memberActionsBusy = this.invitationBusy;
  readonly invitationExpired = computed(() => {
    const invitation = this.invitation();
    return !!invitation && isInvitationExpired(invitation.expiresAt, this.now());
  });
  /** Gültige (nicht abgelaufene) Einladung – Grundlage für Statuszeile und Code-Anzeige. */
  readonly activeInvitation = computed(() => this.invitationExpired() ? null : this.invitation());
  readonly validity = computed(() => {
    const invitation = this.invitation();
    return invitation ? invitationValidity(invitation.expiresAt, this.now()) : null;
  });
  /** Unterschritt der Einladungsansicht (DIV-135). */
  readonly inviteStep = signal<InviteStep>('code');
  /** Gruppenbeginn als ISO-Tag (Fallback Erstellungstag): Untergrenze der Auswahl und Vergleich „ab Gruppenbeginn“. */
  readonly groupStartDay = computed(() => {
    const group = this.groupService.groupOverviewList().find(entry => entry.id === this.groupId);
    return group ? groupMinDay(group) : null;
  });
  /** Auswahl des Beteiligungsbeginns; geprüft gegen Gruppenbeginn und UTC-Tag. */
  readonly costShareForm = costShareForm(undefined, costShareValidator(() => this.groupStartDay()));
  /** „Code erstellen“ versucht: Feldfehler auch ohne Eingabe. */
  readonly costShareSubmitted = signal(false);
  /** Einstellung des aktiven Codes aus dem letzten 409 (Konfliktschritt). */
  readonly conflictActive = signal<ActiveCostShare | null>(null);
  /** Backend hat den festen Beginn nicht übernommen (R2 Kap. 17.2): Hinweis beim Code, bis zur nächsten Aktion. */
  readonly rollbackNotice = signal(false);
  /** Einstellung des angezeigten Codes für die Einstellungskarte (DIV-156): Modus und – bei festem Beginn – Datum. */
  readonly activeSetting = computed((): SettingDisplay | null => {
    const active = this.activeInvitation();
    return active ? this.settingDisplay(active.costShareStart) : null;
  });
  /** Konfliktschritt sichtbar: Kopf „Einladung ersetzen?“ mit Sync-Icon, ohne Gruppennamen (DIV-156, F3). */
  readonly replaceHeader = computed(() => this.view() === 'invite' && this.invitationState() === 'loaded'
    && this.inviteStep() === 'conflict' && !!this.conflictActive());
  private invitationGeneration = 0;
  /** Laden für diese Admin-Phase gestartet (Admin-Start-Effect lädt einmal; Admin-Verlust setzt zurück). */
  private invitationStarted = false;
  private tickTimer: ReturnType<typeof setInterval> | undefined;

  /** ⋮-Menü eines Mitglieds: ein Popover für alle Zeilen. */
  memberMenuOpen = false;
  memberMenuEvent: Event | undefined;
  private memberMenuId: number | null = null;

  /** Sheet ist geschlossen oder schließt gerade: keine weiteren Aktionen, späte Ergebnisse ohne Wirkung. */
  private closed = false;
  private loadGeneration = 0;
  /** Gerade offener Bestätigungs-Alert (schließt mit dem Sheet). */
  private openAlert: HTMLIonAlertElement | undefined;
  private readonly currencyPipe = new ScientificCurrencyPipe();

  constructor(
    private modalCtrl: ModalController,
    private alertCtrl: AlertController,
    private groupService: GroupService,
    private authService: AuthService,
    private translate: TranslateService,
    private destroyRef: DestroyRef,
    private overviewService: OverviewService,
    private invitationService: GroupInvitationService,
    private alertService: AlertService,
    private shareService: ShareService,
  ) {
    // Gruppe für den Nutzer verschwunden (Löschung, eigene Entfernung – auch per Live-Event): Sheet schließen
    effect(() => {
      const list = this.groupService.groupOverviewList();
      if (this.closed || list.some(group => group.id === this.groupId)) return;
      this.closeWith(GROUP_GONE_ROLE);
    });
    // Einladungsstatus (DIV-126): laden, sobald der Nutzer als Admin feststeht; bei Admin-Verlust (z. B. Live-Event
    // `change-owner`) verwerfen und zur Liste zurück – Nicht-Admins senden keinen Request. Läuft gerade eine Aktion,
    // wird der Abruf nach deren Ende nachgeholt (Codex-Implementierungsreview F-002: Rolle verloren und zurückerhalten,
    // während ein Request lief) – der Effect beobachtet dafür auch `invitationBusy`.
    effect(() => {
      const admin = this.isAdmin();
      const busy = this.invitationBusy();
      // Einstieg `invite`: `isAdmin` bleibt beim Eintreffen einer Liste ohne Admin-Rolle `false` – die Liste selbst beobachten
      const listLoaded = !!this.members();
      untracked(() => {
        if (this.closed) return;
        if (this.entry === 'invite' && !admin) {
          // nur eine bestätigte Liste ohne Admin-Rolle schließt (nicht ein Neuladen, bei dem `members()` kurz null ist)
          if (listLoaded) this.closeWith(MEMBERS_SHEET_INVITE_DONE_ROLE);
          return;
        }
        if (admin && !this.invitationStarted) {
          if (busy) return;
          this.invitationStarted = true;
          if (this.entry === 'invite') this.showInvitationCode();
          else this.loadInvitation();
        } else if (!admin && this.invitationStarted) {
          this.onAdminLost();
        }
      });
    });
    // DIV-135 (D1): Zeigt die Ansicht den Code-Schritt, aber der bestätigte Stand hat keinen gültigen Code (Abruf ohne
    // Code, Ablauf während das Sheet offen ist), geht es zur Auswahl – vorbelegt mit der Einstellung des letzten Codes.
    effect(() => {
      const inInvite = this.view() === 'invite';
      const loaded = this.invitationState() === 'loaded';
      const active = !!this.activeInvitation();
      const step = this.inviteStep();
      untracked(() => {
        if (!this.closed && inInvite && loaded && !active && step === 'code') this.enterSettings();
      });
    });
  }

  ngOnInit() {
    this.tickTimer = setInterval(() => this.now.set(new Date()), INVITATION_TICK_MS);
    // Abo endet mit dem Sheet; bei Logout kein Request ohne Token (wie bisher GroupmembersPage, DIV-60)
    this.authService.user.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(user => {
      if (!user) return;
      this.userId.set(user.id);
      this.userName.set(user.name);
      this.load();
    });
  }

  ngOnDestroy() {
    this.closed = true;
    this.invitationGeneration++;
    clearInterval(this.tickTimer);
    this.dismissOpenAlert();
  }

  /** Lädt die Mitglieder; nur die jeweils letzte Antwort einer noch offenen Instanz zählt (F-003, F-005). */
  async load() {
    const generation = ++this.loadGeneration;
    const sameSession = this.groupService.sessionGuard();
    this.loadState.set('loading');
    const ok = await this.groupService.getGroupMembers(this.groupId, {
      isCurrent: () => sameSession() && !this.closed && generation === this.loadGeneration,
    });
    if (this.closed || generation !== this.loadGeneration) return;
    this.loadState.set(ok ? 'loaded' : 'error');
  }

  actionsFor(member: UserDto): MemberActions {
    const members = this.members();
    return members ? memberActions(members, this.userId(), member.id) : { makeAdmin: false, remove: false };
  }

  hasActions(member: UserDto): boolean {
    const actions = this.actionsFor(member);
    return actions.makeAdmin || actions.remove;
  }

  /** „Mitglied seit“ (DIV-135): Beginn der aktuellen Mitgliedschaft als `dd.MM.yyyy`, nur bei gültigem Kalendertag. */
  memberSince(member: GroupMember): string | null {
    return isValidIsoDay(member.membershipStart) ? formatDisplayDate(member.membershipStart) : null;
  }

  isOwner(member: UserDto): boolean {
    return this.members()?.ownerId === member.id;
  }

  openMemberMenu(event: Event, member: UserDto) {
    event.stopPropagation();
    this.memberMenuId = member.id;
    this.memberMenuEvent = event;
    this.memberMenuOpen = true;
  }

  closeMemberMenu() {
    this.memberMenuOpen = false;
  }

  /** Label eines Mitglieds (DIV-124): Name und ggf. Zusatz „(#id)“ getrennt, für die Anzeige in der Liste. */
  memberLabel(member: UserDto): MemberLabel {
    return this.labels().get(member.id) ?? { name: member.userName, suffix: '' };
  }

  /** Name eines Mitglieds als ein Text, mit Zusatz bei Namensgleichheit (Dialoge, aria-label; DIV-124). */
  memberText(member: UserDto): string {
    return labelText(this.memberLabel(member));
  }

  /** Mitglied des offenen Menüs aus der aktuellen Liste (kann per Live-Event inzwischen verschwunden sein). */
  menuMember(): UserDto | undefined {
    return this.rows().find(member => member.id === this.memberMenuId);
  }

  /** „Zum Admin machen“ (E1): erst nach Bestätigung; der bisherige Admin verliert danach seine Admin-Rechte. */
  async makeAdmin(member: UserDto) {
    if (this.closed || this.memberActionsBusy()) return;
    const sameSession = this.groupService.sessionGuard();
    this.memberActionPending.set(true);
    try {
      const confirmed = await this.confirm('alerts.group.change_owner', { memberName: this.memberText(member), group: this.groupName });
      if (!confirmed || this.closed || this.saving()) return;
      const ok = await this.run(() => this.groupService.changeGroupOwner({ newOwner: { id: member.id, userName: member.userName }, groupId: this.groupId }));
      if (ok && !this.closed) this.reloadMembersAfterOwnerChange(sameSession);
    } finally {
      this.memberActionPending.set(false);
    }
  }

  /**
   * DIV-135 (D2): Nach dem eigenen Owner-Wechsel einmal still neu laden, damit „Mitglied seit“ der beiden Personen den
   * Server-Wert zeigt (Event und Antwort tragen ihn nicht). Still, damit die Liste nicht dem Ladezustand weicht; eine
   * Antwort, die eine inzwischen geänderte Liste überschreiben würde, wird verworfen. Fehler behalten den Stand, kein Toast.
   */
  private reloadMembersAfterOwnerChange(sameSession: () => boolean): void {
    void this.groupService.getGroupMembers(this.groupId, {
      silent: true,
      discardIfChanged: true,
      isCurrent: () => sameSession() && !this.closed,
    });
  }

  /**
   * „Mitglied entfernen“ bzw. eigener Austritt mit Bestätigungs-Alert; nach dem eigenen Austritt schließt das Sheet.
   * DIV-109: Hat das Mitglied einen offenen Saldo, nennt der Alert ihn (eigener Text für Austritt und Entfernen) – ohne
   * zu blockieren. Saldo 0, unbekannt oder nicht ladbar: der bisherige Alert.
   */
  async removeMember(member: UserDto) {
    if (this.closed || this.memberActionsBusy()) return;
    this.memberActionPending.set(true);
    try {
      const balance = await this.openBalance(member.id);
      if (this.closed) return;
      const own = member.id === this.userId();
      const key = balance === null ? 'alerts.group.remove_member'
        : own ? 'alerts.group.leave_open_balance' : 'alerts.group.remove_member_open_balance';
      const params: Record<string, string> = { memberName: this.memberText(member), group: this.groupName };
      if (balance !== null) params['balance'] = this.currencyPipe.transform(balance, this.currencyCode());
      const confirmed = await this.confirm(key, params);
      if (!confirmed || this.closed || this.saving()) return;
      const ok = await this.run(() => this.groupService.removeMemberFromGroup({ id: this.groupId, name: this.groupName, member }));
      if (ok && member.id === this.userId()) this.closeWith(MEMBERS_SHEET_LEFT_ROLE);
    } finally {
      this.memberActionPending.set(false);
    }
  }

  close() {
    this.modalCtrl.dismiss(undefined, 'close', this.modalId);
  }

  /** „Personen einladen“ bzw. Statuszeile: Einladungsansicht im selben Sheet (DIV-126), Einstieg nach D1 (DIV-135). */
  openInvite() {
    if (this.closed || this.invitationBusy() || !this.isAdmin()) return;
    this.view.set('invite');
    this.showInvitationCode();
  }

  /** „Erneut versuchen“ in der Einladungsansicht: wie beim Öffnen. */
  retryInvite() {
    if (this.closed || this.invitationBusy() || !this.isAdmin()) return;
    this.showInvitationCode();
  }

  /**
   * Einstieg in die Einladungsansicht (DIV-135, D1), nie mit POST: bestätigter gültiger Code → Code zeigen und Status
   * frisch laden (er bleibt dabei sichtbar); bestätigt keiner oder abgelaufen → Auswahl ohne Request; Status unbekannt
   * oder fehlerhaft → laden, danach Code bzw. (über den Effect) Auswahl. Ein Ladefehler zeigt „Erneut versuchen“.
   */
  private showInvitationCode() {
    this.rollbackNotice.set(false);
    this.conflictActive.set(null);
    if (this.invitationState() === 'loaded' && !this.activeInvitation()) {
      this.enterSettings();
      return;
    }
    this.inviteStep.set('code');
    this.loadInvitation();
  }

  /**
   * „Andere Beteiligung wählen“ bzw. Einstieg ohne gültigen Code: Auswahl, vorbelegt mit der Einstellung des letzten
   * bekannten Codes (sonst „Ab Beitritt“). Sendet nichts.
   */
  openSettings() {
    if (this.closed || this.invitationBusy() || !this.isAdmin()) return;
    this.enterSettings();
  }

  /** Auswahl ohne Sperrprüfung (auch aus dem Effect, während eine gerade beendete Aktion noch `saving` hält). */
  private enterSettings() {
    this.costShareForm.reset(initialCostShareValue(this.invitation(), this.groupStartDay()));
    this.costShareSubmitted.set(false);
    this.conflictActive.set(null);
    this.rollbackNotice.set(false);
    this.inviteStep.set('settings');
  }

  /** „Abbrechen“ in der Auswahl (nur mit gültigem Code): zurück zum Code, ohne Request. */
  cancelSettings() {
    if (this.closed || this.invitationBusy() || !this.activeInvitation()) return;
    this.inviteStep.set('code');
  }

  /** „Code erstellen“ in der Auswahl: Formular revalidieren, dann POST mit Body ohne `replaceExisting`. */
  submitCostShare() {
    if (this.closed || this.invitationBusy() || !this.isAdmin()) return;
    this.costShareSubmitted.set(true);
    // Die Uhr allein löst keine Prüfung aus (Obergrenze UTC-Tag): vor dem Senden neu prüfen
    this.costShareForm.updateValueAndValidity();
    if (this.costShareForm.invalid) return;
    this.createInvitation(false);
  }

  /**
   * Gegenüberstellung im Konfliktschritt (DIV-156, AK4.2): bisherige Einstellung aus dem 409 – unbekannte Details als
   * `null`, angezeigt neutral, nie als „ab Beitritt“ (F-003) – und die gewünschte aus der Auswahl. Bewusst eine Methode,
   * kein `computed`: die Auswahl ist ein FormGroup ohne Signal; im Konfliktschritt ist sie nicht änderbar.
   */
  conflictComparison(): ConflictComparison | null {
    const active = this.conflictActive();
    if (!active) return null;
    return {
      previous: active.known ? this.settingDisplay(active.costShareStart) : null,
      requested: this.requestedDisplay(),
    };
  }

  /** „Neuen Code erstellen“ im Konfliktschritt (DIV-156): erst hier `replaceExisting: true`. */
  replaceInvitation() {
    if (this.closed || this.invitationBusy() || !this.isAdmin() || this.inviteStep() !== 'conflict') return;
    this.costShareForm.updateValueAndValidity();
    if (this.costShareForm.invalid) {
      // Datum inzwischen außerhalb des Bereichs (Tageswechsel): zurück zur Auswahl mit Feldfehler
      this.costShareSubmitted.set(true);
      this.inviteStep.set('settings');
      return;
    }
    this.createInvitation(true);
  }

  /** „Aktuellen Code behalten“: Status laden und den aktiven Code zeigen; ein Fehler bleibt im Konfliktschritt (Toast). */
  async keepCurrentInvitation() {
    if (this.closed || this.invitationBusy() || !this.isAdmin()) return;
    const generation = ++this.invitationGeneration;
    const sameSession = this.groupService.sessionGuard();
    const isCurrent = () => this.invitationCurrent(generation, sameSession);
    this.saving.set(true);
    try {
      const result = await this.invitationService.getActiveInvitation(this.groupId, { isCurrent });
      if (result.status === 'stale' || !isCurrent()) return;
      if (result.status === 'ok') {
        this.conflictActive.set(null);
        this.inviteStep.set('code');
        this.applyInvitation(result.invitation);
      } else {
        this.showToast('groups.invitation.load_error');
      }
    } finally {
      this.saving.set(false);
    }
  }

  /**
   * Lädt den Einladungsstatus. Ein bereits bestätigter Stand bleibt während des Ladens sichtbar (Spinner nur ohne Daten)
   * und bei einem Fehler erhalten; ohne bestätigten Stand zeigt ein Fehler „Erneut versuchen“. Startet nicht, solange
   * eine Einladungsaktion läuft.
   */
  async loadInvitation() {
    if (this.closed || this.invitationBusy() || !this.isAdmin()) return;
    const generation = ++this.invitationGeneration;
    const sameSession = this.groupService.sessionGuard();
    const isCurrent = () => this.invitationCurrent(generation, sameSession);
    if (this.invitationState() !== 'loaded') this.invitationState.set('loading');
    const result = await this.invitationService.getActiveInvitation(this.groupId, { isCurrent });
    if (result.status === 'stale' || !isCurrent()) return;
    if (result.status === 'ok') {
      this.applyInvitation(result.invitation);
    } else if (this.invitationState() !== 'loaded') {
      this.invitationState.set('error');
    }
  }

  /**
   * POST mit der Auswahl als Body (DIV-135; ersetzt eine abgelaufene Einladung serverseitig). Ergebnisse: `ok` → Code mit
   * Echo-Prüfung (fester Beginn angefordert, aber nicht übernommen → Hinweis, kein zweiter Request, R2 Kap. 17.2);
   * `conflict` → Konfliktschritt ohne weiteren Request; `invalid_start` → Toast, Auswahl bleibt; sonst Toast.
   */
  private async createInvitation(replaceExisting: boolean) {
    const generation = ++this.invitationGeneration;
    const sameSession = this.groupService.sessionGuard();
    const isCurrent = () => this.invitationCurrent(generation, sameSession);
    const request = toCreateInvitationRequest(this.costShareForm.getRawValue(), replaceExisting);
    this.rollbackNotice.set(false);
    this.saving.set(true);
    try {
      const result = await this.invitationService.createInvitation(this.groupId, request, { isCurrent });
      if (result.status === 'stale' || !isCurrent()) return;
      switch (result.status) {
        case 'ok':
          this.conflictActive.set(null);
          this.inviteStep.set('code');
          this.applyInvitation(result.invitation);
          this.rollbackNotice.set(costShareEchoMissing(request, result.invitation));
          break;
        case 'conflict':
          this.conflictActive.set(result.active);
          this.inviteStep.set('conflict');
          break;
        case 'invalid_start':
          this.inviteStep.set('settings');
          this.showToast('groups.invitation.cost_share.start_invalid_error');
          break;
        default:
          this.settleAfterFailedMutation();
          this.showToast('groups.invitation.create_error');
      }
    } finally {
      this.saving.set(false);
    }
  }

  /**
   * „Einladung deaktivieren“ mit Bestätigung. `revokePending` sperrt synchron ab dem Tipp (vor der Alert-Erstellung)
   * gegen einen zweiten Dialog. Der Kontext (Sitzung, Sheet offen, Admin, Einladungs-Generation) wird vor dem Dialog
   * erfasst und nach dessen Erstellung, nach der Bestätigung und vor dem DELETE geprüft (Codex-Review 2 F-001).
   */
  async revokeInvitation() {
    if (this.closed || this.invitationBusy() || !this.isAdmin()) return;
    this.revokePending.set(true);
    try {
      const sameSession = this.groupService.sessionGuard();
      const startGeneration = this.invitationGeneration;
      const stillAllowed = () => this.invitationCurrent(startGeneration, sameSession);
      const confirmed = await this.confirm('alerts.group.revoke_invitation', { group: this.groupName }, stillAllowed);
      if (!confirmed || !stillAllowed()) return;

      const generation = ++this.invitationGeneration;
      const isCurrent = () => this.invitationCurrent(generation, sameSession);
      this.saving.set(true);
      try {
        const result = await this.invitationService.revokeInvitation(this.groupId, { isCurrent });
        if (result === 'stale' || !isCurrent()) return;
        if (result === 'ok') {
          this.invitation.set(null);
          this.invitationState.set('loaded');
          // zurück zur Mitgliederliste (DIV-127, Zusatzphase 6): ohne Code gäbe es in der Ansicht nichts mehr zu tun;
          // im Einstieg `invite` gibt es keine Liste – zurück zur Seite
          if (this.entry === 'invite') this.closeWith(MEMBERS_SHEET_INVITE_DONE_ROLE);
          else this.view.set('list');
        } else {
          this.settleAfterFailedMutation();
          this.showToast('groups.invitation.revoke_error');
        }
      } finally {
        this.saving.set(false);
      }
    } finally {
      this.revokePending.set(false);
    }
  }

  /**
   * Kopiert nur den Code (Anzeigeformat `XXXX-XXXX`). Lokale Aktion ohne Request; der Toast erscheint nur, wenn Sheet und
   * Sitzung noch dieselben sind (Codex-Review 2, optional).
   */
  async copyCode() {
    const active = this.activeInvitation();
    if (this.closed || !active) return;
    const sameSession = this.groupService.sessionGuard();
    const copied = await this.shareService.copy(active.code);
    if (this.closed || !sameSession()) return;
    this.showToast(copied ? 'groups.invitation.copied' : 'groups.invitation.copy_error');
  }

  /**
   * Natives Teilen (E6): Text mit Gruppenname, Code und Restgültigkeit, ohne Link (AK6). Ohne Teilen-Möglichkeit kopiert
   * der ShareService nur den Code; ein Abbruch bleibt still. Toasts nur bei unverändertem Kontext.
   */
  async shareInvitation() {
    if (this.closed || this.sharing()) return;
    // Restgültigkeit zum Zeitpunkt des Teilens, nicht des letzten Minuten-Ticks (Codex-Implementierungsreview F-001)
    this.now.set(new Date());
    const active = this.activeInvitation();
    const validity = this.validity();
    if (this.closed || this.sharing() || !active || !validity) return;
    const sameSession = this.groupService.sessionGuard();
    this.sharing.set(true);
    try {
      const outcome = await this.shareService.share({
        title: this.translate.instant('groups.invitation.share_title', { group: this.groupName }),
        text: this.translate.instant('groups.invitation.share_text', {
          group: this.groupName,
          code: active.code,
          validity: this.translate.instant(validity.key, validity.params),
        }),
        dialogTitle: this.translate.instant('groups.invitation.share_dialog_title'),
        fallbackCopyText: active.code,
      });
      if (this.closed || !sameSession()) return;
      if (outcome === 'copied') this.showToast('groups.invitation.copied');
      else if (outcome === 'error') this.showToast('groups.invitation.share_error');
    } finally {
      this.sharing.set(false);
    }
  }

  /**
   * Bestätigten Einladungsstand übernehmen. `now` wird mitgesetzt (Codex-Implementierungsreview F-001): sonst rechnet die
   * Restgültigkeit bis zum nächsten Tick mit einem älteren „jetzt“, und eine frisch erstellte 7-Tage-Einladung erscheint
   * aufgerundet als „Noch 8 Tage gültig“.
   */
  private applyInvitation(invitation: GroupInvitationDto | null) {
    this.rollbackNotice.set(false);
    this.now.set(new Date());
    this.invitation.set(invitation);
    this.invitationState.set('loaded');
  }

  /** Gehört ein Einladungsergebnis noch zu diesem Sheet, dieser Sitzung, der Admin-Rolle und dem neuesten Request? */
  private invitationCurrent(generation: number, sameSession: () => boolean): boolean {
    return sameSession() && !this.closed && generation === this.invitationGeneration && this.isAdmin();
  }

  /**
   * Nach einer fehlgeschlagenen Mutation (Codex-Review 3): Sie hat einen evtl. laufenden Ladevorgang verworfen, also darf
   * kein `loading` stehen bleiben – ein bestätigter Stand bleibt, ohne ihn erscheint „Erneut versuchen“.
   */
  private settleAfterFailedMutation() {
    if (this.invitationState() !== 'loaded') this.invitationState.set('error');
  }

  /** Admin-Rolle verloren: laufende Einladungsantworten verwerfen, Status vergessen, zurück zur Liste. */
  private onAdminLost() {
    this.invitationGeneration++;
    this.invitationStarted = false;
    this.invitation.set(null);
    this.invitationState.set('idle');
    this.inviteStep.set('code');
    this.conflictActive.set(null);
    this.rollbackNotice.set(false);
    if (this.view() === 'invite') this.view.set('list');
    if (this.revokePending()) this.dismissOpenAlert();
  }

  /** Modus-Key und Datum (dd.MM.yyyy) einer bekannten Code-Einstellung (`costShareSetting`, DIV-156). */
  private settingDisplay(costShareStart: string | null | undefined): SettingDisplay {
    const display = costShareDisplay(costShareSetting(costShareStart, this.groupStartDay()));
    return { modeKey: display.modeKey, date: display.day ? formatDisplayDate(display.day) : null };
  }

  /**
   * Gewünschte Einstellung aus der Auswahl, wie sie gesendet wurde: der gewählte Modus, bei festem Beginn mit Datum
   * (Gruppenbeginn bzw. eigener Tag). Ein eigener Tag gleich dem Gruppenbeginn bleibt „Ab einem bestimmten Datum“.
   */
  private requestedDisplay(): SettingDisplay {
    const { mode, customDate } = this.costShareForm.getRawValue();
    const day = mode === 'GROUP_START' ? this.groupStartDay() : mode === 'CUSTOM' ? customDate : null;
    return { modeKey: costShareModeKey(mode), date: day ? formatDisplayDate(day) : null };
  }

  private showToast(key: string) {
    this.alertService.showToast(this.translate.instant(key));
  }

  /**
   * Offener Gesamtsaldo des Mitglieds in dieser Gruppe (DIV-109), auf Cent gerundet ≠ 0; sonst `null` (auch wenn er nicht
   * ladbar ist oder das Mitglied in den Salden fehlt). Während der Abfrage ist das Sheet wie bei einem Request gesperrt,
   * ein zweites Auslösen wirkt also nicht.
   */
  private async openBalance(memberId: number): Promise<number | null> {
    this.saving.set(true);
    try {
      const balances = await this.overviewService.loadUserBalances(this.groupId);
      const diff = balances?.find(user => user.userId === memberId)?.diff;
      return diff !== undefined && Math.round(diff * 100) !== 0 ? diff : null;
    } finally {
      this.saving.set(false);
    }
  }

  /** Währung der Gruppe für den Saldo im Alert (wie die übrige Betragsanzeige, DIV-77). */
  private currencyCode(): string {
    return this.groupService.groupOverviewList().find(group => group.id === this.groupId)?.currencyCode ?? DEFAULT_CURRENCY;
  }

  /** Führt einen Request mit Schließ-Sperre aus; der Service weist nie zurück. */
  private async run(request: () => Promise<boolean>): Promise<boolean> {
    this.saving.set(true);
    try {
      return await request();
    } catch (err) {
      console.error('Error in members sheet:', err);
      return false;
    } finally {
      this.saving.set(false);
    }
  }

  /**
   * Bestätigungs-Alert (`<key>.header/message/cancel/ok`); true nur bei der bestätigenden Aktion. Der Alert gehört zum
   * Sheet (Codex-Implementierungsreview F-002): Ist das Sheet beim Fertigstellen schon zu, erscheint er nicht; schließt
   * das Sheet, während er offen ist (Gruppenverlust, Logout), schließt er mit.
   * `isCurrent` (DIV-126, Codex-Review 2 F-001): zusätzlicher Kontext des Aufrufers, geprüft nach der Erstellung (ungültig →
   * nie angezeigt) und nach dem Schließen; Standard „Sheet noch offen“ (bisheriges Verhalten).
   */
  private async confirm(key: string, params: Record<string, string>, isCurrent: () => boolean = () => !this.closed): Promise<boolean> {
    const alert = await this.alertCtrl.create({
      header: this.translate.instant(`${key}.header`),
      message: this.translate.instant(`${key}.message`, params),
      buttons: [
        { text: this.translate.instant(`${key}.cancel`), role: 'cancel' },
        { text: this.translate.instant(`${key}.ok`), role: 'confirm' },
      ],
    });
    if (this.closed || !isCurrent()) {
      // Ionic hängt den Alert schon beim Erzeugen an; nie präsentiert hilft nur remove() (Codex-Review 2 F-003)
      alert.remove();
      return false;
    }
    this.openAlert = alert;
    try {
      await alert.present();
      const { role } = await alert.onDidDismiss();
      return role === 'confirm' && !this.closed && isCurrent();
    } finally {
      if (this.openAlert === alert) this.openAlert = undefined;
    }
  }

  private closeWith(role: string) {
    if (this.closed) return;
    this.closed = true;
    this.invitationGeneration++;
    this.memberMenuOpen = false;
    this.dismissOpenAlert();
    this.modalCtrl.dismiss(undefined, role, this.modalId);
  }

  private dismissOpenAlert() {
    this.openAlert?.dismiss().catch(() => undefined);
    this.openAlert = undefined;
  }
}
