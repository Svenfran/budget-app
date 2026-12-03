import { TestBed } from '@angular/core/testing';
import { SHARE_PLUGINS, ShareRequest, ShareService } from './share.service';

describe('ShareService (DIV-126)', () => {
  let service: ShareService;
  let canShare: jasmine.Spy;
  let share: jasmine.Spy;
  let write: jasmine.Spy;

  const request: ShareRequest = {
    title: 'Einladung zu WG', text: 'Tritt meiner Gruppe bei … K7MX-9P4R', dialogTitle: 'Teilen', fallbackCopyText: 'K7MX-9P4R',
  };

  beforeEach(() => {
    canShare = jasmine.createSpy('canShare').and.resolveTo({ value: true });
    share = jasmine.createSpy('share').and.resolveTo({});
    write = jasmine.createSpy('write').and.resolveTo();
    TestBed.configureTestingModule({
      providers: [{ provide: SHARE_PLUGINS, useValue: { share: { canShare, share }, clipboard: { write } } }],
    });
    service = TestBed.inject(ShareService);
    spyOn(console, 'error');
  });

  describe('copy', () => {
    it('schreibt den Text in die Zwischenablage → true', async () => {
      expect(await service.copy('K7MX-9P4R')).toBeTrue();
      expect(write).toHaveBeenCalledOnceWith({ string: 'K7MX-9P4R' });
    });

    it('Plugin-Fehler → false, keine Zurückweisung', async () => {
      write.and.rejectWith(new Error('denied'));
      expect(await service.copy('K7MX-9P4R')).toBeFalse();
    });
  });

  describe('share', () => {
    it('teilen verfügbar → shared; Plugin erhält Titel, Text und Dialogtitel, nicht den Fallback', async () => {
      expect(await service.share(request)).toBe('shared');
      expect(share).toHaveBeenCalledOnceWith({ title: 'Einladung zu WG', text: request.text, dialogTitle: 'Teilen' });
      expect(write).not.toHaveBeenCalled();
    });

    it('Abbruch Android („Share canceled“) → cancelled', async () => {
      share.and.rejectWith(new Error('Share canceled'));
      expect(await service.share(request)).toBe('cancelled');
    });

    it('Abbruch Browser (AbortError) → cancelled (Codex-Review 2 F-002)', async () => {
      share.and.rejectWith(new DOMException('Share canceled by user', 'AbortError'));
      expect(await service.share(request)).toBe('cancelled');
    });

    it('andere Fehler → error', async () => {
      share.and.rejectWith(new Error('boom'));
      expect(await service.share(request)).toBe('error');
      share.and.rejectWith(new DOMException('not allowed', 'NotAllowedError'));
      expect(await service.share(request)).toBe('error');
      canShare.and.rejectWith(new Error('unavailable'));
      expect(await service.share(request)).toBe('error');
    });

    it('teilen nicht verfügbar → kopiert genau fallbackCopyText (nur der Code) → copied', async () => {
      canShare.and.resolveTo({ value: false });
      expect(await service.share(request)).toBe('copied');
      expect(write).toHaveBeenCalledOnceWith({ string: 'K7MX-9P4R' });
      expect(share).not.toHaveBeenCalled();
    });

    it('teilen nicht verfügbar und Kopieren schlägt fehl → error', async () => {
      canShare.and.resolveTo({ value: false });
      write.and.rejectWith(new Error('denied'));
      expect(await service.share(request)).toBe('error');
    });
  });
});
