import { ComponentFixture, TestBed } from '@angular/core/testing';
import { IonicModule } from '@ionic/angular';
import { TranslateModule } from '@ngx-translate/core';
import { ionicReady } from 'src/testing/ionic-ready';
import { REFERENCE_NOON } from 'src/testing/test-data';
import { provideServiceTesting } from 'src/testing/test-providers';
import { groupForm, GroupFormGroup, toNewGroup } from '../group-form';
import { GroupStartDateFieldComponent, StartDatePickerRef } from './group-start-date-field.component';

// DIV-133: gemeinsamer Baustein „Gruppenbeginn“ (Gruppen-Sheet und Ersteinrichtung)
describe('GroupStartDateFieldComponent (DIV-133)', () => {
  let fixture: ComponentFixture<GroupStartDateFieldComponent>;
  let component: GroupStartDateFieldComponent;
  let form: GroupFormGroup;

  const el = (): HTMLElement => fixture.nativeElement;
  const text = (selector: string) => el().querySelector(selector)?.textContent?.trim() ?? null;
  const detect = () => fixture.detectChanges();

  /** ion-datetime-Ersatz: `value` liefert erst nach `confirm()` die angeklickte Auswahl (wie Ionic mit eigenen Buttons). */
  const datetime = (shown: string | null, selected: string | null = shown) => {
    let confirmed = false;
    const confirm = jasmine.createSpy('confirm').and.callFake(async () => { confirmed = true; });
    const ref = { confirm, get value() { return confirmed ? selected : shown; } };
    return ref as unknown as StartDatePickerRef & { confirm: jasmine.Spy };
  };

  /** Wartet (höchstens ~2 s echte Zeit) auf ein Element, das Ionic asynchron erzeugt. */
  async function waitFor<T>(find: () => T | null): Promise<T | null> {
    for (let i = 0; i < 100; i++) {
      detect();
      const found = find();
      if (found) return found;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    return null;
  }

  beforeEach(() => {
    jasmine.clock().install();
    jasmine.clock().mockDate(REFERENCE_NOON);
    TestBed.configureTestingModule({
      imports: [IonicModule.forRoot(), TranslateModule, GroupStartDateFieldComponent],
      providers: [...provideServiceTesting()],
    });
    form = groupForm('WG');
    fixture = TestBed.createComponent(GroupStartDateFieldComponent);
    component = fixture.componentInstance;
    component.form = form;
    detect();
  });

  afterEach(() => jasmine.clock().uninstall());

  it('Standard „Ab heute“: Datumszeile gesperrt mit dem heutigen Datum, Tipp öffnet keinen Picker; Hinweis sichtbar', () => {
    const item = el().querySelector('ion-item.start-date-item') as HTMLIonItemElement;

    expect(component.mode).toBe('today');
    expect(item.disabled).toBeTrue();
    expect(text('.start-date-item .date-value')).toBe('15.06.2025');
    expect(text('.start-hint')).toBe('groups.form_sheet.start_hint');

    item.click();
    component.openDatePicker();
    expect(component.openPicker()).toBeFalse();
  });

  it('„Ab heute“ zeigt den UTC-Tag, den der Server setzt (westlich von UTC am Abend schon der nächste Tag)', () => {
    jasmine.clock().mockDate(new Date('2026-12-21T01:00:00Z'));
    detect();

    expect(text('.start-date-item .date-value')).toBe('21.12.2026');
  });

  // Gerätebefund: im unten angedockten Sheet ließ die neu eingeblendete Zeile das Sheet nach oben wachsen, der Klick
  // auf „Früheres Datum“ landete auf ihr und öffnete sofort den Picker
  it('Umschalten ändert die Höhe nicht und öffnet keinen Picker', async () => {
    jasmine.clock().uninstall();
    await ionicReady(el());
    const before = el().getBoundingClientRect().height;

    component.changeMode('custom');
    detect();
    await ionicReady(el());

    expect(el().getBoundingClientRect().height).toBe(before);
    expect(component.openPicker()).toBeFalse();
    jasmine.clock().install();
  });

  it('„Früheres Datum“ gibt die Datumszeile frei (noch ohne Wert), Hinweis bleibt', () => {
    component.changeMode('custom');
    detect();

    expect(form.controls.startMode.value).toBe('custom');
    expect((el().querySelector('ion-item.start-date-item') as HTMLIonItemElement).disabled).toBeFalse();
    expect(text('.start-date-item .date-value')).toBe('groups.form_sheet.start_date_placeholder');
    expect(text('.start-hint')).toBe('groups.form_sheet.start_hint');
    expect(el().querySelector('.error-start-date')).withContext('Fehler erst nach Speicherversuch').toBeNull();
  });

  it('Picker: höchstens der UTC-Tag (beim Öffnen berechnet), vorbelegt damit; keine Untergrenze', async () => {
    jasmine.clock().mockDate(new Date('2026-12-21T01:00:00Z'));
    component.changeMode('custom');
    detect();

    component.openDatePicker();
    detect();

    expect(component.openPicker()).toBeTrue();
    expect(component.maxDay()).toBe('2026-12-21');
    expect(component.pickerValue()).toBe('2026-12-21');
    const modal = el().querySelector('ion-modal.start-date-picker') as HTMLIonModalElement;
    expect(modal.classList).toContain('date-picker-modal');
    // Der Inhalt des Inline-Modals entsteht erst beim Präsentieren (echte Zeit dafür)
    jasmine.clock().uninstall();
    await ionicReady(el());
    const picker = await waitFor(() => document.querySelector<HTMLIonDatetimeElement>('ion-modal.start-date-picker ion-datetime'));
    expect(picker).withContext('Picker gerendert').not.toBeNull();
    expect(picker!.max).toBe('2026-12-21');
    expect(picker!.min).toBeUndefined();
    // Modal vollständig schließen (wie Backdrop/Hardware-Back), damit kein Overlay in andere Specs hineinwirkt;
    // didDismiss setzt den Zustand zurück. Das Modal hängt danach noch kurz sichtbar am body und überdeckt sonst die
    // Treffer-Tests der nächsten Spec (CI-Fehler in CartlistPage – Header) – daher mit echter Zeit abwarten.
    await modal.dismiss();
    detect();
    expect(component.openPicker()).toBeFalse();
    const removed = await waitFor(() => (document.querySelector('ion-modal.show-modal') ? null : true));
    expect(removed).withContext('Picker-Modal aus dem Dokument entfernt').toBeTrue();
    jasmine.clock().install();
  });

  it('übernimmt einen Tag 99 Jahre zurück unverändert; der Validator akzeptiert ihn', async () => {
    component.changeMode('custom');
    component.openDatePicker();
    const picker = datetime('2025-06-15', '1927-06-15T00:00:00');

    await component.pickDate(picker);
    detect();

    expect(picker.confirm).toHaveBeenCalledOnceWith(false);
    expect(form.controls.startDate.value).toBe('1927-06-15');
    expect(form.controls.startDate.dirty).toBeTrue();
    expect(form.valid).toBeTrue();
    expect(toNewGroup(form.getRawValue()).startDate).toBe('1927-06-15');
    expect(text('.start-date-item .date-value')).toBe('15.06.1927');
    expect(component.openPicker()).toBeFalse();
  });

  it('„Abbrechen“ lässt das Datum unverändert; erneut geöffnet zeigt der Picker den Formularwert', () => {
    form.patchValue({ startMode: 'custom', startDate: '2025-06-10' });
    component.openDatePicker();

    component.closeDatePicker();

    expect(component.openPicker()).toBeFalse();
    expect(form.controls.startDate.value).toBe('2025-06-10');
    component.openDatePicker();
    expect(component.pickerValue()).toBe('2025-06-10');
  });

  it('Fehler nach Speicherversuch: ohne Datum Pflichtfeld, Zukunft eigener Text', () => {
    component.changeMode('custom');
    component.submitted = true;
    detect();
    expect(text('.error-start-date')).toBe('groups.form_sheet.start_date_required');

    form.controls.startDate.setValue('2025-06-16');
    detect();
    expect(text('.error-start-date')).toBe('groups.form_sheet.start_date_future');
  });

  it('gesperrt (Speichern läuft): weder Moduswechsel noch Picker', () => {
    component.disabled = true;

    component.changeMode('custom');
    component.openDatePicker();

    expect(form.controls.startMode.value).toBe('today');
    expect(component.openPicker()).toBeFalse();
  });
});
