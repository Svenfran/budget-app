import { HttpClient } from '@angular/common/http';
import { computed, Injectable, signal } from '@angular/core';
import { environment } from 'src/environments/environment';
import { SpendingsOverviewDto } from '../model/spendings-overview-dto';
import { SpendingsOverviewYearlyDto } from '../model/spendings-overview-yearly-dto';
import { SpendingsOverviewUserDto } from '../model/spendings-overview-user-dto';
import { firstValueFrom } from 'rxjs';
import { Group } from 'src/app/model/group';
import { INIT_VALUES } from 'src/app/constants/default-values';
import { LoadOptions } from 'src/app/model/load-options';

@Injectable({
  providedIn: 'root'
})
export class OverviewService {

  private apiBaseUrl = environment.apiBaseUrl;
  private spendingsOverviewUrl = `${this.apiBaseUrl}/api/spendings`;

  public spendingsOverview = signal<SpendingsOverviewDto | null>(null);
  public spendingsOverviewYearly = signal<SpendingsOverviewYearlyDto | null>(null);
  public availableYears = signal<number[]>([]);
  public spendingsPerMonth = computed(() =>
    this.spendingsOverview()?.spendingsPerMonth ?? []
  );
  public spendingsTotalYearMonthly = computed(() =>
    this.spendingsOverview()?.spendingsTotalYear ?? { spendingsTotalUser: [], sumTotalYear: 0 }
  );
  public year = computed(() =>
    this.spendingsOverview()?.year ?? new Date().getFullYear()
  );
  public spendingsPerYear = computed(() =>
    this.spendingsOverviewYearly()?.spendingsPerYear ?? []
  );
  public spendingsTotalYearYearly = computed(() =>
    this.spendingsOverviewYearly()?.spendingsTotalYear ?? { spendingsTotalUser: [], sumTotalYear: 0 }
  );

  public overviewRefresh = signal(0);

  constructor(
    private http: HttpClient
  ) { }

  triggerUpdate() {
    this.overviewRefresh.set(this.overviewRefresh() + 1);
  }

  /**
   * Gesamtsaldo je Nutzer der Gruppe (DIV-109) aus der Gesamtübersicht (`GET /api/spendings/{groupId}`), für die Auswahl
   * ehemaliger Mitglieder im Settlement-Sheet und die Warnung beim Austritt. Reiner Lesevorgang: ändert keine Signals
   * der Übersichtsseite. Namen tragen die Marker `DELETED`/`REMOVED` (overview-display.ts).
   *
   * @returns die Nutzerzeilen (`diff` = offener Saldo), `null` bei Fehler; das Promise wird nie zurückgewiesen
   */
  loadUserBalances(groupId: number): Promise<SpendingsOverviewUserDto[] | null> {
    return firstValueFrom(this.http.get<SpendingsOverviewYearlyDto>(`${this.spendingsOverviewUrl}/${groupId}`))
      .then(result => result?.spendingsTotalYear?.spendingsTotalUser ?? [])
      .catch(err => {
        console.error('Error loading user balances:', err);
        return null;
      });
  }


  /**
   * Monatsübersicht eines Jahres. `onComplete(ok)` meldet nur das HTTP-Ergebnis (Erfolg `true`, Fehler `false`), auch für
   * verworfene Antworten (DIV-115). `options.isCurrent`: liefert es `false`, wird die Antwort verworfen und kein Signal
   * geändert (Gruppen-/Sitzungswechsel, überholte Seitenladung). `options.silent`: ein Fehler lässt den bisherigen Stand
   * stehen (stilles Neuladen nach einer Mitgliederänderung, DIV-135).
   */
  getSpendingsOverview(year: number, group: Group, refresh?: boolean, onComplete?: (ok: boolean) => void,
                       options: LoadOptions = {}): void {
    if (group.flag?.includes(INIT_VALUES.DEFAULT)) {
      this.spendingsOverview.set(null);
      onComplete?.(true);
      return;
    };

    const isCurrent = () => options.isCurrent?.() ?? true;
    this.http
      .get<SpendingsOverviewDto>(`${this.spendingsOverviewUrl}/${group.id}/${year}`)
      .subscribe({
        next: (result) => {
          if (isCurrent()) {
            this.spendingsOverview.set(result || null);
            if (refresh) { this.triggerUpdate() };
          }
          onComplete?.(true);
        },
        error: (err) => {
          console.log('Error fetching spendings:', err);
          if (isCurrent() && !options.silent) this.spendingsOverview.set(null);
          onComplete?.(false);
        }
      })
  };

  /** Jahresübersicht aller Jahre; Vertrag von `onComplete` und `options` wie bei `getSpendingsOverview`. */
  getSpendingsOverviewYearly(group: Group, refresh?: boolean, onComplete?: (ok: boolean) => void,
                             options: LoadOptions = {}): void {
    if (group.flag?.includes(INIT_VALUES.DEFAULT)) {
      this.spendingsOverview.set(null);
      onComplete?.(true);
      return;
    };

    const isCurrent = () => options.isCurrent?.() ?? true;
    this.http
      .get<SpendingsOverviewYearlyDto>(`${this.spendingsOverviewUrl}/${group.id}`)
      .subscribe({
        next: (result) => {
          if (isCurrent()) {
            this.spendingsOverviewYearly.set(result || null);
            this.availableYears.set(result?.availableYears || []);
            if (refresh) { this.triggerUpdate() };
          }
          onComplete?.(true);
        },
        error: (err) => {
          console.log('Error fetching yearly spendings:', err);
          if (isCurrent() && !options.silent) {
            this.spendingsOverviewYearly.set(null);
            this.availableYears.set([]);
          }
          onComplete?.(false);
        }
      })
  }

}
