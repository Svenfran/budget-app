import { TestBed } from '@angular/core/testing';
import { HttpTestingController } from '@angular/common/http/testing';
import { environment } from 'src/environments/environment';
import { provideServiceTesting } from 'src/testing/test-providers';
import { SpendingsOverviewYearlyDto } from '../model/spendings-overview-yearly-dto';
import { SpendingsOverviewDto } from '../model/spendings-overview-dto';
import { aGroup } from 'src/testing/test-data';
import { OverviewService } from './overview.service';

describe('OverviewService.loadUserBalances (DIV-109)', () => {
  let service: OverviewService;
  let http: HttpTestingController;

  const url = `${environment.apiBaseUrl}/api/spendings/7`;
  const gesamt = (users: { userId: number; userName: string; diff: number }[]): SpendingsOverviewYearlyDto => ({
    year: 0,
    availableYears: [2025],
    spendingsPerYear: [],
    spendingsTotalYear: { sumTotalYear: 0, spendingsTotalUser: users.map(user => ({ ...user, sum: 0 })) },
  });

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: provideServiceTesting() });
    service = TestBed.inject(OverviewService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('lädt die Gesamtübersicht der Gruppe und liefert die Nutzerzeilen, ohne die Signals der Übersicht zu ändern', async () => {
    const result = service.loadUserBalances(7);
    const request = http.expectOne(url);
    expect(request.request.method).toBe('GET');
    request.flush(gesamt([{ userId: 1, userName: 'Anna', diff: 100 }, { userId: 2, userName: 'Ben REMOVED', diff: -100 }]));

    expect(await result).toEqual([
      { userId: 1, userName: 'Anna', diff: 100, sum: 0 },
      { userId: 2, userName: 'Ben REMOVED', diff: -100, sum: 0 },
    ]);
    expect(service.spendingsOverviewYearly()).toBeNull();
    expect(service.availableYears()).toEqual([]);
    expect(service.overviewRefresh()).toBe(0);
  });

  it('Gruppe ohne Carts (leere Antwort): leere Liste', async () => {
    const result = service.loadUserBalances(7);
    http.expectOne(url).flush(null);

    expect(await result).toEqual([]);
  });

  it('Fehler: null, das Promise wird nicht zurückgewiesen, Signals unverändert', async () => {
    spyOn(console, 'error');
    const result = service.loadUserBalances(7);
    http.expectOne(url).flush('kaputt', { status: 500, statusText: 'Server Error' });

    expect(await result).toBeNull();
    expect(service.spendingsOverviewYearly()).toBeNull();
  });
});

