import { Component, computed, Inject, OnInit, signal } from '@angular/core';
import { AuthService } from '../auth/auth.service';
import { User } from '../auth/user';
import { AlertController, LoadingController, MenuController } from '@ionic/angular';
import { UserprofileService } from './service/userprofile.service';
import { AlertService } from '../service/alert.service';
import { UserDto } from '../model/user-dto';
import { EmailValidator } from '../Validator/email-validator';
import { INIT_NUMBERS, INIT_VALUES, ONBOARDING_START_URL } from '../constants/default-values';
import { Router } from '@angular/router';
import { GroupService } from '../service/group.service';
import { TranslateService } from '@ngx-translate/core';
import { LanguageService } from '../service/language.service';
import { ThemeService } from '../service/theme.service';
import { APP_INFO, InstalledAppInfo } from '../service/app-info';
import { AppUpdateService } from '../service/app-update.service';

/** Sprachen der App (DIV-112 Phase 5: Auswahl im Profil statt im Seitenmenü). */
export const APP_LANGUAGES = ['de', 'en', 'es'] as const;

/** Übersetzungsschlüssel und Parameter der Versionszeile (DIV-151); `null` vor dem Laden. */
export function appVersionLabel(info: InstalledAppInfo | null): { key: string; params?: Record<string, string> } | null {
  switch (info?.kind) {
    case 'native': return { key: 'user_profile.app_version', params: { version: info.version, build: info.build } };
    case 'web': return { key: 'user_profile.app_version_web' };
    case 'unavailable': return { key: 'user_profile.app_version_unavailable' };
    default: return null;
  }
}

@Component({
  selector: 'app-userprofile',
  templateUrl: './userprofile.page.html',
  styleUrls: ['./userprofile.page.scss'],
  standalone: false
})
export class UserprofilePage implements OnInit {

  public user!: User;
  public noGroups = this.groupService.hasNoGroups;
  /** Zurück ohne Navigationshistorie: ohne Gruppen zur Ersteinrichtung statt auf die leere Übersicht (DIV-112). */
  readonly ONBOARDING_START_URL = ONBOARDING_START_URL;
  readonly languages = APP_LANGUAGES;
  readonly darkMode = this.themeService.darkMode;
  readonly currentLang = this.langService.currentLang;
  /** Installierte App-Version (DIV-151); `null`, solange sie noch gelesen wird (die Zeile bleibt dann leer). */
  readonly appInfo = signal<InstalledAppInfo | null>(null);
  readonly appVersionLabel = computed(() => appVersionLabel(this.appInfo()));
  /** „Nach Updates suchen" (DIV-153) nur in der installierten App; im Browser gibt es nichts zu prüfen. */
  readonly canCheckForUpdates = computed(() => this.appInfo()?.kind === 'native');
  readonly checkingForUpdates = signal(false);

  constructor(
    private authService: AuthService,
    private alertCtrl: AlertController,
    private loadingCtrl: LoadingController,
    private userProfileService: UserprofileService,
    private alertService: AlertService,
    private menuCtrl: MenuController,
    private router: Router,
    private groupService: GroupService,
    private translate: TranslateService,
    private themeService: ThemeService,
    private langService: LanguageService,
    @Inject(APP_INFO) private installedAppInfo: Promise<InstalledAppInfo>,
    private appUpdate: AppUpdateService
  ) { }

  /**
   * Manuelle Update-Prüfung (DIV-153): Pflicht → der Pflichtscreen erscheint von selbst; optional → Dialog, auch wenn
   * die Version zurückgestellt war; sonst ein Toast „aktuell" bzw. „fehlgeschlagen".
   */
  async onCheckForUpdates() {
    if (this.checkingForUpdates()) return;
    this.checkingForUpdates.set(true);
    const result = await this.appUpdate.check();
    this.checkingForUpdates.set(false);
    switch (result) {
      case 'optional': this.appUpdate.promptManually(); break;
      case 'none': this.alertService.showToast(this.translate.instant('app_update.up_to_date')); break;
      case 'error': this.alertService.showToast(this.translate.instant('app_update.recheck_failed')); break;
    }
  }

  onDarkModeChange(event: CustomEvent<{ checked: boolean }>) {
    this.themeService.setDarkMode(event.detail.checked);
  }

  onLanguageChange(event: CustomEvent<{ value?: string | number }>) {
    const lang = event.detail.value;
    if (typeof lang === 'string' && lang !== this.currentLang()) this.langService.setLanguage(lang);
  }

