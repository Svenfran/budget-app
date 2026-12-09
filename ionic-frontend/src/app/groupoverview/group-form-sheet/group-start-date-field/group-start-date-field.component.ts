import { CommonModule } from '@angular/common';
import { Component, Input, signal } from '@angular/core';
import { IonDatetime, IonicModule } from '@ionic/angular';
import { TranslateModule } from '@ngx-translate/core';
import { formatDisplayDate, isoDayOf } from 'src/app/domains/cartlist/iso-day';
import { LanguageService } from 'src/app/service/language.service';
import { GroupFormGroup, GroupStartMode, utcToday } from '../group-form';

/** Ausschnitt von `IonDatetime`, den `pickDate` braucht (im Test ersetzbar). */
export type StartDatePickerRef = Pick<IonDatetime, 'confirm' | 'value'>;

/**
 * Gruppenbeginn beim Anlegen (DIV-133): „Ab heute“ oder ein früheres Datum, Hinweis „nicht änderbar“ und Feldfehler.
 * Gemeinsam für Gruppen-Sheet und Ersteinrichtung; Werte und Prüfung liegen im Formular des Hosts (`groupForm`,
 * `startDateValidator`). Picker wie in der Ausgleichszahlung (Inhalt bei jedem Öffnen neu erzeugt); höchstens der
 * UTC-Tag, beim Öffnen berechnet, ohne Untergrenze (Ionic bietet dann die letzten 100 Jahre an).
 */
@Component({
  selector: 'app-group-start-date-field',
  templateUrl: './group-start-date-field.component.html',
  styleUrls: ['./group-start-date-field.component.scss'],
  standalone: true,
  imports: [CommonModule, IonicModule, TranslateModule],
})
export class GroupStartDateFieldComponent {
  @Input({ required: true }) form!: GroupFormGroup;
  /** Speicherversuch des Hosts: zeigt Fehler auch ohne Eingabe (wie der Namensfehler). */
  @Input() submitted = false;
  @Input() disabled = false;

  readonly openPicker = signal(false);
  /** Höchstes wählbares Datum, beim Öffnen des Pickers berechnet. */
  readonly maxDay = signal(utcToday());
  readonly currentLang = this.langService.currentLang;

  constructor(private langService: LanguageService) {}

  get mode(): GroupStartMode {
    return this.form.controls.startMode.value;
  }

  get startDate(): string | null {
    return this.form.controls.startDate.value;
  }

  /**
   * Inhalt der Datumszeile: bei „Ab heute“ der Tag, den der Server setzt (UTC-Tag, bei jedem Rendern neu berechnet),
   * sonst das gewählte Datum oder der Platzhalter. Übersetzungsschlüssel bzw. fertiges Datum – die `translate`-Pipe gibt
   * ein Datum unverändert zurück.
   */
  dateValueText(): string {
    if (this.mode !== 'custom') return formatDisplayDate(utcToday());
    return this.startDate ? formatDisplayDate(this.startDate) : 'groups.form_sheet.start_date_placeholder';
  }

  /** Fehler des Gruppen-Validators, nach einem Speicherversuch oder einer Datumsauswahl. */
  errorKey(): string | null {
    if (this.mode !== 'custom') return null;
    if (!this.submitted && !this.form.controls.startDate.dirty) return null;
    if (this.form.errors?.['startDateRequired']) return 'groups.form_sheet.start_date_required';
    if (this.form.errors?.['startDateFuture']) return 'groups.form_sheet.start_date_future';
    return null;
  }

  changeMode(value: unknown): void {
    if (this.disabled || (value !== 'today' && value !== 'custom')) return;
    this.form.controls.startMode.setValue(value);
  }

  /** Startwert des Pickers: das gewählte Datum, sonst der UTC-Tag. */
  pickerValue(): string {
    return this.startDate ?? this.maxDay();
  }

  openDatePicker(): void {
    if (this.disabled || this.mode !== 'custom') return;
    this.maxDay.set(utcToday());
    this.openPicker.set(true);
  }

  /** „OK“: Auswahl zuerst bestätigen (sonst steht in `value` noch der alte Tag), dann unverändert übernehmen. */
  async pickDate(datetime: StartDatePickerRef): Promise<void> {
    await datetime.confirm(false);
    const value = datetime.value;
    if (typeof value === 'string' && value) {
      const control = this.form.controls.startDate;
      control.setValue(isoDayOf(value));
      control.markAsDirty();
    }
    this.openPicker.set(false);
  }

  closeDatePicker(): void {
    this.openPicker.set(false);
  }
}
