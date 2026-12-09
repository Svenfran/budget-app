import { Component, computed, effect, OnInit, signal, untracked, WritableSignal } from '@angular/core';
import { MenuController, ModalController } from '@ionic/angular';
import { TranslateService } from '@ngx-translate/core';
import { GroupJoinFlow } from 'src/app/components/group-join-sheet/group-join-flow';
import { groupJoinPreviewSheetModalOptions } from 'src/app/components/group-join-sheet/group-join-preview-sheet.component';
import { JOIN_CONTEXT_LOST_ROLE, JOIN_SUCCESS_ROLE } from 'src/app/components/group-join-sheet/group-join-sheet-roles';
import {
  currencyOptions, CurrencyOption, GROUP_NAME_MAX_LENGTH, groupForm, GroupFormGroup, toNewGroup,
} from 'src/app/groupoverview/group-form-sheet/group-form';
import { JoinedGroupDto } from 'src/app/groupoverview/model/joined-group-dto';
import { AlertService } from 'src/app/service/alert.service';
import { GroupInvitationService } from 'src/app/service/group-invitation.service';
import { GroupService } from 'src/app/service/group.service';
import {
  DEFAULT_USE_CASE, JOIN_OPTION, nameAfterSelection, OnboardingOption, USE_CASES, UseCaseKey, useCaseText,
} from '../use-cases';

/** Ziel nach erfolgreicher Anlage bzw. erfolgreichem Beitritt: die Ausgabenliste der neuen aktiven Gruppe (DIV-114/128). */
export const AFTER_CREATE_URL = '/domains/tabs/cartlist';

/**
 * Ersteinrichtung „Wie möchtest du Divvy nutzen?“ (DIV-114) – für jeden Nutzer ohne Gruppe (ersetzt `/no-group`).
 * Anwendungsfall wählen (nur Vorschlag für den Namen), Namen und Währung festlegen, Gruppe über das bestehende
 * `GroupService.addGroup` anlegen. Erfolg: direkt in die Ausgabenliste. Fehler: Eingaben bleiben, erneuter Versuch
 * möglich; ein stiller Abgleich der Gruppen verlässt die Seite, falls die Gruppe trotz Fehler angelegt wurde oder der
 * Nutzer inzwischen Mitglied einer Gruppe ist.
 *
 * Vierte Option „Gruppe beitreten“ (DIV-128) über den gemeinsamen `GroupJoinFlow` (wie das Beitritts-Sheet): Code
 * inline, die Vorschau mit Bestätigung legt sich als Bottom Sheet darüber (`GroupJoinPreviewSheetComponent`, Entscheidung
 * im Phasen-Review). Pro Seiteneintritt ein neuer Flow (Ionic verwendet die Seite z. B. nach Profil → zurück wieder);
 * ein erfolgreicher Beitritt derselben Sitzung wird auch nach dem Verlassen übernommen.
 * „Bereits Mitglied“ heißt hier immer veralteter lokaler Stand: Hinweis und stiller Abgleich, der die Seite verlässt.
 */
@Component({
  selector: 'app-onboarding-start',
  templateUrl: './onboarding-start.page.html',
  styleUrls: ['./onboarding-start.page.scss'],
  standalone: false
})
export class OnboardingStartPage implements OnInit {

  readonly useCases = USE_CASES;
  readonly joinOption = JOIN_OPTION;
  readonly useCaseText = useCaseText;
  readonly maxLength = GROUP_NAME_MAX_LENGTH;
  readonly currencyOptions: CurrencyOption[] = currencyOptions();
  readonly form: GroupFormGroup = groupForm('');
  readonly selected = signal<OnboardingOption>(DEFAULT_USE_CASE);
  readonly joining = computed(() => this.selected() === JOIN_OPTION.key);
  /**
   * Anlage oder Beitritt läuft: Karten, Felder und Buttons gesperrt, zweiter Tipp bewirkt nichts. Wird mit dem
   * Beitritts-Flow geteilt; nach Erfolg bleibt die Seite bis zum Navigationsergebnis gesperrt.
   */
  readonly saving = signal(false);
  /** Erstellen mit ungültigem Formular versucht: ab dann zeigt das Feld seinen Fehler auch ohne Eingabe. */
  readonly submitted = signal(false);
  /** Beitritts-Flow der aktuellen Darstellung; `ionViewWillEnter` ersetzt ihn (DIV-128, Review F-001). */
  readonly joinFlow: WritableSignal<GroupJoinFlow>;

