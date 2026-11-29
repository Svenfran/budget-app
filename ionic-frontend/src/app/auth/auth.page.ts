import { Component, OnInit, ViewChild } from '@angular/core';
import { Observable, TimeoutError } from 'rxjs';
import { AuthResponseData, AuthService, SessionEndedError } from './auth.service';
import { FormBuilder, FormGroup, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { AlertController, IonPopover, LoadingController, MenuController, ModalController, ToastController } from '@ionic/angular';
import { AlertService } from '../service/alert.service';
import { EmailValidator } from '../Validator/email-validator';
import { UserprofileService } from '../userprofile/service/userprofile.service';
import { INIT_NUMBERS, ONBOARDING_WELCOME_URL } from '../constants/default-values';
import { GroupService } from '../service/group.service';
import { OnboardingService } from '../onboarding/service/onboarding.service';
import { TranslateService } from '@ngx-translate/core';
import { LanguageService } from '../service/language.service';
import { StorageService } from '../service/storage.service';
import { authErrorMessage } from './auth-error-message';
import { PasswordResetModalComponent, PasswordResetModalResult } from './password-reset-modal/password-reset-modal.component';

@Component({
  selector: 'app-auth',
  templateUrl: './auth.page.html',
  styleUrls: ['./auth.page.scss'],
  standalone: false
})
export class AuthPage implements OnInit {
  @ViewChild('languagePopover') languagePopover!: IonPopover;

  public darkMode: boolean = true;
  public isLogin = true;
  public form!: FormGroup;
  public isLoading = false;
  public showPassword: boolean = false;
  public selectedLanguage = this.langService.currentLang;
  public availableLanguages = [
    { code: 'de', label: 'Deutsch', flag: '🇩🇪' },
    { code: 'en', label: 'English', flag: '🇬🇧' },
    { code: 'es', label: 'Español', flag: '🇪🇸' },
  ];

  constructor(
    private authService: AuthService,
    private loadingCtrl: LoadingController,
    private router: Router,
    private fb: FormBuilder,
    private menuCtrl: MenuController,
    private toastCtrl: ToastController,
    private alertService: AlertService,
    private alertCtrl: AlertController,
    private userProfileService: UserprofileService,
    private translate: TranslateService,
    private langService: LanguageService,
    private storageService: StorageService,
    private modalCtrl: ModalController,
    private groupService: GroupService,
    private onboardingService: OnboardingService
  ) { }

  ngOnInit() {
    this.form = this.fb.group({
      userName: [''],
      userEmail: ['',[ Validators.required, Validators.pattern(/^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i) ]],
      password: ['',[ Validators.required, Validators.minLength(6), Validators.pattern(/^\S*$/) ]],
    });
    
    this.menuCtrl.enable(false, 'm1');
    
    this.storageService.getItem<boolean>('darkMode').then(res => {
      this.darkMode = res || false
    })
  }

  ionViewDidLeave() {
    this.menuCtrl.enable(true, 'm1');
  }

  toggleShow() {
    this.showPassword = !this.showPassword;
  }

  selectLanguage(code: string) {
    this.langService.setLanguage(code);
    this.languagePopover.dismiss();
  }

  getLanguageLabel(code: string): string {
    const lang = this.availableLanguages.find(l => l.code === code);
    return lang ? `${lang.flag} ${lang.label} (${lang.code.toUpperCase()})` : code;
  }

  resetPassword() {
    this.alertCtrl.create({
      header: this.translate.instant('alerts.forgot_password.header'),
      message: this.translate.instant('alerts.forgot_password.message'),
      buttons: [{
        text: this.translate.instant('alerts.forgot_password.cancel'),
        role: "cancel"
      }, {
        text: this.translate.instant('alerts.forgot_password.ok'),
        handler: (data) => {
          let email = data.email.trim();
          if (EmailValidator.isNotValid(email)) {
            let header = this.translate.instant('alerts.forgot_password.error_message.header');
            let message = this.translate.instant('alerts.forgot_password.error_message.message');
            this.alertService.showErrorAlert(header, message);
            return
          }
          this.requestPasswordReset(email);
        }
      }],
      inputs: [
        {
          name: "email",
          placeholder: this.translate.instant('alerts.forgot_password.placeholder'),
          type: "email",
          attributes: {
            maxlength: INIT_NUMBERS.MAX_LENGTH_50
          }
        }
      ]
    }).then(alertEl => alertEl.present().then(() => {
      const inputField = document.querySelector("ion-alert input") as HTMLElement;
      if (inputField) inputField.focus();
    }));
  }

  /**
   * Passwort-Reset Schritt 1 (DIV-121): Code anfordern; die Ladeanzeige bleibt bis zur Antwort (auch bei Fehlern, die
   * der Service als Hinweis zeigt), danach öffnet sich das Modal für Schritt 2.
   */
  async requestPasswordReset(email: string) {
    const loadingEl = await this.loadingCtrl.create({
      message: this.translate.instant('alerts.forgot_password.loading'),
    });
    await loadingEl.present();
    this.userProfileService.requestPasswordReset(email,
      () => this.openPasswordResetModal(email),
      () => loadingEl.dismiss());
  }

  /**
   * Passwort-Reset Schritt 2 (DIV-121): Modal für Code und neues Passwort. Nach Erfolg steht die E-Mail im
   * Login-Formular (Passwortfeld leer) und ein Hinweis fordert zur Anmeldung auf; ein Abbruch ändert nichts.
   */
  async openPasswordResetModal(email: string) {
    const modal = await this.modalCtrl.create({
      component: PasswordResetModalComponent,
      componentProps: { email },
      cssClass: 'password-reset-modal',
      backdropDismiss: false,
    });
    await modal.present();
    const { data } = await modal.onWillDismiss<PasswordResetModalResult>();
    if (!data?.success) {
      return;
    }
    if (!this.isLogin) {
      this.onSwitchAuthMode();
    }
    this.form.patchValue({ userEmail: email, password: '' });
    let header = this.translate.instant('alerts.reset_password.success.header');
    let message = this.translate.instant('alerts.reset_password.success.message');
    this.alertService.showErrorAlert(header, message);
  }

  onSwitchAuthMode() {
    this.isLogin = !this.isLogin; 
    if (this.isLogin) {
      this.form.controls['userName'].clearValidators();
    } else {
      this.form.controls['userName'].setValidators([Validators.required, Validators.minLength(3)]);
    }
    this.form.controls['userName'].updateValueAndValidity();
  }

  /**
   * Nach der Registrierung direkt ins Onboarding (DIV-113), ohne Erfolgsseite: Willkommensstatus speichern (weist nie
   * zurück; scheitert es, sieht der Nutzer das Willkommen trotzdem, nur ohne Wiederaufnahme nach einem Neustart), dann je
   * nach `registrationGuard` zum Willkommen, in die App (erster Gruppenabruf lieferte schon eine Mitgliedschaft) oder gar
   * nicht (Sitzung gewechselt bzw. ein Austritt aus dem 0-Gruppen-Zustand hat schon navigiert).
   */
  private async startOnboarding(userId: number) {
    const target = this.groupService.registrationGuard();
    await this.onboardingService.markWelcomePending(userId);
    switch (target()) {
      case 'welcome':
        this.groupService.navigateInOnboarding(ONBOARDING_WELCOME_URL);
        break;
      case 'app':
        this.router.navigateByUrl('/domains/tabs/overview', { replaceUrl: true });
        break;
    }
  }

  authenticate(userName: string, userEmail: string, password: string) {
    const USER_EMAIL = userEmail.trim();
    const USER_NAME = userName ? userName.trim() : "";
    
    this.isLoading = true;
    this.loadingCtrl
    .create({ keyboardClose: true, message: this.translate.instant('alerts.authenticate.loading') })
    .then(loadingEl => {
      loadingEl.present();
      let authObs: Observable<AuthResponseData>;
      if (this.isLogin) {
        authObs = this.authService.login(USER_EMAIL, password);
      } else {
        authObs = this.authService.register(USER_NAME, USER_EMAIL, password);
      }
      const isRegistration = !this.isLogin;
      authObs.subscribe(resData => {
        // console.log(resData);
        this.isLoading = false;
        loadingEl.dismiss();
        if (isRegistration) {
          this.startOnboarding(resData.id);
        } else {
          this.router.navigateByUrl('/domains/tabs/overview', { replaceUrl: true });
        }
        let message = this.translate.instant('alerts.authenticate.message');
        this.showToast(message);
      }, errRes => {
        if (errRes instanceof SessionEndedError) {
          // verworfene Anmeldung (inzwischen Logout bzw. anderer Login, DIV-65): weder navigieren noch Fehler melden
          loadingEl.dismiss();
          return;
        }
        // console.log(errRes.error);
        let header = !this.isLogin 
          ? this.translate.instant('alerts.authenticate.error_messages.header_register') 
          : this.translate.instant('alerts.authenticate.error_messages.header_login');
        let message = this.translate.instant('alerts.authenticate.error_messages.message');
        // Status 0 bzw. keine Antwort innerhalb des Zeitbudgets: Server nicht erreichbar
        if (errRes.status === 0 || errRes instanceof TimeoutError) {
          loadingEl.dismiss();
          this.alertService.showAlertSeverUnavailable();
          // kein zweiter Alert: Passwort/E-Mail waren nicht das Problem
          return;
        } else {
          const error = authErrorMessage(errRes, errRes.headers?.get('Retry-After'), !this.isLogin);
          message = this.translate.instant(error.key, error.params);
        }
        loadingEl.dismiss();
        this.alertService.showErrorAlert(header, message);
      });
    });
  }

  onSubmit() {
    if (!this.form.valid) {
      return;
    }
    const userName = this.form.value.userName;
    const userEmail = this.form.value.userEmail;
    const password = this.form.value.password;
  
    this.authenticate(userName, userEmail, password)
    this.form.reset();
  }

  private showToast(message: string) {
    this.toastCtrl
      .create({
        message: message,
        duration: 1500,
        position: 'bottom'
      })
      .then(toastEl => toastEl.present());

  }

  get userName() {return this.form.get('userName');}
  get userEmail() {return this.form.get('userEmail');}
  get password() {return this.form.get('password');}

}
