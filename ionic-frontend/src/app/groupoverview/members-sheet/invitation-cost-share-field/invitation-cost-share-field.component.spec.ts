import { ComponentFixture, TestBed } from '@angular/core/testing';
import { IonicModule } from '@ionic/angular';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { ionicReady } from 'src/testing/ionic-ready';
import { REFERENCE_NOON } from 'src/testing/test-data';
import { provideServiceTesting } from 'src/testing/test-providers';
import { costShareForm, CostShareFormGroup, costShareValidator, toCreateInvitationRequest } from '../invitation-cost-share';
import { CostSharePickerRef, InvitationCostShareFieldComponent } from './invitation-cost-share-field.component';

// DIV-135 (E17/E18, T34): Auswahl des Beteiligungsbeginns beim Erstellen einer Einladung
describe('InvitationCostShareFieldComponent (DIV-135, DIV-156)', () => {
  let fixture: ComponentFixture<InvitationCostShareFieldComponent>;
  let component: InvitationCostShareFieldComponent;
  let form: CostShareFormGroup;

  const GROUP_START = '2025-03-01';
  const el = (): HTMLElement => fixture.nativeElement;
  const text = (selector: string) => el().querySelector(selector)?.textContent?.trim() ?? null;
  const detect = () => fixture.detectChanges();
  const dateItem = () => el().querySelector('ion-item.cost-share-date-item') as HTMLIonItemElement;

  /** ion-datetime-Ersatz: `value` liefert erst nach `confirm()` die angeklickte Auswahl (wie Ionic mit eigenen Buttons). */
  const datetime = (shown: string | null, selected: string | null = shown) => {
    let confirmed = false;
    const confirm = jasmine.createSpy('confirm').and.callFake(async () => { confirmed = true; });
    const ref = { confirm, get value() { return confirmed ? selected : shown; } };
    return ref as unknown as CostSharePickerRef & { confirm: jasmine.Spy };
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
      imports: [IonicModule.forRoot(), TranslateModule, InvitationCostShareFieldComponent],
      providers: [...provideServiceTesting()],
    });
    form = costShareForm(undefined, costShareValidator(() => GROUP_START));
    fixture = TestBed.createComponent(InvitationCostShareFieldComponent);
    component = fixture.componentInstance;
    component.form = form;
    component.groupStartDay = GROUP_START;
    detect();
  });

  afterEach(() => jasmine.clock().uninstall());

  const selected = () => Array.from(el().querySelectorAll('.cost-share-option.selected')).map(item => item.classList[1]);
  const hints = () => Array.from(el().querySelectorAll('.cost-share-hints li')) as HTMLElement[];

  it('Frage und drei Karten mit Titel und Erklärung; Standard „Ab Beitritt“ ausgewählt, ohne Datumszeile und Hinweise (DIV-156)', () => {
    expect(text('.cost-share-question')).toBe('groups.invitation.cost_share.question');
    expect(Array.from(el().querySelectorAll('ion-radio')).map(radio => radio.getAttribute('value') ?? (radio as HTMLIonRadioElement).value))
      .toEqual(['JOIN_DATE', 'GROUP_START', 'CUSTOM']);
    expect(text('.option-join-date .option-title')).toBe('groups.invitation.cost_share.join_date');
    expect(text('.option-join-date .option-description')).toBe('groups.invitation.cost_share.join_date_desc');
    expect(text('.option-group-start .option-title')).toBe('groups.invitation.cost_share.group_start');
    expect(text('.option-group-start .option-description')).toBe('groups.invitation.cost_share.group_start_desc');
    expect(text('.option-custom .option-title')).toBe('groups.invitation.cost_share.custom');
    expect(text('.option-custom .option-description')).toBe('groups.invitation.cost_share.custom_desc');
    expect(component.groupStartText).toBe('01.03.2025');
    expect(selected()).toEqual(['option-join-date']);
    expect(dateItem()).toBeNull();
    expect(el().querySelector('.cost-share-hints')).toBeNull();

    component.openDatePicker();
    expect(component.openPicker()).toBeFalse();
  });

  it('Gruppenbeginn in der Erklärung als dd.MM.yyyy', () => {
    const translate = TestBed.inject(TranslateService);
    translate.setTranslation('de', { groups: { invitation: { cost_share: { group_start_desc: 'Seit {{date}}.' } } } });
    translate.use('de');
    detect();
    expect(text('.option-group-start .option-description')).toBe('Seit 01.03.2025.');
  });

  it('Auswahl über die Karte: Klick auf das Radio der Karte wählt sie aus, Markierung folgt', async () => {
    jasmine.clock().uninstall();
    await ionicReady(el());
    (el().querySelector('.option-custom ion-radio') as HTMLElement).click();
    await ionicReady(el());
    detect();

    expect(form.controls.mode.value).toBe('CUSTOM');
    expect(selected()).toEqual(['option-custom']);
    jasmine.clock().install();
  });

  // Codex-Implementierungsreview (AK2.4): auch ein Tipp nahe am Kartenrand (alle vier Seiten; Ecken sind abgerundet) wählt die Karte
  [
    { name: 'links mittig', at: (box: DOMRect) => [box.left + 3, box.top + box.height / 2] },
    { name: 'oben mittig', at: (box: DOMRect) => [box.left + box.width / 2, box.top + 3] },
    { name: 'rechts mittig', at: (box: DOMRect) => [box.right - 3, box.top + box.height / 2] },
    { name: 'unten mittig', at: (box: DOMRect) => [box.left + box.width / 2, box.bottom - 3] },
  ].forEach(({ name, at }) => {
    it(`gesamte Optionsfläche: Tipp auf den Kartenrand (${name}) wählt die Karte aus`, async () => {
      jasmine.clock().uninstall();
      // feste Lage im Viewport (wie die Layouttests), sonst liefert elementFromPoint in der vollen Suite nichts
      Object.assign(el().style, { position: 'fixed', top: '0', left: '0', width: '360px', zIndex: '10000', display: 'block' });
      detect();
      await ionicReady(el());
      await new Promise(resolve => requestAnimationFrame(resolve));
      const card = el().querySelector('.option-group-start') as HTMLElement;
      const [x, y] = at(card.getBoundingClientRect());
      const target = document.elementFromPoint(x, y) as HTMLElement | null;
      expect(target && card.contains(target)).withContext('Punkt gehört zur Karte').toBeTrue();

      target!.click();
      await ionicReady(el());
      detect();

      expect(form.controls.mode.value).toBe('GROUP_START');
      expect(selected()).toEqual(['option-group-start']);
      jasmine.clock().install();
    });
  });

  it('Radiogruppe ist mit der Frage beschriftet (Screenreader)', () => {
    const group = el().querySelector('ion-radio-group') as HTMLElement;
    const labelId = group.getAttribute('aria-labelledby');
    expect(labelId).toBe('cost-share-question');
    expect(el().querySelector(`#${labelId}`)?.classList).toContain('cost-share-question');
  });

  it('fester Beginn (Gruppenbeginn oder Datum): Hinweisbox mit drei sichtbaren Schutzhinweisen, Wiederverwendbarkeit aufklappbar', () => {
    for (const mode of ['GROUP_START', 'CUSTOM'] as const) {
      component.changeMode(mode);
      detect();
      expect(text('.cost-share-hints .hints-title')).toBe('groups.invitation.cost_share.hints_title');
      expect(hints().map(li => li.textContent!.trim())).toEqual([
        'groups.invitation.cost_share.hint_redistribute', 'groups.invitation.cost_share.hint_settled',
        'groups.invitation.cost_share.hint_removal', 'groups.invitation.cost_share.hint_anyone',
      ]);
      expect(hints().map(li => li.hidden)).withContext('nur „Code wiederverwendbar“ eingeklappt').toEqual([false, false, false, true]);
    }
    component.changeMode('JOIN_DATE');
    detect();
    expect(el().querySelector('.cost-share-hints')).toBeNull();
  });

  it('„Weitere Hinweise“: echter Button mit aria-expanded/aria-controls, blendet den Hinweis ein und aus', () => {
    component.changeMode('GROUP_START');
    detect();
    const toggle = el().querySelector('.hints-toggle') as HTMLButtonElement;
    expect(toggle.tagName).toBe('BUTTON');
    expect(toggle.type).toBe('button');
    expect(toggle.getAttribute('aria-controls')).toBe('cost-share-more-hints');
    expect(el().querySelector('#cost-share-more-hints')?.classList).toContain('hint-anyone');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.textContent!.trim()).toBe('groups.invitation.cost_share.hints_more');

    toggle.click();
    detect();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.textContent!.trim()).toBe('groups.invitation.cost_share.hints_less');
    expect(hints()[3].hidden).toBeFalse();

    toggle.click();
    detect();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(hints()[3].hidden).toBeTrue();
  });

  it('„Ab einem bestimmten Datum“ zeigt die Datumszeile; unbekannter Wert ändert nichts', () => {
    component.changeMode('CUSTOM');
    detect();
    expect(form.controls.mode.value).toBe('CUSTOM');
    expect(dateItem()).not.toBeNull();
    expect(dateItem().disabled).toBeFalse();
    expect(text('.cost-share-date-item .date-caption')).toBe('groups.invitation.cost_share.date_label');
    expect(text('.cost-share-date-item .date-value')).toBe('groups.invitation.cost_share.date_placeholder');
    expect(el().querySelector('.error-cost-share-date')).withContext('Fehler erst nach Erstellversuch').toBeNull();

    component.changeMode('TODAY');
    expect(form.controls.mode.value).toBe('CUSTOM');
  });

  it('Datumszeile nur bei „Ab einem bestimmten Datum“; das gewählte Datum bleibt beim Umschalten erhalten', () => {
    component.changeMode('CUSTOM');
    form.controls.customDate.setValue('2025-04-20');
    detect();
    expect(text('.cost-share-date-item .date-value')).toBe('20.04.2025');

    component.changeMode('GROUP_START');
    detect();
    expect(dateItem()).toBeNull();
    expect(form.controls.customDate.value).toBe('2025-04-20');
    expect(toCreateInvitationRequest(form.getRawValue(), false)).toEqual({ costShareMode: 'GROUP_START' });

    component.changeMode('CUSTOM');
    detect();
    expect(text('.cost-share-date-item .date-value')).toBe('20.04.2025');
  });

  // T34: der UTC-Tag hängt nicht von der Zeitzone des Geräts ab (Instants kurz nach UTC-Mitternacht bzw. abends)
  [
    { instant: '2026-12-21T00:30:00Z', day: '2026-12-21' },
    { instant: '2026-12-20T23:30:00Z', day: '2026-12-20' },
  ].forEach(({ instant, day }) => {
    it(`Picker-Grenzen bei ${instant}: min = Gruppenbeginn, max = ${day} (beim Öffnen berechnet)`, () => {
      jasmine.clock().mockDate(new Date(instant));
      component.changeMode('CUSTOM');
      detect();

      component.openDatePicker();

      expect(component.openPicker()).toBeTrue();
      expect(component.maxDay()).toBe(day);
      expect(component.pickerValue()).toBe(day);
    });
  });

  it('gerenderter Picker: [min] = Gruppenbeginn, [max] = UTC-Tag', async () => {
    jasmine.clock().mockDate(new Date('2026-12-21T00:30:00Z'));
    component.changeMode('CUSTOM');
    detect();
    component.openDatePicker();
    detect();
    const modal = el().querySelector('ion-modal.cost-share-date-picker') as HTMLIonModalElement;
    expect(modal.classList).toContain('date-picker-modal');

    // Der Inhalt des Inline-Modals entsteht erst beim Präsentieren (echte Zeit dafür)
    jasmine.clock().uninstall();
    await ionicReady(el());
    const picker = await waitFor(() =>
      document.querySelector<HTMLIonDatetimeElement>('ion-modal.cost-share-date-picker ion-datetime'));
    expect(picker).withContext('Picker gerendert').not.toBeNull();
    expect(picker!.min).toBe(GROUP_START);
    expect(picker!.max).toBe('2026-12-21');
    // vollständig schließen, damit kein Overlay in andere Specs hineinwirkt (wie group-start-date-field)
    await modal.dismiss();
    detect();
    expect(component.openPicker()).toBeFalse();
    const removed = await waitFor(() => (document.querySelector('ion-modal.show-modal') ? null : true));
    expect(removed).withContext('Picker-Modal aus dem Dokument entfernt').toBeTrue();
    jasmine.clock().install();
  });

  it('übernimmt die Auswahl ohne Verschiebung als ISO-Tag und sendet sie unverändert', async () => {
    component.changeMode('CUSTOM');
    component.openDatePicker();
    const picker = datetime('2025-06-15', '2025-03-01T00:00:00');

    await component.pickDate(picker);
    detect();

    expect(picker.confirm).toHaveBeenCalledOnceWith(false);
    expect(form.controls.customDate.value).toBe('2025-03-01');
    expect(text('.cost-share-date-item .date-value')).toBe('01.03.2025');
    expect(component.openPicker()).toBeFalse();
    expect(form.valid).toBeTrue();
    expect(toCreateInvitationRequest(form.getRawValue(), false))
      .toEqual({ costShareMode: 'CUSTOM', costShareStart: '2025-03-01' });
  });

  it('„Abbrechen“ lässt das Datum unverändert', () => {
    component.changeMode('CUSTOM');
    form.controls.customDate.setValue('2025-04-20');
    component.openDatePicker();
    expect(component.pickerValue()).toBe('2025-04-20');

    component.closeDatePicker();

    expect(form.controls.customDate.value).toBe('2025-04-20');
    expect(component.openPicker()).toBeFalse();
  });

  it('Fehler nach Erstellversuch: ohne Datum Pflichtfeld, außerhalb des Bereichs eigener Text', () => {
    component.changeMode('CUSTOM');
    component.submitted = true;
    detect();
    expect(text('.error-cost-share-date')).toBe('groups.invitation.cost_share.date_required');

    form.controls.customDate.setValue('2025-02-28');
    detect();
    expect(text('.error-cost-share-date')).toBe('groups.invitation.cost_share.date_out_of_range');

    form.controls.customDate.setValue('2025-06-16');
    detect();
    expect(text('.error-cost-share-date')).toBe('groups.invitation.cost_share.date_out_of_range');

    component.changeMode('GROUP_START');
    detect();
    expect(el().querySelector('.error-cost-share-date')).toBeNull();
  });

  it('gesperrt (Request läuft): weder Moduswechsel noch Picker', () => {
    component.disabled = true;
    detect();

    component.changeMode('CUSTOM');
    component.openDatePicker();

    expect(form.controls.mode.value).toBe('JOIN_DATE');
    expect(component.openPicker()).toBeFalse();
    expect((el().querySelector('ion-item.option-custom') as HTMLIonItemElement).disabled).toBeTrue();
  });
});
