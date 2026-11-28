import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ReactiveFormsModule } from '@angular/forms';
import { IonicModule, ModalController } from '@ionic/angular';
import { TranslateModule } from '@ngx-translate/core';
import { AlertService } from 'src/app/service/alert.service';
import { UserprofileService } from 'src/app/userprofile/service/userprofile.service';
import { alertServiceSpy, provideServiceTesting } from 'src/testing/test-providers';
import { PasswordResetModalComponent } from './password-reset-modal.component';

// Modal für Passwort-Reset Schritt 2 (DIV-121): Absenden, Erfolg/Fehler, „Code erneut senden“, Abbrechen
describe('PasswordResetModalComponent (DIV-121)', () => {
  let fixture: ComponentFixture<PasswordResetModalComponent>;
  let component: PasswordResetModalComponent;
  let userprofile: jasmine.SpyObj<UserprofileService>;
  let modalCtrl: jasmine.SpyObj<ModalController>;
  let alerts: jasmine.SpyObj<AlertService>;

  const el = (): HTMLElement => fixture.nativeElement;
  const submitButton = () => el().querySelector('ion-button.btn-submit') as HTMLIonButtonElement;
  const resendButton = () => el().querySelector('ion-button.btn-resend') as HTMLIonButtonElement;

  function fillValid(code = ' 042917 ') {
    component.form.setValue({ code, newPassword: 'neues-passwort', newPasswordConfirmed: 'neues-passwort' });
    fixture.detectChanges();
  }

  /** Letzte Callbacks eines Service-Aufrufs: [onSuccess, onDone]. */
  function callbacks(spy: jasmine.Spy): [() => void, () => void] {
    const args = spy.calls.mostRecent().args;
    return [args[1], args[2]];
  }

  beforeEach(() => {
    userprofile = jasmine.createSpyObj<UserprofileService>('UserprofileService', ['confirmPasswordReset', 'requestPasswordReset']);
    modalCtrl = jasmine.createSpyObj<ModalController>('ModalController', ['dismiss']);
    modalCtrl.dismiss.and.resolveTo(true);
    alerts = alertServiceSpy();
    TestBed.configureTestingModule({
      declarations: [PasswordResetModalComponent],
      imports: [IonicModule.forRoot(), ReactiveFormsModule, TranslateModule],
      providers: [
        ...provideServiceTesting(),
        { provide: UserprofileService, useValue: userprofile },
        { provide: ModalController, useValue: modalCtrl },
        { provide: AlertService, useValue: alerts },
      ],
    });
    fixture = TestBed.createComponent(PasswordResetModalComponent);
    component = fixture.componentInstance;
    component.email = 'anna@divvy.test';
    fixture.detectChanges();
  });

  it('sperrt Absenden, solange das Formular ungültig ist, und ruft den Service nicht auf', () => {
    expect(submitButton().disabled).toBeTrue();

    component.submit();

    expect(userprofile.confirmPasswordReset).not.toHaveBeenCalled();
    expect(component.code!.touched).toBeTrue();
  });

  it('sendet E-Mail aus den Props, getrimmten Code und neues Passwort; bei Erfolg schließt das Modal mit success', () => {
    fillValid();
    expect(submitButton().disabled).toBeFalse();

    component.submit();

    expect(userprofile.confirmPasswordReset).toHaveBeenCalledOnceWith(
      { email: 'anna@divvy.test', code: '042917', newPassword: 'neues-passwort' }, jasmine.any(Function), jasmine.any(Function));
    expect(component.saving()).toBeTrue();

    const [onSuccess, onDone] = callbacks(userprofile.confirmPasswordReset);
    onSuccess();
    onDone();

    expect(modalCtrl.dismiss).toHaveBeenCalledOnceWith({ success: true });
    expect(component.saving()).toBeFalse();
  });

  it('bei Fehler bleibt das Modal mit den Eingaben offen, saving wird zurückgesetzt', () => {
    fillValid('042917');
    component.submit();

    const [, onDone] = callbacks(userprofile.confirmPasswordReset);
    onDone();
    fixture.detectChanges();

    expect(modalCtrl.dismiss).not.toHaveBeenCalled();
    expect(component.saving()).toBeFalse();
    expect(component.form.value.code).toBe('042917');
    expect(submitButton().disabled).toBeFalse();
  });

  it('sendet während des Speicherns nicht doppelt', () => {
    fillValid();
    component.submit();
    component.submit();

    expect(userprofile.confirmPasswordReset).toHaveBeenCalledTimes(1);
  });

  it('„Code erneut senden“ fordert für dieselbe Adresse an, ist bis onDone gesperrt und zeigt bei Erfolg den Hinweis', () => {
    component.resend();
    fixture.detectChanges();

    expect(userprofile.requestPasswordReset).toHaveBeenCalledOnceWith('anna@divvy.test', jasmine.any(Function), jasmine.any(Function));
    expect(resendButton().disabled).toBeTrue();
    component.resend();
    expect(userprofile.requestPasswordReset).toHaveBeenCalledTimes(1);

    const [onSuccess, onDone] = callbacks(userprofile.requestPasswordReset);
    onSuccess();
    onDone();
    fixture.detectChanges();

    expect(alerts.showErrorAlert).toHaveBeenCalledOnceWith(
      'alerts.reset_password.code_sent.header', 'alerts.reset_password.code_sent.message');
    expect(resendButton().disabled).toBeFalse();
  });

  // Regression Codex-Review F-001: Bestätigung und neue Code-Anforderung dürfen sich nicht überschneiden
  it('sperrt Absenden, solange ein neuer Code angefordert wird, und gibt es nach onDone wieder frei', () => {
    fillValid();
    component.resend();
    fixture.detectChanges();

    expect(submitButton().disabled).toBeTrue();
    component.submit();
    expect(userprofile.confirmPasswordReset).not.toHaveBeenCalled();
    expect(component.saving()).toBeFalse();

    const [, onDone] = callbacks(userprofile.requestPasswordReset);
    onDone();
    fixture.detectChanges();

    expect(submitButton().disabled).toBeFalse();
    component.submit();
    expect(userprofile.confirmPasswordReset).toHaveBeenCalledTimes(1);
  });

  it('fordert während des Absendens keinen neuen Code an', () => {
    fillValid();
    component.submit();
    fixture.detectChanges();

    expect(resendButton().disabled).toBeTrue();
    component.resend();

    expect(userprofile.requestPasswordReset).not.toHaveBeenCalled();
    expect(component.resending()).toBeFalse();
  });

  it('Abbrechen schließt ohne Daten', () => {
    component.cancel();

    expect(modalCtrl.dismiss).toHaveBeenCalledOnceWith();
  });
});
