import { HttpErrorResponse } from '@angular/common/http';
import { signal, WritableSignal } from '@angular/core';
import { GroupInvitationPreviewDto } from 'src/app/groupoverview/model/group-invitation-preview-dto';
import { JoinedGroupDto } from 'src/app/groupoverview/model/joined-group-dto';
import { InvitationAcceptResult, InvitationPreviewResult } from 'src/app/service/group-invitation.service';
import { GroupJoinFlow, GroupJoinFlowOptions } from './group-join-flow';

/*
 * Nur was die Sheet-Spec (group-join-sheet.component.spec.ts) nicht abdeckt (DIV-128): reset(), detach() mit beiden
 * Werten von applyJoinAfterDetach und der Hook onAlreadyMember. Plain-Unit-Test ohne TestBed.
 */

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(res => resolve = res);
  return { promise, resolve };
}

const httpError = (status: number, code?: string) =>
  new HttpErrorResponse({ status, error: code ? { code, message: 'egal' } : null });

describe('GroupJoinFlow (DIV-128)', () => {
  let previewInvitation: jasmine.Spy;
  let acceptInvitation: jasmine.Spy;
  let reloadAfterConfirmedJoin: jasmine.Spy;
  let onJoined: jasmine.Spy;
  let saving: WritableSignal<boolean>;
  let current: boolean;

  const preview = (overrides: Partial<GroupInvitationPreviewDto> = {}): GroupInvitationPreviewDto => ({
    groupName: 'Urlaub Norwegen', ownerName: 'Montse', currencyCode: 'NOK', memberCount: 1,
    expiresAt: '2025-06-22T10:00:00Z', alreadyMember: false, ...overrides,
  });
  const joined: JoinedGroupDto = {
    id: 77, name: 'Urlaub Norwegen', dateCreated: new Date('2025-06-01T00:00:00Z'), currencyCode: 'NOK',
    userDto: { id: 5, userName: 'Montse' },
  };

  function createFlow(options: Partial<GroupJoinFlowOptions> = {}) {
    return new GroupJoinFlow({
      invitationService: { previewInvitation, acceptInvitation },
      groupService: { reloadAfterConfirmedJoin },
      isCurrent: () => current,
      saving,
      onJoined,
      ...options,
    });
  }

  async function toPreview(flow: GroupJoinFlow, dto = preview()) {
    flow.onCodeInput('k7mx 9p4r');
    previewInvitation.and.resolveTo({ status: 'ok', preview: dto } as InvitationPreviewResult);
    await flow.checkCode();
  }

  beforeEach(() => {
    previewInvitation = jasmine.createSpy('previewInvitation');
    acceptInvitation = jasmine.createSpy('acceptInvitation');
    reloadAfterConfirmedJoin = jasmine.createSpy('reloadAfterConfirmedJoin');
    onJoined = jasmine.createSpy('onJoined');
    saving = signal(false);
    current = true;
  });

  describe('reset()', () => {
    it('setzt Format- und Request-Fehler zurück, die Eingabe bleibt', async () => {
      const flow = createFlow();
      flow.onCodeInput('abc');
      await flow.checkCode();
      expect(flow.formatError()).toBeTrue();

      flow.reset();

      expect(flow.formatError()).toBeFalse();
      expect(flow.error()).toBeNull();
      expect(flow.code()).toBe('abc');
      expect(previewInvitation).not.toHaveBeenCalled();
    });

    it('verwirft eine laufende Vorschau: die späte Antwort zeigt nichts', async () => {
      const flow = createFlow();
      const answer = deferred<InvitationPreviewResult>();
      previewInvitation.and.returnValue(answer.promise);
      flow.onCodeInput('K7MX-9P4R');
      const checking = flow.checkCode();
      expect(flow.checking()).toBeTrue();

      flow.reset();
      answer.resolve({ status: 'ok', preview: preview() });
      await checking;

      expect(flow.checking()).toBeFalse();
      expect(flow.step()).toBe('code');
      expect(flow.preview()).toBeNull();
      expect(flow.code()).toBe('K7MX-9P4R');
    });

    it('nach einer Vorschau: zurück zu Schritt 1 ohne Vorschau und Hinweis', async () => {
      const flow = createFlow();
      await toPreview(flow, preview({ alreadyMember: true }));

      flow.reset();

      expect(flow.step()).toBe('code');
      expect(flow.preview()).toBeNull();
      expect(flow.alreadyMember()).toBeFalse();
    });

    it('während des Beitritts ohne Wirkung', async () => {
      const flow = createFlow();
      await toPreview(flow);
      saving.set(true);

      flow.reset();

      expect(flow.step()).toBe('preview');
    });
  });

  describe('detach()', () => {
    async function joinDetached(flow: GroupJoinFlow, result: InvitationAcceptResult) {
      await toPreview(flow);
      const answer = deferred<InvitationAcceptResult>();
      acceptInvitation.and.returnValue(answer.promise);
      const joining = flow.join();
      flow.detach();
      answer.resolve(result);
      await joining;
    }

    it('applyJoinAfterDetach false (Sheet): späte ok-Antwort ruft onJoined nicht auf', async () => {
      const flow = createFlow({ applyJoinAfterDetach: false });

      await joinDetached(flow, { status: 'ok', group: joined });

      expect(onJoined).not.toHaveBeenCalled();
      expect(saving()).toBeFalse();
    });

    it('applyJoinAfterDetach true (Ersteinrichtung): späte ok-Antwort derselben Sitzung ruft onJoined genau einmal', async () => {
      const flow = createFlow({ applyJoinAfterDetach: true });

      await joinDetached(flow, { status: 'ok', group: joined });

      expect(onJoined).toHaveBeenCalledOnceWith(joined);
      expect(saving()).toBeFalse();
    });

    it('applyJoinAfterDetach true, Sitzung inzwischen beendet: kein onJoined', async () => {
      const flow = createFlow({ applyJoinAfterDetach: true });
      await toPreview(flow);
      const answer = deferred<InvitationAcceptResult>();
      acceptInvitation.and.returnValue(answer.promise);
      const joining = flow.join();
      flow.detach();
      current = false;
      answer.resolve({ status: 'ok', group: joined });
      await joining;

      expect(onJoined).not.toHaveBeenCalled();
    });

    it('applyJoinAfterDetach true: späte Fehler-, stale- und 403-Antworten ändern keine Anzeige und gleichen nicht ab', async () => {
      const onAlreadyMember = jasmine.createSpy('onAlreadyMember');
      const results: InvitationAcceptResult[] = [
        { status: 'error', error: httpError(500) },
        { status: 'stale' },
        { status: 'error', error: httpError(403, 'MEMBER_ALREADY_EXISTS') },
      ];
      for (const result of results) {
        const flow = createFlow({ applyJoinAfterDetach: true, onAlreadyMember });
        await joinDetached(flow, result);

        expect(flow.error()).withContext(JSON.stringify(result.status)).toBeNull();
        expect(flow.alreadyMember()).toBeFalse();
        expect(flow.step()).toBe('preview');
      }
      expect(onJoined).not.toHaveBeenCalled();
      expect(onAlreadyMember).not.toHaveBeenCalled();
      expect(reloadAfterConfirmedJoin).not.toHaveBeenCalled();
    });

    it('nach detach() startet keine neue Prüfung', async () => {
      const flow = createFlow();
      flow.onCodeInput('K7MX-9P4R');
      flow.detach();

      await flow.checkCode();

      expect(previewInvitation).not.toHaveBeenCalled();
    });
  });

  describe('onAlreadyMember (Ersteinrichtung, Variante B)', () => {
    it('Vorschau meldet alreadyMember: Hook statt Nachladen', async () => {
      const onAlreadyMember = jasmine.createSpy('onAlreadyMember');
      const flow = createFlow({ onAlreadyMember });

      await toPreview(flow, preview({ alreadyMember: true }));

      expect(flow.alreadyMember()).toBeTrue();
      expect(onAlreadyMember).toHaveBeenCalledTimes(1);
      expect(reloadAfterConfirmedJoin).not.toHaveBeenCalled();
    });

    it('Beitritt 403 ohne vorherigen unbekannten Ausgang: Hook, Hinweis', async () => {
      const onAlreadyMember = jasmine.createSpy('onAlreadyMember');
      const flow = createFlow({ onAlreadyMember });
      await toPreview(flow);
      acceptInvitation.and.resolveTo({ status: 'error', error: httpError(403, 'MEMBER_ALREADY_EXISTS') });

      await flow.join();

      expect(flow.alreadyMember()).toBeTrue();
      expect(onAlreadyMember).toHaveBeenCalledTimes(1);
      expect(reloadAfterConfirmedJoin).not.toHaveBeenCalled();
    });

    it('Beitritt 403 nach unbekanntem Ausgang: nur der Hook, kein zusätzliches Nachladen', async () => {
      const onAlreadyMember = jasmine.createSpy('onAlreadyMember');
      const flow = createFlow({ onAlreadyMember });
      await toPreview(flow);
      acceptInvitation.and.resolveTo({ status: 'error', error: httpError(0) });
      await flow.join();
      acceptInvitation.and.resolveTo({ status: 'error', error: httpError(403, 'MEMBER_ALREADY_EXISTS') });

      await flow.join();

      expect(onAlreadyMember).toHaveBeenCalledTimes(1);
      expect(reloadAfterConfirmedJoin).not.toHaveBeenCalled();
    });

    it('ohne Hook (Sheet): Vorschau alreadyMember lädt nicht nach', async () => {
      const flow = createFlow();

      await toPreview(flow, preview({ alreadyMember: true }));

      expect(flow.alreadyMember()).toBeTrue();
      expect(reloadAfterConfirmedJoin).not.toHaveBeenCalled();
    });
  });

  // DIV-135 (T25, AK 3–5): Beginn bestätigen, 409 → neue Vorschau, ungültige Einladung
  describe('Beginn der Kostenbeteiligung (DIV-135)', () => {
    const TODAY = '2026-12-14';
    const fixed = (day: string) => preview({ costShareStart: day, confirmationRequired: true, startResult: 'FIXED_DATE' });
    const firstJoin = () => preview({ costShareStart: TODAY, confirmationRequired: false, startResult: 'JOIN_DATE' });
    const conflict = () => preview({
      costShareStart: TODAY, confirmationRequired: true, startResult: 'CONFLICT_EARLIER_MEMBERSHIP',
      requestedCostShareStart: '2026-10-01', previousMembershipEnd: '2026-11-30',
    });
    const okPreview = (dto: GroupInvitationPreviewDto) => ({ status: 'ok', preview: dto } as InvitationPreviewResult);
    const failedWith = (status: number, code?: string) => ({ status: 'error', error: httpError(status, code) });

    beforeEach(() => jasmine.clock().install().mockDate(new Date(`${TODAY}T12:00:00Z`)));
    afterEach(() => jasmine.clock().uninstall());

    describe('Bestätigung beim Beitritt', () => {
      it('fester Tag: sendet genau den angezeigten Beginn, Button nennt ihn', async () => {
        const flow = createFlow();
        await toPreview(flow, fixed('2026-10-01'));
        acceptInvitation.and.resolveTo({ status: 'ok', group: joined });

        expect(flow.joinLabel()).toEqual({ key: 'groups.join.btn_join_from', params: { date: '01.10.2026' } });
        expect(flow.startLine()).toEqual({ key: 'groups.join.start_from', params: { date: '01.10.2026' } });
        await flow.join();

        expect(acceptInvitation).toHaveBeenCalledOnceWith('K7MX-9P4R', '2026-10-01', jasmine.anything());
        expect(onJoined).toHaveBeenCalledOnceWith(joined);
      });

      it('Konflikt: bestätigt die Alternative „ab heute“', async () => {
        const flow = createFlow();
        await toPreview(flow, conflict());
        acceptInvitation.and.resolveTo({ status: 'ok', group: joined });

        expect(flow.joinLabel()).toEqual({ key: 'groups.join.btn_join_today' });
        await flow.join();

        expect(acceptInvitation).toHaveBeenCalledOnceWith('K7MX-9P4R', TODAY, jasmine.anything());
      });

      it('ab Beitritt: kein Bestätigungsfeld, Button unverändert', async () => {
        const flow = createFlow();
        await toPreview(flow, firstJoin());
        acceptInvitation.and.resolveTo({ status: 'ok', group: joined });

        expect(flow.joinLabel()).toEqual({ key: 'groups.join.btn_join' });
        await flow.join();

        expect(acceptInvitation).toHaveBeenCalledOnceWith('K7MX-9P4R', undefined, jasmine.anything());
      });
    });

    describe('409 start_changed', () => {
      /** Microtasks abarbeiten, bis das Neuladen läuft (die gemockte Uhr ersetzt setTimeout). */
      async function reloadStarted() {
        // erst nach dem Beitritt zählt ein Preview-Aufruf (toPreview ruft die Vorschau vorher selbst ab)
        const started = () => acceptInvitation.calls.any() && previewInvitation.calls.any();
        for (let i = 0; i < 50 && !started(); i++) await Promise.resolve();
        expect(previewInvitation).toHaveBeenCalledTimes(1);
      }

      async function joinWithStartChanged(flow: GroupJoinFlow, reload: Promise<InvitationPreviewResult> | InvitationPreviewResult) {
        await toPreview(flow, fixed('2026-10-01'));
        acceptInvitation.and.resolveTo(failedWith(409, 'INVITATION_START_CONFIRMATION_REQUIRED'));
        previewInvitation.calls.reset();
        previewInvitation.and.returnValue(Promise.resolve(reload));
        return flow.join();
      }

      it('lädt genau einmal die Vorschau neu, zeigt sie und den Hinweis; kein zweiter Beitritt', async () => {
        const flow = createFlow();

        await joinWithStartChanged(flow, okPreview(conflict()));

        expect(previewInvitation).toHaveBeenCalledOnceWith('K7MX-9P4R', jasmine.anything());
        expect(acceptInvitation).toHaveBeenCalledTimes(1);
        expect(flow.preview()).toEqual(conflict());
        expect(flow.previewStale()).toBeFalse();
        expect(flow.joinBlocked()).toBeFalse();
        expect(flow.error()).toEqual({ kind: 'start_changed', key: 'groups.join.error.start_changed' });
        expect(flow.joinLabel()).toEqual({ key: 'groups.join.btn_join_today' });
      });

      it('danach bestätigt der Beitritt den neuen Beginn', async () => {
        const flow = createFlow();
        await joinWithStartChanged(flow, okPreview(conflict()));
        acceptInvitation.calls.reset();
        acceptInvitation.and.resolveTo({ status: 'ok', group: joined });

        await flow.join();

        expect(acceptInvitation).toHaveBeenCalledOnceWith('K7MX-9P4R', TODAY, jasmine.anything());
      });

      it('direkt nach dem 409 und während des Neuladens gesperrt: join() sendet nichts', async () => {
        const flow = createFlow();
        const reload = deferred<InvitationPreviewResult>();
        const joining = joinWithStartChanged(flow, reload.promise);
        await reloadStarted();

        expect(flow.previewStale()).toBeTrue();
        expect(flow.joinBlocked()).toBeTrue();
        expect(flow.checking()).toBeTrue();
        await flow.join();
        expect(acceptInvitation).toHaveBeenCalledTimes(1);

        reload.resolve(okPreview(conflict()));
        await joining;
        expect(flow.joinBlocked()).toBeFalse();
      });

      [
        { name: 'offline', status: 0, code: undefined, key: 'groups.join.error.offline' },
        { name: '429', status: 429, code: undefined, key: 'groups.join.error.too_many' },
        { name: '5xx', status: 503, code: undefined, key: 'groups.join.error.preview_failed' },
      ].forEach(({ name, status, code, key }) => {
        it(`Neuladen scheitert (${name}): alte Vorschau bleibt gesperrt, Meldung gesetzt; erneutes Laden gibt frei`, async () => {
          const flow = createFlow();
          await joinWithStartChanged(flow, failedWith(status, code) as InvitationPreviewResult);

          expect(flow.previewStale()).toBeTrue();
          expect(flow.joinBlocked()).toBeTrue();
          expect(flow.error()?.key).toBe(key);
          expect(flow.step()).toBe('preview');
          await flow.join();
          expect(acceptInvitation).toHaveBeenCalledTimes(1);

          previewInvitation.and.resolveTo(okPreview(conflict()));
          await flow.reloadPreview();
          expect(flow.joinBlocked()).toBeFalse();
          expect(flow.error()).toEqual({ kind: 'start_changed', key: 'groups.join.error.start_changed' });

          acceptInvitation.and.resolveTo({ status: 'ok', group: joined });
          await flow.join();
          expect(acceptInvitation).toHaveBeenCalledTimes(2);
          expect(acceptInvitation.calls.mostRecent().args[1]).toBe(TODAY);
        });
      });

      it('Neuladen ergibt 410: zurück zur Codeeingabe mit Meldung', async () => {
        const flow = createFlow();

        await joinWithStartChanged(flow, failedWith(410, 'INVITATION_EXPIRED') as InvitationPreviewResult);

        expect(flow.step()).toBe('code');
        expect(flow.error()?.kind).toBe('expired');
        expect(flow.previewStale()).toBeFalse();
      });

      it('Neuladen ergibt start_invalid: Vorschau bleibt, kein Beitritt, kein erneutes Laden', async () => {
        const flow = createFlow();

        await joinWithStartChanged(flow, failedWith(409, 'INVITATION_START_INVALID') as InvitationPreviewResult);

        expect(flow.step()).toBe('preview');
        expect(flow.startInvalid()).toBeTrue();
        expect(flow.previewStale()).toBeFalse();
        expect(flow.joinBlocked()).toBeTrue();
        expect(flow.error()?.kind).toBe('start_invalid');
      });

      // Codex-Review 6 F-001: dieselbe Übernahme wie beim ersten Abruf
      it('Neuladen meldet alreadyMember: gesperrt, Hook genau einmal', async () => {
        const onAlreadyMember = jasmine.createSpy('onAlreadyMember');
        const flow = createFlow({ onAlreadyMember });

        await joinWithStartChanged(flow, okPreview(preview({ alreadyMember: true })));

        expect(flow.alreadyMember()).toBeTrue();
        expect(flow.joinBlocked()).toBeTrue();
        expect(onAlreadyMember).toHaveBeenCalledTimes(1);
        await flow.join();
        expect(acceptInvitation).toHaveBeenCalledTimes(1);
      });

      it('back() während des Neuladens: späte Antwort ohne Wirkung, Sperren zurückgesetzt', async () => {
        const flow = createFlow();
        const reload = deferred<InvitationPreviewResult>();
        const joining = joinWithStartChanged(flow, reload.promise);
        await reloadStarted();

        flow.back();
        reload.resolve(okPreview(conflict()));
        await joining;

        expect(flow.step()).toBe('code');
        expect(flow.preview()).toBeNull();
        expect(flow.previewStale()).toBeFalse();
        expect(flow.startInvalid()).toBeFalse();
      });

      it('detach() während des Neuladens: späte Antwort ändert nichts', async () => {
        const flow = createFlow();
        const reload = deferred<InvitationPreviewResult>();
        const joining = joinWithStartChanged(flow, reload.promise);
        await reloadStarted();

        flow.detach();
        reload.resolve(okPreview(conflict()));
        await joining;

        expect(flow.preview()).toEqual(fixed('2026-10-01'));
        expect(flow.previewStale()).toBeTrue();
      });

      it('Neuladen stale (Kontext weg): nichts übernommen', async () => {
        const flow = createFlow();

        await joinWithStartChanged(flow, { status: 'stale' });

        expect(flow.preview()).toEqual(fixed('2026-10-01'));
        expect(flow.joinBlocked()).toBeTrue();
      });
    });

    describe('start_invalid', () => {
      it('in der Vorschau: Fehler im Codeschritt, keine Vorschau', async () => {
        const flow = createFlow();
        flow.onCodeInput('K7MX-9P4R');
        previewInvitation.and.resolveTo(failedWith(409, 'INVITATION_START_INVALID'));

        await flow.checkCode();

        expect(flow.step()).toBe('code');
        expect(flow.preview()).toBeNull();
        expect(flow.error()).toEqual({ kind: 'start_invalid', key: 'groups.join.error.start_invalid' });
      });

      it('beim Beitritt: Vorschau bleibt, kein Beginn, Beitritt gesperrt; join() sendet nichts mehr', async () => {
        const flow = createFlow();
        await toPreview(flow, fixed('2026-10-01'));
        acceptInvitation.and.resolveTo(failedWith(409, 'INVITATION_START_INVALID'));

        await flow.join();
        await flow.join();

        expect(acceptInvitation).toHaveBeenCalledTimes(1);
        expect(flow.step()).toBe('preview');
        expect(flow.startInvalid()).toBeTrue();
        expect(flow.joinBlocked()).toBeTrue();
        expect(flow.startLine()).toBeNull();
        expect(flow.error()?.kind).toBe('start_invalid');
      });

      it('back() setzt startInvalid zurück', async () => {
        const flow = createFlow();
        await toPreview(flow, fixed('2026-10-01'));
        acceptInvitation.and.resolveTo(failedWith(409, 'INVITATION_START_INVALID'));
        await flow.join();

        flow.back();

        expect(flow.startInvalid()).toBeFalse();
        expect(flow.joinBlocked()).toBeFalse();
      });
    });
  });
});
