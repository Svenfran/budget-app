import { openExternalUrl } from './external-url';

describe('openExternalUrl (DIV-153)', () => {
  const url = 'https://example.org/download';
  const noWindow = () => null;

  beforeEach(() => spyOn(console, 'warn'));

  it('nativ: completed true → true', async () => {
    const launch = jasmine.createSpy('launch').and.resolveTo({ completed: true });
    expect(await openExternalUrl(url, true, launch, noWindow)).toBeTrue();
    expect(launch).toHaveBeenCalledWith(url);
  });

  it('nativ: completed false (kein Browser) → false', async () => {
    expect(await openExternalUrl(url, true, async () => ({ completed: false }), noWindow)).toBeFalse();
  });

  it('nativ: Plugin-Fehler → false, wirft nicht', async () => {
    expect(await openExternalUrl(url, true, () => Promise.reject(new Error('kaputt')), noWindow)).toBeFalse();
  });

  it('Browser: neuer Tab → true, blockiert → false', async () => {
    const tab = { opener: {} } as unknown as Window;
    const launch = jasmine.createSpy('launch');
    expect(await openExternalUrl(url, false, launch, () => tab)).toBeTrue();
    expect(tab.opener).toBeNull();
    expect(await openExternalUrl(url, false, launch, noWindow)).toBeFalse();
    expect(launch).not.toHaveBeenCalled();
  });
});
