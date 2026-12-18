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
      const ok = service.createInvitation(groupId, undefined, { isCurrent: () => current });
      const failed = service.createInvitation(groupId, undefined, { isCurrent: () => current });
      current = false;
      const [first, second] = http.match(url);
      // DIV-135: ohne Request weiterhin der Legacy-POST ohne Body, auch mit Options an dritter Stelle
      expect([first.request.body, second.request.body]).toEqual([null, null]);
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

  // DIV-135 (T24): Einladung mit Beteiligungsbeginn
  describe('createInvitation mit Request', () => {
    const conflict = (details?: unknown) => http.expectOne(url).flush(
      { code: 'INVITATION_SETTINGS_CONFLICT', message: 'x', ...(details === undefined ? {} : { details }) },
      { status: 409, statusText: 'Conflict' });

    [
      { name: 'ab Beitritt', request: { costShareMode: 'JOIN_DATE' as const } },
      { name: 'ab Gruppenbeginn', request: { costShareMode: 'GROUP_START' as const } },
      { name: 'eigenes Datum', request: { costShareMode: 'CUSTOM' as const, costShareStart: '2026-10-01' } },
      { name: 'Ersetzen nach Bestätigung', request: { costShareMode: 'CUSTOM' as const, costShareStart: '2026-10-01', replaceExisting: true as const } },
    ].forEach(({ name, request }) => {
      it(`sendet den Request unverändert als Body (${name})`, async () => {
        const result = service.createInvitation(groupId, request);
        const req = http.expectOne(url);
        expect(req.request.method).toBe('POST');
        expect(req.request.body).toEqual(request);
        req.flush({ ...invitation, costShareStart: '2026-10-01' }, { status: 201, statusText: 'Created' });
        expect(await result).toEqual({ status: 'ok', invitation: { ...invitation, costShareStart: '2026-10-01' } });
      });
    });

    it('409 INVITATION_SETTINGS_CONFLICT mit Datum → conflict, Einstellung bekannt', async () => {
      const result = service.createInvitation(groupId, { costShareMode: 'JOIN_DATE' });
      conflict({ costShareStart: '2026-01-15' });
      expect(await result).toEqual({ status: 'conflict', active: { known: true, costShareStart: '2026-01-15' } });
    });

    it('409 mit costShareStart null → conflict, aktiver Code ab Beitritt', async () => {
      const result = service.createInvitation(groupId, { costShareMode: 'GROUP_START' });
      conflict({ costShareStart: null });
      expect(await result).toEqual({ status: 'conflict', active: { known: true, costShareStart: null } });
    });

    // F-003: fehlende oder kaputte Details nie als „ab Beitritt“ deuten
    [
      { name: 'details fehlt', details: undefined },
      { name: 'details ist kein Objekt', details: 'egal' },
      { name: 'details ist ein Array', details: ['2026-01-15'] },
      { name: 'Key fehlt', details: { other: 1 } },
      { name: 'Wert ist eine Zahl', details: { costShareStart: 20260115 } },
      { name: 'Wert ist leer', details: { costShareStart: '' } },
      { name: 'Wert ist kein ISO-Tag', details: { costShareStart: '15.01.2026' } },
      { name: 'unmöglicher Tag', details: { costShareStart: '2026-02-31' } },
    ].forEach(({ name, details }) => {
      it(`409 mit ungültigen Details (${name}) → conflict, Einstellung unbekannt`, async () => {
        const result = service.createInvitation(groupId, { costShareMode: 'JOIN_DATE' });
        conflict(details);
        expect(await result).toEqual({ status: 'conflict', active: { known: false } });
      });
    });

    it('400 INVITATION_COST_SHARE_START_INVALID → invalid_start', async () => {
      const result = service.createInvitation(groupId, { costShareMode: 'CUSTOM', costShareStart: '2026-12-31' });
      http.expectOne(url).flush({ code: 'INVITATION_COST_SHARE_START_INVALID', message: 'x' },
        { status: 400, statusText: 'Bad Request' });
      expect(await result).toEqual({ status: 'invalid_start' });
    });

    [
      { name: '409 ohne Code', body: 'Conflict', status: 409 },
      { name: '409 mit anderem Code', body: { code: 'INVITATION_START_INVALID', message: 'x' }, status: 409 },
      { name: '400 ohne Code', body: null, status: 400 },
      { name: 'Konflikt-Code mit falschem Status', body: { code: 'INVITATION_SETTINGS_CONFLICT', message: 'x' }, status: 500 },
    ].forEach(({ name, body, status }) => {
      it(`${name} → error`, async () => {
        const result = service.createInvitation(groupId, { costShareMode: 'JOIN_DATE' });
        http.expectOne(url).flush(body, { status, statusText: 'x' });
        expect(await result).toEqual({ status: 'error' });
      });
    });

    it('Konflikt nach isCurrent = false → stale', async () => {
      let current = true;
      const result = service.createInvitation(groupId, { costShareMode: 'JOIN_DATE' }, { isCurrent: () => current });
      current = false;
      conflict({ costShareStart: null });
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

    // DIV-135 (T25): Bestätigung des angezeigten Beginns
    it('mit confirmedCostShareStart → Code und Bestätigung im Body, Tag unverändert', async () => {
      const result = service.acceptInvitation('K7MX-9P4R', '2026-10-01');
      const req = http.expectOne(acceptUrl);
      expect(req.request.body).toEqual({ code: 'K7MX-9P4R', confirmedCostShareStart: '2026-10-01' });
      req.flush(joinedResponse);
      expect((await result).status).toBe('ok');
    });

    it('409 INVITATION_START_CONFIRMATION_REQUIRED → error mit der Fehlerantwort (Auswertung im Flow)', async () => {
      const result = service.acceptInvitation('K7MX-9P4R', '2026-10-01');
      http.expectOne(acceptUrl).flush(
        { code: 'INVITATION_START_CONFIRMATION_REQUIRED', message: 'x', details: { costShareStart: '2026-12-14', startResult: 'CONFLICT_EARLIER_MEMBERSHIP' } },
        { status: 409, statusText: 'Conflict' });
      const outcome = await result;
      expect(outcome.status).toBe('error');
      expect((outcome as { error: HttpErrorResponse }).error.error.code).toBe('INVITATION_START_CONFIRMATION_REQUIRED');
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
      const ok = service.acceptInvitation('K7MX-9P4R', undefined, { isCurrent: () => current });
      const failed = service.acceptInvitation('K7MX-9P4R', undefined, { isCurrent: () => current });
      current = false;
      const [first, second] = http.match(acceptUrl);
      // DIV-135: ohne Bestätigung weiterhin nur der Code, auch mit Options an dritter Stelle
      expect([first.request.body, second.request.body]).toEqual([{ code: 'K7MX-9P4R' }, { code: 'K7MX-9P4R' }]);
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
