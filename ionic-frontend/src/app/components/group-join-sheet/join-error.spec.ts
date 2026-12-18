import { HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { isUnknownJoinOutcome, joinError, JoinPhase } from './join-error';

/** Fehlerantwort wie vom HttpClient; Bodies wie im Backend-Vertrag (Groovydoc CartControllerApiSpec, I1–I4). */
function httpError(status: number, error: unknown, headers?: Record<string, string>): HttpErrorResponse {
  return new HttpErrorResponse({ status, error, headers: headers ? new HttpHeaders(headers) : undefined });
}

const body = (code: string) => ({ code, message: 'egal' });

describe('joinError (DIV-127)', () => {
  const phases: JoinPhase[] = ['preview', 'join'];

  phases.forEach(phase => {
    describe(`Phase ${phase}`, () => {
      it('404 INVITATION_INVALID → invalid', () => {
        expect(joinError(httpError(404, body('INVITATION_INVALID')), phase))
          .toEqual({ kind: 'invalid', key: 'groups.join.error.invalid' });
      });

      it('410 INVITATION_EXPIRED (abgelaufen oder widerrufen) → expired', () => {
        expect(joinError(httpError(410, body('INVITATION_EXPIRED')), phase))
          .toEqual({ kind: 'expired', key: 'groups.join.error.expired' });
      });

      it('429 mit Retry-After in Sekunden → too_many mit aufgerundeten Minuten', () => {
        const err = httpError(429, body('TOO_MANY_INVITATION_ATTEMPTS'), { 'Retry-After': '61' });
        expect(joinError(err, phase))
          .toEqual({ kind: 'too_many', key: 'groups.join.error.too_many_wait', params: { minutes: 2 } });
      });

      it('429 ohne lesbares Retry-After → too_many ohne Minuten', () => {
        expect(joinError(httpError(429, body('TOO_MANY_INVITATION_ATTEMPTS')), phase))
          .toEqual({ kind: 'too_many', key: 'groups.join.error.too_many' });
        expect(joinError(httpError(429, null, { 'Retry-After': 'Wed, 21 Oct 2026 07:28:00 GMT' }), phase))
          .toEqual({ kind: 'too_many', key: 'groups.join.error.too_many' });
      });

      // statusbasiert: unabhängig vom Body (Text, ohne JSON, Proxy)
      it('429 mit Text-Body (ohne Code) → trotzdem too_many', () => {
        expect(joinError(httpError(429, 'Too many invitation attempts'), phase).kind).toBe('too_many');
      });

      it('Status 0 (ProgressEvent, keine Verbindung) → offline', () => {
        expect(joinError(httpError(0, new ProgressEvent('error')), phase))
          .toEqual({ kind: 'offline', key: 'groups.join.error.offline' });
      });

      const failedKey = phase === 'preview' ? 'groups.join.error.preview_failed' : 'groups.join.error.join_failed';
      [
        ['500 ohne Body', httpError(500, null)],
        ['404 mit altem Text (ohne Code)', httpError(404, 'Invalid invitation code')],
        ['410 mit altem Text (ohne Code)', httpError(410, 'Invitation expired or revoked')],
        ['Spring-Standardfehler ohne code', httpError(400, { status: 400, error: 'Bad Request' })],
        ['unbekannter Code', httpError(403, body('NOT_GROUP_OWNER'))],
      ].forEach(([fall, err]) => {
        it(`${fall} → failed mit der Meldung der Phase`, () => {
          expect(joinError(err, phase)).toEqual({ kind: 'failed', key: failedKey });
        });
      });
    });
  });

  it('403 MEMBER_ALREADY_EXISTS: beim Beitritt already_member, bei der Vorschau (nicht vorgesehen) failed', () => {
    const err = httpError(403, body('MEMBER_ALREADY_EXISTS'));
    expect(joinError(err, 'join')).toEqual({ kind: 'already_member', key: 'groups.join.already_member' });
    expect(joinError(err, 'preview')).toEqual({ kind: 'failed', key: 'groups.join.error.preview_failed' });
  });

  it('Fehler ohne HttpErrorResponse-Form (null, Text) → failed', () => {
    expect(joinError(null, 'join').kind).toBe('failed');
    expect(joinError('boom', 'preview').kind).toBe('failed');
  });
});

describe('isUnknownJoinOutcome (DIV-127)', () => {
  it('Status 0 und 5xx: Ausgang unbekannt', () => {
    expect(isUnknownJoinOutcome(httpError(0, new ProgressEvent('error')))).toBeTrue();
    expect(isUnknownJoinOutcome(httpError(500, null))).toBeTrue();
    expect(isUnknownJoinOutcome(httpError(503, null))).toBeTrue();
  });

  it('fachliche Fehler, 429 und Fehler ohne Status: Ausgang bekannt', () => {
    expect(isUnknownJoinOutcome(httpError(404, body('INVITATION_INVALID')))).toBeFalse();
    expect(isUnknownJoinOutcome(httpError(410, body('INVITATION_EXPIRED')))).toBeFalse();
    expect(isUnknownJoinOutcome(httpError(403, body('MEMBER_ALREADY_EXISTS')))).toBeFalse();
    expect(isUnknownJoinOutcome(httpError(429, null))).toBeFalse();
    expect(isUnknownJoinOutcome(null)).toBeFalse();
  });
});

// DIV-135 (T25): Beginn der Kostenbeteiligung bei Vorschau und Beitritt
describe('joinError – Beginn (DIV-135)', () => {
  it('409 INVITATION_START_CONFIRMATION_REQUIRED beim Beitritt → start_changed', () => {
    expect(joinError(httpError(409, body('INVITATION_START_CONFIRMATION_REQUIRED')), 'join'))
      .toEqual({ kind: 'start_changed', key: 'groups.join.error.start_changed' });
  });

  it('INVITATION_START_CONFIRMATION_REQUIRED in der Vorschau (nicht vorgesehen) → failed', () => {
    expect(joinError(httpError(409, body('INVITATION_START_CONFIRMATION_REQUIRED')), 'preview'))
      .toEqual({ kind: 'failed', key: 'groups.join.error.preview_failed' });
  });

  (['preview', 'join'] as JoinPhase[]).forEach(phase => {
    it(`409 INVITATION_START_INVALID (${phase}) → start_invalid`, () => {
      expect(joinError(httpError(409, body('INVITATION_START_INVALID')), phase))
        .toEqual({ kind: 'start_invalid', key: 'groups.join.error.start_invalid' });
    });
  });

  it('409 gilt nicht als unbekannter Ausgang', () => {
    expect(isUnknownJoinOutcome(httpError(409, body('INVITATION_START_CONFIRMATION_REQUIRED')))).toBeFalse();
    expect(isUnknownJoinOutcome(httpError(409, body('INVITATION_START_INVALID')))).toBeFalse();
  });
});