  ngOnInit() {
    this.authService.user.pipe().subscribe(user => {
      if (user) this.user = user;
    })
    this.installedAppInfo.then(info => this.appInfo.set(info));
  }

  ionViewDidEnter() {
    this.menuCtrl.enable(false);
  }

  ionViewWillLeave() {
    if (!this.router.url.includes(INIT_VALUES.ONBOARDING)) {
      this.menuCtrl.enable(true);
    }
  }

  changeUserName() {
    this.alertCtrl.create({
      header: this.translate.instant("alerts.user_profile.change_username.header"),
      buttons: [{
        text: this.translate.instant("alerts.user_profile.change_username.cancel"),
        role: "cancel"
      }, {
        text: this.translate.instant("alerts.user_profile.change_username.ok"),
        handler: (data) => {
          if (data.userName === undefined || data.userName === null || data.userName.trim() === "") {
            let header = this.translate.instant("alerts.user_profile.change_username.error_message_page.header");
            let message = this.translate.instant("alerts.user_profile.change_username.error_message_page.message");
            this.alertService.showErrorAlert(header, message);
            return
          }
          this.loadingCtrl.create({
            message: this.translate.instant("alerts.user_profile.change_username.loading")
          }).then(loadingEl => {
            loadingEl.present();
            const user: UserDto = {
              id: this.user.id,
              userName: data.userName,
              userEmail: this.user.email
            }
            this.userProfileService.changeUserName(user);
            loadingEl.dismiss();
          })
        }
      }],
      inputs: [
        {
          name: "userName",
          placeholder: this.translate.instant("alerts.user_profile.change_username.placeholder"),
          attributes: {
            maxlength: INIT_NUMBERS.MAX_LENGTH_50
          }
        }
      ]
    }).then(alertEl => alertEl.present().then(() => {
      const inputField = document.querySelector('ion-alert input') as HTMLElement;
      if (inputField) {
        inputField.focus();
      }
    }));
  }

  changeUserEmail() {
    this.alertCtrl.create({
      header: this.translate.instant("alerts.user_profile.change_email.header"),
      buttons: [{
        text: this.translate.instant("alerts.user_profile.change_email.cancel"),
        role: "cancel"
      }, {
        text: this.translate.instant("alerts.user_profile.change_email.ok"),
        handler: (data) => {
          const email = data.email.trim();
          if (EmailValidator.isNotValid(email)) {
            let header = this.translate.instant("alerts.user_profile.change_email.error_message_page.header");
            let message = this.translate.instant("alerts.user_profile.change_email.error_message_page.message");
            this.alertService.showErrorAlert(header, message);
            return
          }
          this.loadingCtrl.create({
            message: this.translate.instant("alerts.user_profile.change_email.loading")
          }).then(loadingEl => {
            loadingEl.present();
            const user: UserDto = {
              id: this.user.id,
              userName: this.user.name,
              userEmail: data.email
            }
            this.userProfileService.changeUserEmail(user);
            loadingEl.dismiss();
          })
        }
      }],
      inputs: [
        {
          name: "email",
          placeholder: this.translate.instant("alerts.user_profile.change_email.placeholder"),
          type: "email",
          attributes: {
            maxlength: INIT_NUMBERS.MAX_LENGTH_50
          }
        }
      ]
    }).then(alertEl => alertEl.present().then(() => {
      const inputField = document.querySelector('ion-alert input') as HTMLElement;
      if (inputField) {
        inputField.focus();
      }
    }));
  }

  deleteUserProfile() {
    this.alertCtrl.create({
      header: this.translate.instant("alerts.user_profile.delete_profile.header"),
      message: this.translate.instant("alerts.user_profile.delete_profile.message"),
      buttons: [{
        text: this.translate.instant("alerts.user_profile.delete_profile.cancel"),
        role: "cancel"
      }, {
        text: this.translate.instant("alerts.user_profile.delete_profile.ok"),
        handler: () => {
          this.loadingCtrl.create({
            message: this.translate.instant("alerts.user_profile.delete_profile.loading")
          }).then(loadingEl => {
            loadingEl.present();
            this.userProfileService.deleteUserProfile(this.user.id);
            loadingEl.dismiss();
          })
        }
      }]
    }).then(alertEl => alertEl.present());
  }

  onLogout() {
    this.authService.logout();
    this.router.navigateByUrl("/auth", { replaceUrl: true });
  }
}
