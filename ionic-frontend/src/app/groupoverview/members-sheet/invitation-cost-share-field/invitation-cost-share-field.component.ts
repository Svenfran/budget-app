import { CommonModule } from '@angular/common';
import { Component, Input, signal } from '@angular/core';
import { IonDatetime, IonicModule } from '@ionic/angular';
import { TranslateModule } from '@ngx-translate/core';
import { formatDisplayDate, isoDayOf, utcToday } from 'src/app/domains/cartlist/iso-day';
import { LanguageService } from 'src/app/service/language.service';
import { CostShareMode } from '../../model/group-invitation-dto';
import { CostShareFormGroup } from '../invitation-cost-share';

/** Ausschnitt von `IonDatetime`, den `pickDate` braucht (im Test ersetzbar). */
export type CostSharePickerRef = Pick<IonDatetime, 'confirm' | 'value'>;

const MODES: readonly CostShareMode[] = ['JOIN_DATE', 'GROUP_START', 'CUSTOM'];

/**
 * Beteiligungsbeginn beim Erstellen einer Einladung (DIV-135, E17/E18; Muster `group-start-date-field`, DIV-133):
 * Frage mit drei Auswahlkarten „Ab Beitritt“ / „Ab Gruppenbeginn“ / „Ab einem bestimmten Datum“ (DIV-156), Datumszeile nur
 * bei „Ab einem bestimmten Datum“, Feldfehler und – nur bei festem Datum – die Hinweisbox ohne Zahlen (Wiederverwendbarkeit
 * des Codes aufklappbar). Werte und Prüfung liegen im Formular des Hosts (`costShareForm`, `costShareValidator`).
 * Der Picker reicht vom Gruppenbeginn bis zum UTC-Tag der Geräteuhr (beim Öffnen berechnet); die Auswahl wird als
 * ISO-Tag ohne Umwandlung übernommen.
 */
@Component({
  selector: 'app-invitation-cost-share-field',
  templateUrl: './invitation-cost-share-field.component.html',
  styleUrls: ['./invitation-cost-share-field.component.scss'],
  standalone: true,
  imports: [CommonModule, IonicModule, TranslateModule],
})
export class InvitationCostShareFieldComponent {
  @Input({ required: true }) form!: CostShareFormGroup;
  /** Untergrenze des Pickers und angezeigter Gruppenbeginn (ISO-Tag). */
  @Input({ required: true }) groupStartDay!: string;
  /** Erstellversuch des Hosts: zeigt Fehler auch ohne Eingabe. */
  @Input() submitted = false;
  @Input() disabled = false;

  readonly openPicker = signal(false);
  /** Höchstes wählbares Datum, beim Öffnen des Pickers berechnet. */
  readonly maxDay = signal(utcToday());
  readonly currentLang = this.langService.currentLang;
  /** „Weitere Hinweise“ aufgeklappt (nur der Hinweis zur Wiederverwendbarkeit des Codes). */
  readonly hintsExpanded = signal(false);

  constructor(private langService: LanguageService) {}

  get mode(): CostShareMode {
    return this.form.controls.mode.value;
  }

  get customDate(): string | null {
    return this.form.controls.customDate.value;
  }

  get groupStartText(): string {
    return formatDisplayDate(this.groupStartDay);
  }

  /** Fester Beginn gewählt: dann erscheinen die Hinweise. */
  get fixed(): boolean {
    return this.mode !== 'JOIN_DATE';
  }

  /** Inhalt der Datumszeile: das gewählte Datum (nur bei „Ab Datum“), sonst der Platzhalter. */
  dateValueText(): string {
    return this.mode === 'CUSTOM' && this.customDate
      ? formatDisplayDate(this.customDate) : 'groups.invitation.cost_share.date_placeholder';
  }

  /** Fehler des Gruppen-Validators, nach einem Erstellversuch oder einer Datumsauswahl. */
  errorKey(): string | null {
    if (this.mode !== 'CUSTOM') return null;
    if (!this.submitted && !this.form.controls.customDate.dirty) return null;
    if (this.form.errors?.['costShareDateRequired']) return 'groups.invitation.cost_share.date_required';
    if (this.form.errors?.['costShareDateOutOfRange']) return 'groups.invitation.cost_share.date_out_of_range';
    return null;
  }

  toggleHints(): void {
    this.hintsExpanded.update(expanded => !expanded);
  }

  changeMode(value: unknown): void {
    if (this.disabled || !MODES.includes(value as CostShareMode)) return;
    this.form.controls.mode.setValue(value as CostShareMode);
  }

  /** Startwert des Pickers: das gewählte Datum, sonst der UTC-Tag. */
  pickerValue(): string {
    return this.customDate ?? this.maxDay();
  }

  openDatePicker(): void {
    if (this.disabled || this.mode !== 'CUSTOM') return;
    this.maxDay.set(utcToday());
    this.openPicker.set(true);
  }

  /** „OK“: Auswahl zuerst bestätigen (sonst steht in `value` noch der alte Tag), dann unverändert übernehmen. */
  async pickDate(datetime: CostSharePickerRef): Promise<void> {
    await datetime.confirm(false);
    const value = datetime.value;
    if (typeof value === 'string' && value) {
      const control = this.form.controls.customDate;
      control.setValue(isoDayOf(value));
      control.markAsDirty();
    }
    this.openPicker.set(false);
  }

  closeDatePicker(): void {
    this.openPicker.set(false);
  }
}
