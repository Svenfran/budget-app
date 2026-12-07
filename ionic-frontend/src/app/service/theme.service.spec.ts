import { fakeAsync, flushMicrotasks, TestBed } from '@angular/core/testing';
import { provideServiceTesting, storageServiceFake } from 'src/testing/test-providers';
import { StorageService } from './storage.service';
import { ThemeService } from './theme.service';

// DIV-112 Phase 5: Theme-Logik aus AppComponent, jetzt auch vom Profil genutzt
describe('ThemeService', () => {
  let service: ThemeService;
  let storage: StorageService;
  let previousTheme: string | null;

  const stored = (): boolean | null | undefined => {
    let value: boolean | null | undefined;
    storage.getItem<boolean>('darkMode').then(v => value = v);
    flushMicrotasks();
    return value;
  };

  beforeEach(() => {
    previousTheme = document.body.getAttribute('color-theme');
    storage = storageServiceFake();
    TestBed.configureTestingModule({
      providers: [...provideServiceTesting(), { provide: StorageService, useValue: storage }],
    });
    service = TestBed.inject(ThemeService);
  });

  afterEach(() => {
    if (previousTheme === null) document.body.removeAttribute('color-theme');
    else document.body.setAttribute('color-theme', previousTheme);
  });

  it('ohne gespeicherte Wahl: dunkel anwenden und den Default speichern', fakeAsync(() => {
    service.init();
    flushMicrotasks();

    expect(service.darkMode()).toBeTrue();
    expect(document.body.getAttribute('color-theme')).toBe('dark');
    expect(stored()).toBeTrue();
  }));

  it('übernimmt eine gespeicherte helle Wahl beim Start', fakeAsync(() => {
    storage.setItem('darkMode', false);
    flushMicrotasks();

    service.init();
    flushMicrotasks();

    expect(service.darkMode()).toBeFalse();
    expect(document.body.getAttribute('color-theme')).toBe('light');
  }));

  // DIV-76: index.html startet mit color-theme="dark"; bis die gespeicherte Wahl gelesen ist, bleibt es dunkel
  it('startet dunkel wie index.html und wechselt erst nach dem Lesen auf die gespeicherte helle Wahl', fakeAsync(() => {
    document.body.setAttribute('color-theme', 'dark');
    let resolveStored!: (value: boolean | null) => void;
    spyOn(storage, 'getItem').and.returnValue(new Promise<boolean | null>(resolve => resolveStored = resolve));

    service.init();
    flushMicrotasks();
    expect(document.body.getAttribute('color-theme')).toBe('dark');

    resolveStored(false);
    flushMicrotasks();
    expect(service.darkMode()).toBeFalse();
    expect(document.body.getAttribute('color-theme')).toBe('light');
  }));

  it('setDarkMode wendet das Theme sofort an und speichert es', fakeAsync(() => {
    service.setDarkMode(false);
    expect(service.darkMode()).toBeFalse();
    expect(document.body.getAttribute('color-theme')).toBe('light');
    expect(stored()).toBeFalse();

    service.setDarkMode(true);
    expect(document.body.getAttribute('color-theme')).toBe('dark');
    expect(stored()).toBeTrue();
  }));
});