  /** Zuletzt gewählter Anwendungsfall: Grundlage des Namensvorschlags, auch während „Gruppe beitreten“ gewählt ist. */
  private lastUseCase: UseCaseKey = DEFAULT_USE_CASE;
  /** Offenes Vorschau-Sheet bzw. eines, das gerade erzeugt wird. */
  private previewSheet: HTMLIonModalElement | null = null;
  private previewSheetOpening = false;

  constructor(
    private groupService: GroupService,
    private invitationService: GroupInvitationService,
    private alertService: AlertService,
    private menuCtrl: MenuController,
    private modalCtrl: ModalController,
    private translate: TranslateService,
  ) {
    this.joinFlow = signal(this.createJoinFlow(''));
    // Steht die Vorschau (nach „Einladung prüfen“ oder Enter im Feld), legt sich das Vorschau-Sheet darüber
    effect(() => {
      const flow = this.joinFlow();
      if (flow.step() === 'preview') untracked(() => this.openPreviewSheet(flow));
    });
  }

  ngOnInit() {
    this.form.controls.name.setValue(this.suggestion(this.lastUseCase));
  }

  ionViewWillEnter() {
    // Übersetzungen können beim ersten Aufbau noch fehlen: unberührten Vorschlag neu setzen, Eingaben bleiben erhalten
    if (!this.form.dirty) this.form.controls.name.setValue(this.suggestion(this.lastUseCase));
    // Neuer Flow mit dem Sitzungskontext von jetzt; nur die getippte Eingabe wird übernommen
    const previous = this.joinFlow();
    previous.detach();
    this.joinFlow.set(this.createJoinFlow(previous.code()));
  }

  ionViewDidEnter() {
    this.menuCtrl.enable(false);
  }

  ionViewWillLeave() {
    this.menuCtrl.enable(true);
    // Späte Antworten ändern keine Anzeige mehr; ein erfolgreicher Beitritt wird trotzdem übernommen. Das Sheet ist ein
    // globales Overlay und schließt mit (auch während eines Beitritts).
    this.joinFlow().detach();
    this.closePreviewSheet(JOIN_CONTEXT_LOST_ROLE);
  }

  get name() { return this.form.controls.name; }

  showNameError(): boolean {
    return this.name.invalid && (this.name.dirty || this.submitted());
  }

  select(key: OnboardingOption) {
    if (this.saving() || key === this.selected()) return;
    // Wechsel zu oder weg von „Gruppe beitreten“: Vorschau, laufende Prüfung und Fehler verwerfen, der Code bleibt
    if (key === JOIN_OPTION.key || this.joining()) this.joinFlow().reset();
    if (key !== JOIN_OPTION.key) {
      const name = nameAfterSelection(this.name.value, this.suggestion(this.lastUseCase), this.suggestion(key));
      this.name.setValue(name);
      this.lastUseCase = key;
    }
    this.selected.set(key);
  }

