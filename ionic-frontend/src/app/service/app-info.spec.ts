import { loadInstalledAppInfo } from './app-info';

// DIV-151: installierte App-Version für die Einstellungen – nativ, Browser und Fehler werden getrennt
describe('loadInstalledAppInfo (DIV-151)', () => {

  it('nativ: liefert versionName und versionCode aus App.getInfo()', async () => {
    const getInfo = jasmine.createSpy('getInfo').and.resolveTo({ version: '0.1.0', build: '10' });

    expect(await loadInstalledAppInfo(true, getInfo)).toEqual({ kind: 'native', version: '0.1.0', build: '10' });
    expect(getInfo).toHaveBeenCalledTimes(1);
  });

  it('nativ im dev-Flavor: das Suffix bleibt Teil der Version', async () => {
    const getInfo = jasmine.createSpy('getInfo').and.resolveTo({ version: '0.1.0-dev', build: '10' });

    expect(await loadInstalledAppInfo(true, getInfo)).toEqual({ kind: 'native', version: '0.1.0-dev', build: '10' });
  });

  it('Browser: web, ohne App.getInfo() aufzurufen', async () => {
    const getInfo = jasmine.createSpy('getInfo');

    expect(await loadInstalledAppInfo(false, getInfo)).toEqual({ kind: 'web' });
    expect(getInfo).not.toHaveBeenCalled();
  });

  it('nativ mit Fehler: unavailable statt Browser-Hinweis, kein Fehler nach außen', async () => {
    spyOn(console, 'warn');
    const getInfo = jasmine.createSpy('getInfo').and.rejectWith(new Error('not implemented'));

    expect(await loadInstalledAppInfo(true, getInfo)).toEqual({ kind: 'unavailable' });
  });

  it('nativ ohne Werte: unavailable', async () => {
    expect(await loadInstalledAppInfo(true, () => Promise.resolve({ version: '', build: '10' }))).toEqual({ kind: 'unavailable' });
    expect(await loadInstalledAppInfo(true, () => Promise.resolve({ version: '0.1.0', build: '' }))).toEqual({ kind: 'unavailable' });
  });
});
