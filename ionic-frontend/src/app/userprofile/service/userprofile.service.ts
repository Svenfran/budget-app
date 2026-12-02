import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { Router } from '@angular/router';
import { AuthService } from 'src/app/auth/auth.service';
import { User } from 'src/app/auth/user';
import { UserDto } from 'src/app/model/user-dto';
import { AlertService } from 'src/app/service/alert.service';
import { API_ERROR_CODES, apiErrorCode } from 'src/app/service/api-error';
import { GroupService } from 'src/app/service/group.service';
import { INIT_VALUES } from 'src/app/constants/default-values';
import { environment } from 'src/environments/environment';
import { PasswordChangeDto } from '../model/password-change-dto';
import { ResetPasswordDto } from '../model/reset-password-dto';
import { ConfirmPasswordResetDto } from '../model/confirm-password-reset-dto';
import { errorStatus, retryAfterMinutes } from 'src/app/auth/auth-error-message';
import { finalize } from 'rxjs';
import { TranslateService } from '@ngx-translate/core';

@Injectable({
  providedIn: 'root'
})
export class UserprofileService {

  private user!: User;

  private apiBaseUrl = environment.apiBaseUrl;
  private deleteUserUrl = `${this.apiBaseUrl}/api/userprofile/delete`;
  private changeUserNameUrl = `${this.apiBaseUrl}/api/userprofile/update-username`;
  private changeUserEmailUrl = `${this.apiBaseUrl}/api/userprofile/update-usermail`;
  private changePasswordUrl = `${this.apiBaseUrl}/api/userprofile/update-password`;
  private requestPasswordResetUrl = `${this.apiBaseUrl}/api/auth/password-reset/request`;
  private confirmPasswordResetUrl = `${this.apiBaseUrl}/api/auth/password-reset/confirm`;

  constructor(
    private http: HttpClient,
    private alertService: AlertService,
    private authService: AuthService,
    private router: Router,
    private translate: TranslateService,
    private groupService: GroupService
  ) { 
    this.authService.user.pipe().subscribe(user => {
      if (user) this.user = user;
    })
  }

  deleteUserProfile(userId: number): void {
    this.http
      .delete<void>(`${this.deleteUserUrl}/${userId}`)
      .subscribe({
        next: () => {
          console.log("user porfile successfully deleted");
          this.authService.logout();
          this.router.navigateByUrl("/auth", { replaceUrl: true });
        },
        error: (err) => {
          console.error("Error deleting user profile:", err);
        }
      })
  }

  changeUserName(userDto: UserDto): void {
    this.http
      .put<UserDto>(this.changeUserNameUrl, userDto)
      .subscribe({
        next: (result) => {
          // nur das Profil der Session; Tokens bleiben unverändert (DIV-65)
          this.authService.updateUserName(result.userName);
          // Übersicht und Ausgaben zeigen Namen aus Server-Daten: neu laden, damit der neue Name ohne
          // manuelles Aktualisieren erscheint
          this.groupService.triggerUpdate();
          // Mitgliederliste der aktiven Gruppe still nachladen (DIV-124): Labels gleichnamiger Personen nutzen sie;
          // Fehler lassen den alten Stand, eine inzwischen geöffnete andere Liste bleibt (LoadOptions.silent)
          const activeGroup = this.groupService.activeGroup();
          if (!activeGroup.flag?.includes(INIT_VALUES.DEFAULT)) {
            this.groupService.getGroupMembers(activeGroup.id, { silent: true });
          }
        },
        error: (err) => {
          console.error("Error changing user name:", err);
          const code = apiErrorCode(err);
          // Namen sind nicht eindeutig (DIV-124): nur reservierte und leere Namen werden abgelehnt (M8)
          if (code === API_ERROR_CODES.USER_NAME_NOT_ALLOWED) {
            let header = this.translate.instant("alerts.user_profile.change_username.error_message_service.not_allowed.header");
            let message = this.translate.instant("alerts.user_profile.change_username.error_message_service.not_allowed.message", {userName: userDto.userName.trim()});
            this.alertService.showErrorAlert(header, message);
          }
        }
      })
  }