  async onSubmit() {
    if (this.saving() || this.joining()) return;
    // Gruppenbeginn gegen den UTC-Tag *jetzt* prüfen (DIV-133): die Uhr allein löst keine Validierung aus
    this.form.updateValueAndValidity();
    if (this.form.invalid) {
      this.submitted.set(true);
      return;
    }
    const isCurrent = this.groupService.sessionGuard();
    const group = toNewGroup(this.form.getRawValue());
    this.saving.set(true);
    this.form.disable({ emitEvent: false });
    // Nach Erfolg bleibt die Seite gesperrt, bis sie verlassen ist: Die Navigation (beim ersten Mal mit Laden des
    // Lazy-Moduls) dauert, ein zweiter Tipp legte sonst eine weitere Gruppe an (Codex-Implementierungsreview F-002).
    let keepLocked = false;
    try {
      const result = await this.groupService.addGroup(group);
      // Antwort nach Logout/Nutzerwechsel: weder navigieren noch abgleichen
      if (result === 'stale' || !isCurrent()) return;
      if (result === 'ok') {
        // nur eine gescheiterte Navigation entsperrt wieder (die Gruppe existiert dann schon; sie liegt in der Seitenleiste)
        keepLocked = await this.groupService.leaveNoGroupsState(AFTER_CREATE_URL);
        return;
      }
      // Fehler (Hinweis kommt aus addGroup): Wurde die Gruppe trotzdem angelegt oder ist der Nutzer inzwischen Mitglied,
      // verlässt der stille Abgleich die Seite – so entsteht beim erneuten Versuch möglichst keine doppelte Gruppe.
      this.groupService.getGroupsForSideNav({ silent: true, isCurrent });
    } finally {
      if (!keepLocked) {
        this.saving.set(false);
        this.form.enable({ emitEvent: false });
      }
    }
  }

  private createJoinFlow(code: string): GroupJoinFlow {
    const flow = new GroupJoinFlow({
      invitationService: this.invitationService,
      groupService: this.groupService,
      isCurrent: this.groupService.sessionGuard(),
      saving: this.saving,
      onJoined: group => this.onJoined(group),
      // Variante B: Mitgliedschaft auf dem Server, lokal 0 Gruppen – der Abgleich verlässt die Ersteinrichtung (Übersicht)
      onAlreadyMember: () => this.groupService.reloadAfterConfirmedJoin(),
      applyJoinAfterDetach: true,
    });
    if (code) flow.onCodeInput(code);
    return flow;
  }

  /**
   * Beitritt erfolgreich (auch nach dem Verlassen der Seite, gleiche Sitzung): Gruppe übernehmen und aktiv setzen, Toast,
   * Ersteinrichtung in die Ausgabenliste verlassen. Wie nach der Anlage bleibt die Seite gesperrt, bis navigiert ist.
   */
  private async onJoined(group: JoinedGroupDto): Promise<void> {
    this.groupService.addJoinedGroup(group);
    this.alertService.showToast(this.translate.instant('groups.join.joined', { group: group.name }));
    this.saving.set(true);
    await this.closePreviewSheet(JOIN_SUCCESS_ROLE);
    const navigated = await this.groupService.leaveNoGroupsState(AFTER_CREATE_URL);
    if (!navigated) this.saving.set(false);
  }

  /**
   * Vorschau-Sheet zum Flow öffnen (höchstens eins). Schließt der Nutzer es (X, Abbrechen, Backdrop, Hardware-Back),
   * geht der Flow zurück zur Codeeingabe; der Code bleibt. Lässt es sich nicht öffnen, ebenfalls zurück.
   */
  private async openPreviewSheet(flow: GroupJoinFlow): Promise<void> {
    if (this.previewSheet || this.previewSheetOpening || flow.isDetached) return;
    this.previewSheetOpening = true;
    try {
      const modal = await this.modalCtrl.create(
        groupJoinPreviewSheetModalOptions(flow, this.translate.instant('groups.join.title')));
      // inzwischen verlassen oder Vorschau verworfen: nicht mehr zeigen
      if (flow.isDetached || flow.step() !== 'preview') {
        modal.remove();
        return;
      }
      this.previewSheet = modal;
      modal.onDidDismiss().then(({ role }) => {
        if (this.previewSheet === modal) this.previewSheet = null;
        if (role !== JOIN_SUCCESS_ROLE && flow.step() === 'preview') flow.back();
      });
      await modal.present();
    } catch (err) {
      console.error('Vorschau-Sheet konnte nicht geöffnet werden:', err);
      this.previewSheet = null;
      flow.back();
    } finally {
      this.previewSheetOpening = false;
    }
  }

  private async closePreviewSheet(role: string): Promise<void> {
    const modal = this.previewSheet;
    this.previewSheet = null;
    await modal?.dismiss(undefined, role);
  }

  private suggestion(key: UseCaseKey): string {
    return this.translate.instant(useCaseText(key, 'default_name'));
  }
}
