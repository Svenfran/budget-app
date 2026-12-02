import { HttpTestingController, TestRequest } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { TranslateService } from '@ngx-translate/core';
import { AuthService } from 'src/app/auth/auth.service';
import { User } from 'src/app/auth/user';
import { AlertService } from 'src/app/service/alert.service';
import { GroupService } from 'src/app/service/group.service';
import { environment } from 'src/environments/environment';
import { aGroup, aLoggedInUser, REFERENCE_DATE } from 'src/testing/test-data';
import { Init } from 'src/app/constants/default-values';
import { alertServiceSpy, authServiceStub, provideServiceTesting } from 'src/testing/test-providers';
import { UserprofileService } from './userprofile.service';

describe('UserprofileService', () => {
  let service: UserprofileService;
  let http: HttpTestingController;
  let alerts: jasmine.SpyObj<AlertService>;
  let auth: jasmine.SpyObj<AuthService>;
  let navigate: jasmine.Spy;
  let instant: jasmine.Spy;
  let groups: GroupService;
  let user: User;
  const api = `${environment.apiBaseUrl}/api/userprofile`;
  const badRequest = { status: 400, statusText: 'Bad Request' };
  const serverError = { status: 500, statusText: 'Server Error' };
  /** Fehlerbody im JSON-Format mit Code (DIV-108, Vertrag in CartControllerApiSpec). */
  const coded = (code: string, message: string) => ({ code, message });
  /** Antworten ohne Code: alter Text, Netzwerkfehler, leerer Body – nie ein Hinweis, nie ein TypeError (DIV-47). */
  const withoutCode = [
    { name: 'alter Text ohne Code', fail: (req: TestRequest, text: string) => req.flush(text, badRequest) },
    { name: 'Netzwerkfehler', fail: (req: TestRequest) => req.error(new ProgressEvent('error')) },
    { name: 'leerer Body', fail: (req: TestRequest) => req.flush(null, serverError) },
  ];

  beforeEach(() => {
    jasmine.clock().install();
    jasmine.clock().mockDate(REFERENCE_DATE);

    user = aLoggedInUser({ id: 5, name: 'Anna', email: 'anna@example.com' });
    alerts = alertServiceSpy();
    auth = authServiceStub(user);
    TestBed.configureTestingModule({
      providers: [
        ...provideServiceTesting(),
        { provide: AlertService, useValue: alerts },
        { provide: AuthService, useValue: auth },
      ],
    });
    service = TestBed.inject(UserprofileService);
    http = TestBed.inject(HttpTestingController);
    groups = TestBed.inject(GroupService);
    navigate = spyOn(TestBed.inject(Router), 'navigateByUrl').and.resolveTo(true);
    // TranslateService ohne Loader setzt keine Parameter ein – Platzhalter werden am Aufruf von instant() geprüft.
    instant = spyOn(TestBed.inject(TranslateService), 'instant').and.callThrough();
  });

  afterEach(() => {
    http.verify();
    jasmine.clock().uninstall();
  });

  function expectLoggedOut() {
    expect(auth.logout).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith('/auth', { replaceUrl: true });
  }

  function expectStillLoggedIn() {
    expect(auth.logout).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  }

  describe('deleteUserProfile', () => {
    it('meldet den Nutzer nach dem Löschen ab und leitet zur Anmeldung', () => {
      service.deleteUserProfile(5);
      const req = http.expectOne(`${api}/delete/5`);
      expect(req.request.method).toBe('DELETE');
      req.flush(null);

      expectLoggedOut();
    });

    it('lässt den Nutzer bei einem Fehler angemeldet', () => {
      service.deleteUserProfile(5);
      http.expectOne(`${api}/delete/5`).flush('Server error', serverError);

      expectStillLoggedIn();
    });
  });

  describe('changeUserName', () => {
    it('übernimmt den neuen Namen in die Session, ohne Tokens anzufassen (DIV-65)', () => {
      const dto = { id: 5, userName: 'Annika' };

      service.changeUserName(dto);
      const req = http.expectOne(`${api}/update-username`);
      expect(req.request.method).toBe('PUT');
      expect(req.request.body).toEqual(dto);
      req.flush({ id: 5, userName: 'Annika', userEmail: 'anna@example.com' });

      expect(auth.updateUserName).toHaveBeenCalledOnceWith('Annika');
    });

    describe('Mitglieder der aktiven Gruppe still nachladen (DIV-124, Labels gleichnamiger Personen)', () => {
      const membersUrl = `${environment.apiBaseUrl}/api/groups/members/3`;
      const alt = { id: 3, name: 'WG', ownerId: 5, ownerName: 'Anna', members: [{ id: 6, userName: 'Ben' }] };
      const neu = { ...alt, ownerName: 'Annika' };

      beforeEach(() => {
        groups.activeGroup.set(aGroup({ id: 3, name: 'WG' }));
        groups.groupMembers.set(alt);
      });

      it('lädt nach Erfolg die Mitgliederliste der aktiven Gruppe und übernimmt sie', () => {
        service.changeUserName({ id: 5, userName: 'Annika' });
        http.expectOne(`${api}/update-username`).flush({ id: 5, userName: 'Annika', userEmail: 'anna@example.com' });
        http.expectOne(membersUrl).flush(neu);

        expect(groups.groupMembers()).toEqual(neu);
      });

      it('ein Fehler beim Nachladen lässt die bisherige Mitgliederliste und zeigt keinen Hinweis', () => {
        spyOn(console, 'warn');
        service.changeUserName({ id: 5, userName: 'Annika' });
        http.expectOne(`${api}/update-username`).flush({ id: 5, userName: 'Annika', userEmail: 'anna@example.com' });
        http.expectOne(membersUrl).flush('Server error', serverError);

        expect(groups.groupMembers()).toEqual(alt);
        expect(alerts.showErrorAlert).not.toHaveBeenCalled();
      });

      it('ohne aktive Gruppe (Platzhalter) kein Nachladen', () => {
        groups.activeGroup.set(Init.DEFAULT_GROUP);
        service.changeUserName({ id: 5, userName: 'Annika' });
        http.expectOne(`${api}/update-username`).flush({ id: 5, userName: 'Annika', userEmail: 'anna@example.com' });

        http.expectNone(req => req.url.includes('/api/groups/members/'));
      });

      it('bei einem Fehler der Namensänderung kein Nachladen', () => {
        service.changeUserName({ id: 5, userName: 'Annika' });
        http.expectOne(`${api}/update-username`).flush('Server error', serverError);

        http.expectNone(membersUrl);
      });
    });

    it('stößt nach dem Ändern das Neuladen von Übersicht und Ausgaben an', () => {
      const before = groups.memberUpdated();

      service.changeUserName({ id: 5, userName: 'Annika' });
      http.expectOne(`${api}/update-username`).flush({ id: 5, userName: 'Annika', userEmail: 'anna@example.com' });

      expect(groups.memberUpdated()).toBe(before + 1);
    });

    [
      { name: 'Name nicht erlaubt', userName: 'DELETED', body: coded('USER_NAME_NOT_ALLOWED', 'User name is not allowed'), key: 'not_allowed' },
    ].forEach(c => {
      it(`zeigt bei einem Fehler (${c.name}) den passenden Hinweis und ändert die Anmeldedaten nicht`, () => {
        service.changeUserName({ id: 5, userName: c.userName });
        http.expectOne(`${api}/update-username`).flush(c.body, badRequest);

        const prefix = `alerts.user_profile.change_username.error_message_service.${c.key}`;
        expect(alerts.showErrorAlert).toHaveBeenCalledOnceWith(`${prefix}.header`, `${prefix}.message`);
        expect(instant).toHaveBeenCalledWith(`${prefix}.message`, { userName: c.userName });
        expect(auth.updateUserName).not.toHaveBeenCalled();
      });
    });

    it('zeigt beim entfallenen Code USER_NAME_ALREADY_EXISTS (älteres Backend) keinen eigenen Hinweis (DIV-124)', () => {
      service.changeUserName({ id: 5, userName: 'Annika' });
      http.expectOne(`${api}/update-username`)
        .flush(coded('USER_NAME_ALREADY_EXISTS', 'User with name Annika already exists'), badRequest);

      expect(alerts.showErrorAlert).not.toHaveBeenCalled();
      expect(auth.updateUserName).not.toHaveBeenCalled();
    });

    it('zeigt bei einem anderen Fehler keinen Hinweis', () => {
      service.changeUserName({ id: 5, userName: 'Annika' });
      http.expectOne(`${api}/update-username`).flush('Server error', serverError);

      expect(alerts.showErrorAlert).not.toHaveBeenCalled();
      expect(auth.updateUserName).not.toHaveBeenCalled();
    });

    withoutCode.forEach(c => {
      it(`zeigt bei ${c.name} keinen Hinweis und ändert die Anmeldedaten nicht`, () => {
        service.changeUserName({ id: 5, userName: 'Annika' });
        c.fail(http.expectOne(`${api}/update-username`), 'User with name Annika already exists');

        expect(alerts.showErrorAlert).not.toHaveBeenCalled();
        expect(auth.updateUserName).not.toHaveBeenCalled();
      });
    });

    it('lädt bei einem Fehler nichts neu', () => {
      const before = groups.memberUpdated();

      service.changeUserName({ id: 5, userName: 'Annika' });
      http.expectOne(`${api}/update-username`).flush('Server error', serverError);

      expect(groups.memberUpdated()).toBe(before);
    });
  });

  describe('changeUserEmail', () => {
    const dto = { id: 5, userName: 'Anna', userEmail: 'neu@example.com' };

    it('meldet den Nutzer nach dem Ändern der E-Mail ab und leitet zur Anmeldung', () => {
      service.changeUserEmail(dto);
      const req = http.expectOne(`${api}/update-usermail`);
      expect(req.request.method).toBe('PUT');
      expect(req.request.body).toEqual(dto);
      req.flush(dto);

      expectLoggedOut();
    });

    [
      {
        name: 'E-Mail vergeben', body: coded('EMAIL_ALREADY_EXISTS', 'User with email neu@example.com already exists'),
        prefix: 'alerts.user_profile.change_email.error_message_service',
      },
      {
        name: 'ungültige E-Mail', body: coded('INVALID_EMAIL', 'Invalid Email'),
        prefix: 'alerts.user_profile.change_email.error_message_service.invalid_email',
      },
    ].forEach(c => {
      it(`zeigt bei einem Fehler (${c.name}) den passenden Hinweis und lässt den Nutzer angemeldet`, () => {
        service.changeUserEmail(dto);
        http.expectOne(`${api}/update-usermail`).flush(c.body, badRequest);

        expect(alerts.showErrorAlert).toHaveBeenCalledOnceWith(`${c.prefix}.header`, `${c.prefix}.message`);
        expectStillLoggedIn();
      });
    });

    withoutCode.forEach(c => {
      it(`zeigt bei ${c.name} keinen Hinweis und lässt den Nutzer angemeldet`, () => {
        service.changeUserEmail(dto);
        c.fail(http.expectOne(`${api}/update-usermail`), 'Invalid Email');

        expect(alerts.showErrorAlert).not.toHaveBeenCalled();
        expectStillLoggedIn();
      });
    });

    it('zeigt bei einem anderen Fehler keinen Hinweis und lässt den Nutzer angemeldet', () => {
      service.changeUserEmail(dto);
      http.expectOne(`${api}/update-usermail`).flush('Server error', serverError);

      expect(alerts.showErrorAlert).not.toHaveBeenCalled();
      expectStillLoggedIn();
    });
  });

  describe('changePassword', () => {
    const dto = { userId: 5, oldPassword: 'alt', newPassword: 'neu' };

    it('meldet den Nutzer nach dem Ändern des Passworts ab und leitet zur Anmeldung', () => {
      service.changePassword(dto);
      const req = http.expectOne(`${api}/update-password`);
      expect(req.request.method).toBe('PUT');
      expect(req.request.body).toEqual(dto);
      req.flush(null);

      expectLoggedOut();
    });

    it('zeigt bei falschem altem Passwort einen Hinweis und lässt den Nutzer angemeldet', () => {
      service.changePassword(dto);
      http.expectOne(`${api}/update-password`).flush(coded('INCORRECT_PASSWORD', 'Incorrect password'), badRequest);

      expect(alerts.showErrorAlert).toHaveBeenCalledOnceWith(
        'alerts.user_profile.change_password.error_message_service.header',
        'alerts.user_profile.change_password.error_message_service.message');
      expectStillLoggedIn();
    });

    it('wertet nur den Code aus: INCORRECT_PASSWORD mit geändertem Text zeigt den Hinweis', () => {
      service.changePassword(dto);
      http.expectOne(`${api}/update-password`).flush(coded('INCORRECT_PASSWORD', 'anderer Text'), badRequest);

      expect(alerts.showErrorAlert).toHaveBeenCalledOnceWith(
        'alerts.user_profile.change_password.error_message_service.header',
        'alerts.user_profile.change_password.error_message_service.message');
    });

    withoutCode.forEach(c => {
      it(`zeigt bei ${c.name} keinen Hinweis und lässt den Nutzer angemeldet`, () => {
        service.changePassword(dto);
        c.fail(http.expectOne(`${api}/update-password`), 'Incorrect password');

        expect(alerts.showErrorAlert).not.toHaveBeenCalled();
        expectStillLoggedIn();
      });
    });

    it('zeigt bei einem anderen Fehler keinen Hinweis und lässt den Nutzer angemeldet', () => {
      service.changePassword(dto);
      http.expectOne(`${api}/update-password`).flush('Server error', serverError);

      expect(alerts.showErrorAlert).not.toHaveBeenCalled();
      expectStillLoggedIn();
    });
  });

  // Passwort-Reset in zwei Schritten (DIV-121): Hinweise nur nach Code bzw. Status, onDone auf jedem Ausgang genau einmal
  const resetApi = `${environment.apiBaseUrl}/api/auth/password-reset`;
  const tooManyRequests = (retryAfter?: string) => ({
    status: 429, statusText: 'Too Many Requests', headers: (retryAfter ? { 'Retry-After': retryAfter } : {}) as Record<string, string>,
  });

  describe('requestPasswordReset', () => {
    let onSuccess: jasmine.Spy;
    let onDone: jasmine.Spy;

    beforeEach(() => {
      onSuccess = jasmine.createSpy('onSuccess');
      onDone = jasmine.createSpy('onDone');
    });

    it('sendet POST mit der E-Mail an /request; bei 202 onSuccess und onDone, kein Hinweis', () => {
      service.requestPasswordReset('anna@example.com', onSuccess, onDone);
      const req = http.expectOne(`${resetApi}/request`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({ email: 'anna@example.com' });
      expect(onDone).not.toHaveBeenCalled();
      req.flush(null, { status: 202, statusText: 'Accepted' });

      expect(onSuccess).toHaveBeenCalledTimes(1);
      expect(onDone).toHaveBeenCalledTimes(1);
      expect(alerts.showErrorAlert).not.toHaveBeenCalled();
    });

    [
      { name: 'ungültige E-Mail', status: 400, body: coded('INVALID_EMAIL', 'Invalid Email'), headers: {}, key: 'error_invalid_email', params: undefined },
      { name: '429 mit Retry-After 120', ...tooManyRequests('120'), body: coded('TOO_MANY_PASSWORD_RESET_ATTEMPTS', 'Too many password reset attempts'), key: 'error_too_many_requests_wait', params: { minutes: 2 } },
      { name: '429 ohne Retry-After', ...tooManyRequests(), body: 'Too many password reset attempts', key: 'error_too_many_requests', params: undefined },
      { name: 'Serverfehler', status: 500, statusText: 'Server Error', headers: {}, body: 'Server error', key: 'error_generic', params: undefined },
    ].forEach(c => {
      it(`zeigt bei ${c.name} den passenden Hinweis, kein onSuccess, onDone einmal`, () => {
        service.requestPasswordReset('anna@example.com', onSuccess, onDone);
        http.expectOne(`${resetApi}/request`).flush(c.body, { status: c.status, statusText: 'Error', headers: c.headers });

        expect(alerts.showErrorAlert).toHaveBeenCalledOnceWith(
          `alerts.reset_password.${c.key}.header`, `alerts.reset_password.${c.key}.message`);
        expect(instant).toHaveBeenCalledWith(`alerts.reset_password.${c.key}.message`, c.params);
        expect(onSuccess).not.toHaveBeenCalled();
        expect(onDone).toHaveBeenCalledTimes(1);
      });
    });

    withoutCode.forEach(c => {
      it(`zeigt bei ${c.name} den allgemeinen Hinweis, onDone einmal`, () => {
        service.requestPasswordReset('anna@example.com', onSuccess, onDone);
        c.fail(http.expectOne(`${resetApi}/request`), 'Bad request');

        expect(alerts.showErrorAlert).toHaveBeenCalledOnceWith(
          'alerts.reset_password.error_generic.header', 'alerts.reset_password.error_generic.message');
        expect(onSuccess).not.toHaveBeenCalled();
        expect(onDone).toHaveBeenCalledTimes(1);
      });
    });

    it('funktioniert ohne onDone', () => {
      service.requestPasswordReset('anna@example.com', onSuccess);
      http.expectOne(`${resetApi}/request`).flush(null, { status: 202, statusText: 'Accepted' });

      expect(onSuccess).toHaveBeenCalledTimes(1);
    });
  });

  describe('confirmPasswordReset', () => {
    const dto = { email: 'anna@example.com', code: '042917', newPassword: 'neues-passwort' };
    let onSuccess: jasmine.Spy;
    let onDone: jasmine.Spy;

    beforeEach(() => {
      onSuccess = jasmine.createSpy('onSuccess');
      onDone = jasmine.createSpy('onDone');
    });

    it('sendet POST mit E-Mail, Code und neuem Passwort an /confirm; bei 204 onSuccess und onDone, kein Hinweis', () => {
      service.confirmPasswordReset(dto, onSuccess, onDone);
      const req = http.expectOne(`${resetApi}/confirm`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual(dto);
      req.flush(null, { status: 204, statusText: 'No Content' });

      expect(onSuccess).toHaveBeenCalledTimes(1);
      expect(onDone).toHaveBeenCalledTimes(1);
      expect(alerts.showErrorAlert).not.toHaveBeenCalled();
    });

    [
      { name: 'ungültiger Code', status: 400, headers: {}, body: coded('PASSWORD_RESET_CODE_INVALID', 'Invalid or expired password reset code'), key: 'error_code_invalid', params: undefined },
      { name: 'ungültige E-Mail', status: 400, headers: {}, body: coded('INVALID_EMAIL', 'Invalid Email'), key: 'error_invalid_email', params: undefined },
      { name: 'gesperrter Code (429, Retry-After 840)', ...tooManyRequests('840'), body: coded('TOO_MANY_PASSWORD_RESET_ATTEMPTS', 'Too many password reset attempts'), key: 'error_too_many_attempts_wait', params: { minutes: 14 } },
      { name: '429 ohne Retry-After', ...tooManyRequests(), body: 'Too many password reset attempts', key: 'error_too_many_attempts', params: undefined },
      { name: 'ungültiges Passwort (Code nicht ausgewertet)', status: 400, headers: {}, body: coded('INVALID_PASSWORD', 'Invalid password'), key: 'error_generic', params: undefined },
      { name: 'Serverfehler', status: 500, headers: {}, body: 'Server error', key: 'error_generic', params: undefined },
    ].forEach(c => {
      it(`zeigt bei ${c.name} den passenden Hinweis, kein onSuccess, onDone einmal`, () => {
        service.confirmPasswordReset(dto, onSuccess, onDone);
        http.expectOne(`${resetApi}/confirm`).flush(c.body, { status: c.status, statusText: 'Error', headers: c.headers });

        expect(alerts.showErrorAlert).toHaveBeenCalledOnceWith(
          `alerts.reset_password.${c.key}.header`, `alerts.reset_password.${c.key}.message`);
        expect(instant).toHaveBeenCalledWith(`alerts.reset_password.${c.key}.message`, c.params);
        expect(onSuccess).not.toHaveBeenCalled();
        expect(onDone).toHaveBeenCalledTimes(1);
      });
    });

    withoutCode.forEach(c => {
      it(`zeigt bei ${c.name} den allgemeinen Hinweis, onDone einmal`, () => {
        service.confirmPasswordReset(dto, onSuccess, onDone);
        c.fail(http.expectOne(`${resetApi}/confirm`), 'Invalid or expired password reset code');

        expect(alerts.showErrorAlert).toHaveBeenCalledOnceWith(
          'alerts.reset_password.error_generic.header', 'alerts.reset_password.error_generic.message');
        expect(onSuccess).not.toHaveBeenCalled();
        expect(onDone).toHaveBeenCalledTimes(1);
      });
    });
  });
});
