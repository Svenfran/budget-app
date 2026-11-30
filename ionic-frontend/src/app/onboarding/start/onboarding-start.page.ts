import { Component, OnInit, signal } from '@angular/core';
import { MenuController } from '@ionic/angular';
import { TranslateService } from '@ngx-translate/core';
import {
  currencyOptions, CurrencyOption, GROUP_NAME_MAX_LENGTH, groupForm, GroupFormGroup, toGroup,
} from 'src/app/groupoverview/group-form-sheet/group-form';
import { GroupService } from 'src/app/service/group.service';
import { DEFAULT_USE_CASE, nameAfterSelection, USE_CASES, UseCaseKey, useCaseText } from '../use-cases';

/** Ziel nach erfolgreicher Anlage: die Ausgabenliste der neuen aktiven Gruppe (DIV-114). */
export const AFTER_CREATE_URL = '/domains/tabs/cartlist';

/**
 * Ersteinrichtung „Wie möchtest du Divvy nutzen?“ (DIV-114) – für jeden Nutzer ohne Gruppe (ersetzt `/no-group`).
 * Anwendungsfall wählen (nur Vorschlag für den Namen), Namen und Währung festlegen, Gruppe über das bestehende
 * `GroupService.addGroup` anlegen. Erfolg: direkt in die Ausgabenliste. Fehler: Eingaben bleiben, erneuter Versuch
 * möglich; ein stiller Abgleich der Gruppen verlässt die Seite, falls die Gruppe trotz Fehler angelegt wurde oder der
 * Nutzer inzwischen Mitglied einer Gruppe ist.
 */
@Component({
  selector: 'app-onboarding-start',
  templateUrl: './onboarding-start.page.html',
  styleUrls: ['./onboarding-start.page.scss'],
  standalone: false
})
export class OnboardingStartPage implements OnInit {

  readonly useCases = USE_CASES;
  readonly useCaseText = useCaseText;
  readonly maxLength = GROUP_NAME_MAX_LENGTH;
  readonly currencyOptions: CurrencyOption[] = currencyOptions();
  readonly form: GroupFormGroup = groupForm('');
  readonly selected = signal<UseCaseKey>(DEFAULT_USE_CASE);
  /** Anlage läuft: Karten, Felder und Button gesperrt, zweiter Tipp bewirkt nichts. */
  readonly saving = signal(false);
  /** Erstellen mit ungültigem Formular versucht: ab dann zeigt das Feld seinen Fehler auch ohne Eingabe. */
  readonly submitted = signal(false);

  constructor(
    private groupService: GroupService,
    private menuCtrl: MenuController,
    private translate: TranslateService,
  ) {}

  ngOnInit() {
    this.form.controls.name.setValue(this.suggestion(this.selected()));
  }

  ionViewWillEnter() {
    // Übersetzungen können beim ersten Aufbau noch fehlen: unberührten Vorschlag neu setzen, Eingaben bleiben erhalten
    if (!this.form.dirty) this.form.controls.name.setValue(this.suggestion(this.selected()));
  }

  ionViewDidEnter() {
    this.menuCtrl.enable(false);
  }

  ionViewWillLeave() {
    this.menuCtrl.enable(true);
  }

  get name() { return this.form.controls.name; }

  showNameError(): boolean {
    return this.name.invalid && (this.name.dirty || this.submitted());
  }

  select(key: UseCaseKey) {
    if (this.saving() || key === this.selected()) return;
    const name = nameAfterSelection(this.name.value, this.suggestion(this.selected()), this.suggestion(key));
    this.name.setValue(name);
    this.selected.set(key);
  }

  async onSubmit() {
    if (this.saving()) return;
    if (this.form.invalid) {
      this.submitted.set(true);
      return;
    }
    const isCurrent = this.groupService.sessionGuard();
    const group = toGroup(this.form.getRawValue());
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

  private suggestion(key: UseCaseKey): string {
    return this.translate.instant(useCaseText(key, 'default_name'));
  }
}