  changeUserEmail(userDto: UserDto): void {
    this.http
      .put<UserDto>(this.changeUserEmailUrl, userDto)
      .subscribe({
        next: (result) => {
          console.log("User email changed successfully");
          this.authService.logout();
          this.router.navigateByUrl("/auth", { replaceUrl: true });
        },
        error: (err) => {
          console.error("Error changing user email:", err);
          const code = apiErrorCode(err);
          if (code === API_ERROR_CODES.EMAIL_ALREADY_EXISTS) {
            let header = this.translate.instant("alerts.user_profile.change_email.error_message_service.header");
            let message = this.translate.instant("alerts.user_profile.change_email.error_message_service.message");
            this.alertService.showErrorAlert(header, message);
          }
          if (code === API_ERROR_CODES.INVALID_EMAIL) {
            let header = this.translate.instant("alerts.user_profile.change_email.error_message_service.invalid_email.header");
            let message = this.translate.instant("alerts.user_profile.change_email.error_message_service.invalid_email.message");
            this.alertService.showErrorAlert(header, message);
          }
        }
      })
  }

  changePassword(passwordChangeData: PasswordChangeDto): void {
    this.http
      .put<any>(this.changePasswordUrl, passwordChangeData)
      .subscribe({
        next: (result) => {
          console.log("Password changed successfully");
          this.authService.logout();
          this.router.navigateByUrl("/auth", { replaceUrl: true });
        },
        error: (err) => {
          console.log("Error changing password:", err);
          if (apiErrorCode(err) === API_ERROR_CODES.INCORRECT_PASSWORD) {
            let header = this.translate.instant("alerts.user_profile.change_password.error_message_service.header");
            let message = this.translate.instant("alerts.user_profile.change_password.error_message_service.message");
            this.alertService.showErrorAlert(header, message);
          }
        }
      })
  }

  /**
   * Passwort-Reset Schritt 1 (DIV-121): fordert einen Code per Mail an. Das Backend antwortet für jede gültige Adresse
   * gleich (202), ob ein Konto existiert oder nicht. `onSuccess` nach 202; Fehler zeigt der Service als Hinweis an.
   * `onDone` läuft bei jedem Ausgang genau einmal (Erfolg, Fehler, Netzwerkfehler), z. B. für die Ladeanzeige.
   */
  requestPasswordReset(email: string, onSuccess: () => void, onDone?: () => void): void {
    const dto: ResetPasswordDto = { email };
    this.http
      .post<void>(this.requestPasswordResetUrl, dto)
      .pipe(finalize(() => onDone?.()))
      .subscribe({
        next: () => onSuccess(),
        error: (err) => {
          console.error("Error requesting password reset:", err);
          this.showPasswordResetError(err, 'request');
        }
      });
  }

  /**
   * Passwort-Reset Schritt 2 (DIV-121): setzt mit dem Code das neue Passwort; danach sind alle Geräte abgemeldet.
   * `onSuccess` nach 204; Fehler zeigt der Service als Hinweis an. `onDone` läuft bei jedem Ausgang genau einmal.
   */
  confirmPasswordReset(dto: ConfirmPasswordResetDto, onSuccess: () => void, onDone?: () => void): void {
    this.http
      .post<void>(this.confirmPasswordResetUrl, dto)
      .pipe(finalize(() => onDone?.()))
      .subscribe({
        next: () => onSuccess(),
        error: (err) => {
          console.error("Error confirming password reset:", err);
          this.showPasswordResetError(err, 'confirm');
        }
      });
  }

  /**
   * Hinweis zu einem fehlgeschlagenen Reset-Schritt, nur nach Code bzw. Status (DIV-108): 429 am Status (Stundenlimit
   * bzw. gesperrter Code, Restzeit aus Retry-After), sonst Code; alles Übrige (auch Netzwerkfehler) allgemein.
   */
  private showPasswordResetError(err: unknown, step: 'request' | 'confirm'): void {
    const prefix = 'alerts.reset_password';
    const code = apiErrorCode(err);
    let key = `${prefix}.error_generic`;
    let params: { minutes: number } | undefined;
    if (errorStatus(err) === 429) {
      const minutes = retryAfterMinutes(retryAfterHeader(err));
      key = `${prefix}.${step === 'request' ? 'error_too_many_requests' : 'error_too_many_attempts'}${minutes !== null ? '_wait' : ''}`;
      params = minutes !== null ? { minutes } : undefined;
    } else if (code === API_ERROR_CODES.INVALID_EMAIL) {
      key = `${prefix}.error_invalid_email`;
    } else if (step === 'confirm' && code === API_ERROR_CODES.PASSWORD_RESET_CODE_INVALID) {
      key = `${prefix}.error_code_invalid`;
    }
    this.alertService.showErrorAlert(this.translate.instant(`${key}.header`), this.translate.instant(`${key}.message`, params));
  }
}

/** Header `Retry-After` einer `HttpErrorResponse` (vom Backend per CORS freigegeben), sonst `null`. */
function retryAfterHeader(err: unknown): string | null {
  return err instanceof HttpErrorResponse ? err.headers?.get('Retry-After') ?? null : null;
}
