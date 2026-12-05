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
});
