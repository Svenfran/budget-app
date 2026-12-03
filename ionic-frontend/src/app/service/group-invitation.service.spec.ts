import { HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { environment } from 'src/environments/environment';
import { GroupInvitationDto } from 'src/app/groupoverview/model/group-invitation-dto';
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