// DIV-115: onComplete meldet nur das HTTP-Ergebnis; isCurrent false verwirft die Antwort, ohne Signals zu ändern.
describe('OverviewService – Laden der Übersicht (DIV-115)', () => {
  let service: OverviewService;
  let http: HttpTestingController;
  const yearlyUrl = `${environment.apiBaseUrl}/api/spendings/7`;
  const monthlyUrl = `${environment.apiBaseUrl}/api/spendings/7/2025`;
  const serverError = { status: 500, statusText: 'Server Error' };
  const total = { sumTotalYear: 0, spendingsTotalUser: [] };
  const yearly = (years: number[]): SpendingsOverviewYearlyDto => ({
    year: 0, availableYears: years, spendingsTotalYear: total,
    spendingsPerYear: years.map(year => ({ year, sumTotalYear: 10, spendingsYearlyUser: [] })),
  });
  const monthly = (months: number[]): SpendingsOverviewDto => ({
    year: 2025, availableYears: [2025], spendingsTotalYear: total,
    spendingsPerMonth: months.map(month => ({ month, monthName: '', sumTotalMonth: 10, spendingsMonthlyUser: [] })),
  });

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: provideServiceTesting() });
    service = TestBed.inject(OverviewService);
    http = TestBed.inject(HttpTestingController);
    spyOn(console, 'log');
  });

  afterEach(() => http.verify());

  describe('Jahresübersicht', () => {
    it('Erfolg: Signals gesetzt, onComplete(true)', () => {
      const done = jasmine.createSpy('done');
      service.getSpendingsOverviewYearly(aGroup({ id: 7 }), false, done);
      http.expectOne(yearlyUrl).flush(yearly([2025]));

      expect(service.spendingsPerYear().length).toBe(1);
      expect(service.availableYears()).toEqual([2025]);
      expect(done).toHaveBeenCalledOnceWith(true);
    });

    it('Fehler: Signals geleert, onComplete(false)', () => {
      service.spendingsOverviewYearly.set(yearly([2025]));
      service.availableYears.set([2025]);
      const done = jasmine.createSpy('done');
      service.getSpendingsOverviewYearly(aGroup({ id: 7 }), false, done);
      http.expectOne(yearlyUrl).flush('kaputt', serverError);

      expect(service.spendingsOverviewYearly()).toBeNull();
      expect(service.availableYears()).toEqual([]);
      expect(done).toHaveBeenCalledOnceWith(false);
    });

    it('Fehler still (DIV-135): Signals unverändert, onComplete(false)', () => {
      const current = yearly([2025]);
      service.spendingsOverviewYearly.set(current);
      service.availableYears.set([2025]);
      const done = jasmine.createSpy('done');
      service.getSpendingsOverviewYearly(aGroup({ id: 7 }), false, done, { silent: true });
      http.expectOne(yearlyUrl).flush('kaputt', serverError);

      expect(service.spendingsOverviewYearly()).toBe(current);
      expect(service.availableYears()).toEqual([2025]);
      expect(done).toHaveBeenCalledOnceWith(false);
    });

    it('verworfene Antwort (Erfolg und Fehler): Signals unverändert, kein triggerUpdate, onComplete meldet das HTTP-Ergebnis', () => {
      const current = yearly([2024]);
      service.spendingsOverviewYearly.set(current);
      service.availableYears.set([2024]);
      const ok = jasmine.createSpy('ok');
      const failed = jasmine.createSpy('failed');

      service.getSpendingsOverviewYearly(aGroup({ id: 7 }), true, ok, { isCurrent: () => false });
      http.expectOne(yearlyUrl).flush(yearly([]));
      service.getSpendingsOverviewYearly(aGroup({ id: 7 }), true, failed, { isCurrent: () => false });
      http.expectOne(yearlyUrl).flush('kaputt', serverError);

      expect(service.spendingsOverviewYearly()).toBe(current);
      expect(service.availableYears()).toEqual([2024]);
      expect(service.overviewRefresh()).toBe(0);
      expect(ok).toHaveBeenCalledOnceWith(true);
      expect(failed).toHaveBeenCalledOnceWith(false);
    });
  });

  describe('Monatsübersicht', () => {
    it('Erfolg: Signal gesetzt, onComplete(true)', () => {
      const done = jasmine.createSpy('done');
      service.getSpendingsOverview(2025, aGroup({ id: 7 }), false, done);
      http.expectOne(monthlyUrl).flush(monthly([6]));

      expect(service.spendingsPerMonth().length).toBe(1);
      expect(done).toHaveBeenCalledOnceWith(true);
    });

    it('Fehler: Signal geleert, onComplete(false)', () => {
      service.spendingsOverview.set(monthly([6]));
      const done = jasmine.createSpy('done');
      service.getSpendingsOverview(2025, aGroup({ id: 7 }), false, done);
      http.expectOne(monthlyUrl).flush('kaputt', serverError);

      expect(service.spendingsOverview()).toBeNull();
      expect(done).toHaveBeenCalledOnceWith(false);
    });

    it('Fehler still (DIV-135): Signal unverändert, onComplete(false)', () => {
      const current = monthly([6]);
      service.spendingsOverview.set(current);
      const done = jasmine.createSpy('done');
      service.getSpendingsOverview(2025, aGroup({ id: 7 }), false, done, { silent: true });
      http.expectOne(monthlyUrl).flush('kaputt', serverError);

      expect(service.spendingsOverview()).toBe(current);
      expect(done).toHaveBeenCalledOnceWith(false);
    });

    it('verworfene Antwort (Erfolg und Fehler): Signal unverändert, onComplete meldet das HTTP-Ergebnis', () => {
      const current = monthly([3]);
      service.spendingsOverview.set(current);
      const ok = jasmine.createSpy('ok');
      const failed = jasmine.createSpy('failed');

      service.getSpendingsOverview(2025, aGroup({ id: 7 }), true, ok, { isCurrent: () => false });
      http.expectOne(monthlyUrl).flush(monthly([]));
      service.getSpendingsOverview(2025, aGroup({ id: 7 }), true, failed, { isCurrent: () => false });
      http.expectOne(monthlyUrl).flush('kaputt', serverError);

      expect(service.spendingsOverview()).toBe(current);
      expect(service.overviewRefresh()).toBe(0);
      expect(ok).toHaveBeenCalledOnceWith(true);
      expect(failed).toHaveBeenCalledOnceWith(false);
    });
  });
});
