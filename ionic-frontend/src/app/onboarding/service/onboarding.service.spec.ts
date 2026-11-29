import { TestBed } from '@angular/core/testing';
import { StorageService } from 'src/app/service/storage.service';
import { provideServiceTesting, storageServiceFake } from 'src/testing/test-providers';
import { OnboardingService } from './onboarding.service';

// DIV-113: Willkommensstatus pro Nutzer auf dem Gerät; Storage-Fehler weisen nie zurück (Codex-Review F-004)
describe('OnboardingService', () => {
  let service: OnboardingService;
  let storage: StorageService;
  const storageError = new Error('Preferences nicht verfügbar');

  beforeEach(() => {
    storage = storageServiceFake();
    TestBed.configureTestingModule({
      providers: [...provideServiceTesting(), { provide: StorageService, useValue: storage }],
    });
    service = TestBed.inject(OnboardingService);
  });

  it('meldet ohne gesetzten Status kein offenes Willkommen (bestehender Nutzer)', async () => {
    expect(await service.isWelcomePending(7)).toBeFalse();
  });

  it('merkt sich das offene Willkommen pro Nutzer', async () => {
    expect(await service.markWelcomePending(7)).toBeTrue();

    expect(await service.isWelcomePending(7)).toBeTrue();
    expect(await service.isWelcomePending(8)).toBeFalse();
  });

  it('löscht nur den Status des angegebenen Nutzers', async () => {
    await service.markWelcomePending(7);
    await service.markWelcomePending(8);

    expect(await service.clearWelcomePending(7)).toBeTrue();

    expect(await service.isWelcomePending(7)).toBeFalse();
    expect(await service.isWelcomePending(8)).toBeTrue();
  });

  it('meldet das Löschen eines nicht vorhandenen Status als erfolgreich', async () => {
    expect(await service.clearWelcomePending(7)).toBeTrue();
  });

  describe('Storage-Fehler', () => {
    beforeEach(() => spyOn(console, 'warn'));

    it('Speichern: liefert false statt zurückzuweisen', async () => {
      spyOn(storage, 'setItem').and.rejectWith(storageError);

      expect(await service.markWelcomePending(7)).toBeFalse();
    });

    it('Lesen: liefert false (kein Willkommen) statt zurückzuweisen', async () => {
      await service.markWelcomePending(7);
      spyOn(storage, 'getItem').and.rejectWith(storageError);

      expect(await service.isWelcomePending(7)).toBeFalse();
    });

    it('Löschen: liefert false statt zurückzuweisen, der Status bleibt', async () => {
      await service.markWelcomePending(7);
      spyOn(storage, 'removeItem').and.rejectWith(storageError);

      expect(await service.clearWelcomePending(7)).toBeFalse();
      expect(await service.isWelcomePending(7)).toBeTrue();
    });
  });
});
