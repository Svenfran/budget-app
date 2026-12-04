import { HttpErrorResponse } from '@angular/common/http';
import { HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { environment } from 'src/environments/environment';
import { GroupInvitationDto } from 'src/app/groupoverview/model/group-invitation-dto';
import { GroupInvitationPreviewDto } from 'src/app/groupoverview/model/group-invitation-preview-dto';
import { JoinedGroupDto } from 'src/app/groupoverview/model/joined-group-dto';
import { alertServiceSpy, provideServiceTesting } from 'src/testing/test-providers';
import { AlertService } from './alert.service';
import { GroupInvitationService } from './group-invitation.service';
import { GroupService } from './group.service';

describe('GroupInvitationService (DIV-126)', () => {
  let service: GroupInvitationService;
  let http: HttpTestingController;
  let alerts: jasmine.SpyObj<AlertService>;
  /** Anmelde-Sitzung wie GroupService.session(): ein Wechsel macht ältere Guards ungültig. */
  let session: number;

  const groupId = 7;
  const url = `${environment.apiBaseUrl}/api/groups/${groupId}/invitation`;
  const invitation: GroupInvitationDto = {
    code: 'K7MX-9P4R', createdAt: '2025-06-15T10:00:00Z', expiresAt: '2025-06-22T10:00:00Z',
  };
  const serverError = { status: 500, statusText: 'Server Error' };
  const forbidden = { status: 403, statusText: 'Forbidden' };
  /** Fehlerbodies ohne Auswertung: Code, alter Text, Netzwerkfehler, leer – alle ergeben `error`. */
  const errorBodies: [string, () => void][] = [
    ['JSON mit NOT_GROUP_OWNER', () => http.expectOne(url).flush({ code: 'NOT_GROUP_OWNER', message: 'x' }, forbidden)],
    ['Text (älteres Backend)', () => http.expectOne(url).flush('Not owner of group', forbidden)],
    ['ProgressEvent (Netzwerk)', () => http.expectOne(url).error(new ProgressEvent('error'))],
    ['null', () => http.expectOne(url).flush(null, serverError)],
  ];

  beforeEach(() => {
    session = 1;
    alerts = alertServiceSpy();
    TestBed.configureTestingModule({
      providers: [
        ...provideServiceTesting(),
        { provide: AlertService, useValue: alerts },
        {
          provide: GroupService,
          useValue: { sessionGuard: () => { const started = session; return () => session === started; } },
        },
      ],
    });
    service = TestBed.inject(GroupInvitationService);
    http = TestBed.inject(HttpTestingController);
    spyOn(console, 'error');
  });

  afterEach(() => {
    http.verify();
    // Fehler meldet nur das Sheet (nach seiner Aktualitätsprüfung), nie der Service
    expect(alerts.showToast).not.toHaveBeenCalled();
    expect(alerts.showErrorAlert).not.toHaveBeenCalled();
  });

  describe('getActiveInvitation', () => {
    it('200: liefert die aktive Einladung', async () => {
      const result = service.getActiveInvitation(groupId);
      const req = http.expectOne(url);
      expect(req.request.method).toBe('GET');
      req.flush(invitation);
      expect(await result).toEqual({ status: 'ok', invitation });
    });

    it('204: keine aktive Einladung → invitation null', async () => {
      const result = service.getActiveInvitation(groupId);
      http.expectOne(url).flush(null, { status: 204, statusText: 'No Content' });
      expect(await result).toEqual({ status: 'ok', invitation: null });
    });

    errorBodies.forEach(([name, fail]) => {
      it(`Fehler (${name}) → error`, async () => {
        const result = service.getActiveInvitation(groupId);
        fail();
        expect(await result).toEqual({ status: 'error' });
      });
    });

    it('Erfolg und Fehler nach isCurrent = false → stale', async () => {
      let current = true;
      const ok = service.getActiveInvitation(groupId, { isCurrent: () => current });
      const failed = service.getActiveInvitation(groupId, { isCurrent: () => current });
      current = false;
      const [first, second] = http.match(url);
      first.flush(invitation);
      second.flush(null, serverError);
      expect(await ok).toEqual({ status: 'stale' });
      expect(await failed).toEqual({ status: 'stale' });
    });

    it('Standard: Sitzungswechsel während des Requests → stale', async () => {
      const result = service.getActiveInvitation(groupId);
      session++;
      http.expectOne(url).flush(invitation);
      expect(await result).toEqual({ status: 'stale' });
    });
  });

  describe('createInvitation', () => {
    it('201 (neu) und 200 (bereits aktiv): liefert die Einladung, POST ohne Body', async () => {
      const created = service.createInvitation(groupId);
      const req = http.expectOne(url);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toBeNull();
      req.flush(invitation, { status: 201, statusText: 'Created' });
      expect(await created).toEqual({ status: 'ok', invitation });

      const existing = service.createInvitation(groupId);
      http.expectOne(url).flush(invitation, { status: 200, statusText: 'OK' });
      expect(await existing).toEqual({ status: 'ok', invitation });
    });

    errorBodies.forEach(([name, fail]) => {
      it(`Fehler (${name}) → error`, async () => {
        const result = service.createInvitation(groupId);
        fail();
        expect(await result).toEqual({ status: 'error' });
      });
    });

    it('Erfolg und Fehler nach isCurrent = false → stale', async () => {
      let current = true;
      const ok = service.createInvitation(groupId, { isCurrent: () => current });
      const failed = service.createInvitation(groupId, { isCurrent: () => current });
      current = false;
      const [first, second] = http.match(url);
      first.flush(invitation, { status: 201, statusText: 'Created' });
      second.flush(null, serverError);
      expect(await ok).toEqual({ status: 'stale' });
      expect(await failed).toEqual({ status: 'stale' });
    });

    it('Standard: Sitzungswechsel während des Requests → stale', async () => {
      const result = service.createInvitation(groupId);
      session++;
      http.expectOne(url).flush(null, serverError);
      expect(await result).toEqual({ status: 'stale' });
    });
  });

  describe('revokeInvitation', () => {
    it('204 → ok', async () => {
      const result = service.revokeInvitation(groupId);
      const req = http.expectOne(url);
      expect(req.request.method).toBe('DELETE');
      req.flush(null, { status: 204, statusText: 'No Content' });
      expect(await result).toBe('ok');
    });

    errorBodies.forEach(([name, fail]) => {
      it(`Fehler (${name}) → error`, async () => {
        const result = service.revokeInvitation(groupId);
        fail();
        expect(await result).toBe('error');
      });
    });

    it('Erfolg und Fehler nach isCurrent = false → stale', async () => {
      let current = true;
      const ok = service.revokeInvitation(groupId, { isCurrent: () => current });
      const failed = service.revokeInvitation(groupId, { isCurrent: () => current });
      current = false;
      const [first, second] = http.match(url);
      first.flush(null, { status: 204, statusText: 'No Content' });
      second.flush(null, serverError);
      expect(await ok).toBe('stale');
      expect(await failed).toBe('stale');
    });

    it('Standard: Sitzungswechsel während des Requests → stale', async () => {
      const result = service.revokeInvitation(groupId);
      session++;
      http.expectOne(url).flush(null, { status: 204, statusText: 'No Content' });
      expect(await result).toBe('stale');
    });
  });
});

describe('GroupInvitationService – Beitreten (DIV-127)', () => {
  let service: GroupInvitationService;
  let http: HttpTestingController;
  let alerts: jasmine.SpyObj<AlertService>;
  let session: number;

  const previewUrl = `${environment.apiBaseUrl}/api/invitations/preview`;
  const acceptUrl = `${environment.apiBaseUrl}/api/invitations/accept`;
  const preview: GroupInvitationPreviewDto = {
    groupName: 'Urlaub Norwegen', ownerName: 'Montse', currencyCode: 'NOK', memberCount: 1,
    expiresAt: '2025-06-22T10:00:00Z', alreadyMember: false,
  };
  // Antwort wie GroupSideNavDto des Backends, inkl. Owner und leerer E-Mail
  const joinedResponse = {
    id: 42, name: 'Urlaub Norwegen', dateCreated: '2025-06-15T10:00:00.000+00:00', currencyCode: 'NOK',
    userDto: { id: 9, userName: 'Montse', userEmail: null },
  };
  const invalid = { code: 'INVITATION_INVALID', message: 'Invalid invitation code' };
  const notFound = { status: 404, statusText: 'Not Found' };

  beforeEach(() => {
    session = 1;
    alerts = alertServiceSpy();
    TestBed.configureTestingModule({
      providers: [
        ...provideServiceTesting(),
        { provide: AlertService, useValue: alerts },
        {
          provide: GroupService,
          useValue: { sessionGuard: () => { const started = session; return () => session === started; } },
        },
      ],
    });
    service = TestBed.inject(GroupInvitationService);
    http = TestBed.inject(HttpTestingController);
    spyOn(console, 'error');
  });

  afterEach(() => {
    http.verify();
    expect(alerts.showToast).not.toHaveBeenCalled();
    expect(alerts.showErrorAlert).not.toHaveBeenCalled();
  });

  describe('previewInvitation', () => {
    it('POST mit dem Code nur im Body → ok mit der Vorschau', async () => {
      const result = service.previewInvitation('K7MX-9P4R');
      const req = http.expectOne(previewUrl);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({ code: 'K7MX-9P4R' });
      expect(req.request.urlWithParams).not.toContain('K7MX');
      req.flush(preview);
      expect(await result).toEqual({ status: 'ok', preview });
    });

    it('Fehler → error mit der unveränderten Fehlerantwort (für joinError)', async () => {
      const result = service.previewInvitation('K7MX-9P4R');
      http.expectOne(previewUrl).flush(invalid, notFound);
      const outcome = await result;
      expect(outcome.status).toBe('error');
      const error = (outcome as { error: HttpErrorResponse }).error;
      expect(error.status).toBe(404);
      expect(error.error).toEqual(invalid);
    });

    it('Netzwerkfehler → error mit Status 0', async () => {
      const result = service.previewInvitation('K7MX-9P4R');
      http.expectOne(previewUrl).error(new ProgressEvent('error'));
      expect(((await result) as { error: HttpErrorResponse }).error.status).toBe(0);
    });

    it('Erfolg und Fehler nach isCurrent = false → stale', async () => {
      let current = true;
      const ok = service.previewInvitation('K7MX-9P4R', { isCurrent: () => current });
      const failed = service.previewInvitation('K7MX-9P4R', { isCurrent: () => current });
      current = false;
      const [first, second] = http.match(previewUrl);
      first.flush(preview);
      second.flush(invalid, notFound);
      expect(await ok).toEqual({ status: 'stale' });
      expect(await failed).toEqual({ status: 'stale' });
    });

    it('Standard: Sitzungswechsel während des Requests → stale', async () => {
      const result = service.previewInvitation('K7MX-9P4R');
      session++;
      http.expectOne(previewUrl).flush(preview);
      expect(await result).toEqual({ status: 'stale' });
    });
  });

  describe('acceptInvitation', () => {
    it('POST mit dem Code im Body → ok mit der Gruppe unverändert inkl. Owner (userDto)', async () => {
      const result = service.acceptInvitation('K7MX-9P4R');
      const req = http.expectOne(acceptUrl);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({ code: 'K7MX-9P4R' });
      req.flush(joinedResponse);
      const outcome = await result;
      expect(outcome.status).toBe('ok');
      const group = (outcome as { group: JoinedGroupDto }).group;
      expect(group.id).toBe(42);
      expect(group.userDto).toEqual(jasmine.objectContaining({ id: 9, userName: 'Montse' }));
    });

    it('403 MEMBER_ALREADY_EXISTS → error mit der Fehlerantwort', async () => {
      const result = service.acceptInvitation('K7MX-9P4R');
      http.expectOne(acceptUrl).flush({ code: 'MEMBER_ALREADY_EXISTS', message: 'Member already exists' },
        { status: 403, statusText: 'Forbidden' });
      const outcome = await result;
      expect(outcome.status).toBe('error');
      expect((outcome as { error: HttpErrorResponse }).error.error.code).toBe('MEMBER_ALREADY_EXISTS');
    });

    it('Erfolg und Fehler nach isCurrent = false → stale', async () => {
      let current = true;
      const ok = service.acceptInvitation('K7MX-9P4R', { isCurrent: () => current });
      const failed = service.acceptInvitation('K7MX-9P4R', { isCurrent: () => current });
      current = false;
      const [first, second] = http.match(acceptUrl);
      first.flush(joinedResponse);
      second.flush(invalid, notFound);
      expect(await ok).toEqual({ status: 'stale' });
      expect(await failed).toEqual({ status: 'stale' });
    });

    it('Standard: Sitzungswechsel während des Requests → stale', async () => {
      const result = service.acceptInvitation('K7MX-9P4R');
      session++;
      http.expectOne(acceptUrl).flush(joinedResponse);
      expect(await result).toEqual({ status: 'stale' });
    });
  });
});
