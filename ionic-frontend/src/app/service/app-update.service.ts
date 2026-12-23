import { HttpClient } from '@angular/common/http';
import { computed, Inject, Injectable, signal } from '@angular/core';
import { firstValueFrom, timeout } from 'rxjs';
import { environment } from 'src/environments/environment';
import { APP_UPDATE_STORAGE, INIT_NUMBERS } from '../constants/default-values';
import { AndroidAppConfigDto } from '../model/app-config-dto';
import { APP_INFO, InstalledAppInfo } from './app-info';
import {
  evaluateUpdate, installedVersionCode, LatestValueWriter, parseAndroidConfig, parseAppConfig, resumeCheckDue, UpdateKind,
} from './app-update';
import { StorageService } from './storage.service';

/** Bewerteter Update-Zustand: installierter Code und die Konfiguration, aus der er stammt (für Text und Download). */
export interface UpdateState {
  kind: UpdateKind;
  installedCode: number | null;
  target: AndroidAppConfigDto | null;
}

/** Ergebnis einer Prüfung: `skipped` ohne installierten Code (Browser, nicht lesbar), `error` bei Netz/ungültig. */
export type UpdateCheckResult = 'none' | 'optional' | 'required' | 'error' | 'skipped';

/**
 * Update-Hinweise (DIV-153): liest `GET /api/app/config`, vergleicht mit dem installierten versionCode und hält den
 * Zustand. Nur eine gültige Serverantwort ändert ihn; Fehler setzen nur `checkPending` (nie ein neues Pflichtupdate).
 * Die letzte gültige Konfiguration wird gespeichert, damit eine bekannte Sperre auch offline nach Neustart gilt.
 *
 * `syncBlocked` ist die eine Bedingung für Live-Sync und das Nachsenden von Haken: gesperrt bei `required` und,
 * solange der Start ungeklärt ist (`resolved` falsch: gespeicherter Stand noch nicht gelesen, keine Prüfung gelungen).
 */
@Injectable({
  providedIn: 'root'
})
export class AppUpdateService {

  readonly state = signal<UpdateState>({ kind: 'unknown', installedCode: null, target: null });
  /** Start geklärt: Restore fertig (auch „nichts gespeichert") oder eine Prüfung beim Server ist gelungen. */
  readonly resolved = signal(false);
  /** Die letzte Prüfung schlug fehl (oder es gab noch keine): Resume und Reconnect prüfen dann sofort. */
  readonly checkPending = signal(false);
  /** Zurückgestellter `latestVersionCode` („Später"); `deferredLoaded` erst, wenn er gelesen ist (oder Lesen scheiterte). */
  readonly deferredCode = signal<number | null>(null);
  readonly deferredLoaded = signal(false);
  /** Zielversionen, deren optionaler Dialog in diesem App-Lauf schon automatisch gezeigt wurde. */
  private readonly promptedCodes = signal<ReadonlySet<number>>(new Set());
  /** Manuell angeforderter Dialog (Profil, „Nach Updates suchen"): gilt trotz Zurückstellung, bis er gezeigt ist. */
  private readonly manualPromptCode = signal<number | null>(null);

  readonly syncBlocked = computed(() => !this.resolved() || this.state().kind === 'required');

  /**
   * Ziel für einen automatischen optionalen Dialog oder `null`: erst nach dem Lesen der Zurückstellung, nur für eine
   * höhere als die zurückgestellte Version und höchstens einmal pro App-Lauf und Zielversion.
   */
  readonly autoPrompt = computed<AndroidAppConfigDto | null>(() => {
    const { kind, target } = this.state();
    if (kind !== 'optional' || target === null) return null;
    if (this.manualPromptCode() === target.latestVersionCode) return target;
    if (!this.deferredLoaded()) return null;
    const deferred = this.deferredCode();
    if (deferred !== null && target.latestVersionCode <= deferred) return null;
    return this.promptedCodes().has(target.latestVersionCode) ? null : target;
  });

  private readonly configUrl = `${environment.apiBaseUrl}/api/app/config`;
  private installedCode: Promise<number | null>;
  /** Ein gültiges Server-Ergebnis wurde übernommen: ein später fertiger Restore ändert den Zustand nicht mehr. */
  private serverConfirmed = false;
  private lastSuccessAt: number | null = null;
  private inFlight: Promise<UpdateCheckResult> | null = null;
  private restoreStarted = false;
  private readonly configWriter = new LatestValueWriter<AndroidAppConfigDto | null>(
    value => this.storage.setItem(APP_UPDATE_STORAGE.CONFIG, value), 'App-Konfiguration');
  private readonly deferredWriter = new LatestValueWriter<number>(
    value => this.storage.setItem(APP_UPDATE_STORAGE.DEFERRED_CODE, value), 'Zurückgestellte Version');

  constructor(
    private http: HttpClient,
    private storage: StorageService,
    @Inject(APP_INFO) appInfo: Promise<InstalledAppInfo>,
  ) {
    this.installedCode = appInfo.then(installedVersionCode, () => null);
  }

  /**
   * Liest gespeicherte Konfiguration und Zurückstellung (einmal pro App-Lauf). Wirft nie: ein Lesefehler zählt als
   * „nichts gespeichert", ein ungültiger gespeicherter Wert ebenso – nur eine verlässlich gespeicherte Sperre sperrt.
   * Hängt der Speicher, bleibt `resolved` falsch, bis eine Prüfung gelingt.
   */
  async restore(): Promise<void> {
    if (this.restoreStarted) return;
    this.restoreStarted = true;
    const code = await this.installedCode;
    if (code === null) {
      // Browser oder nicht lesbare Version: nie prüfen, nie sperren
      this.state.set({ kind: 'none', installedCode: null, target: null });
      this.deferredLoaded.set(true);
      this.resolved.set(true);
      return;
    }
    await Promise.all([this.restoreConfig(code), this.restoreDeferred()]);
  }

  private async restoreConfig(code: number): Promise<void> {
    let stored: unknown = null;
    try {
      stored = await this.storage.getItem<unknown>(APP_UPDATE_STORAGE.CONFIG);
    } catch (err) {
      console.warn('Gespeicherte App-Konfiguration nicht lesbar', err);
    }
    if (!this.serverConfirmed) {
      const parsed = parseAndroidConfig(stored ?? null);
      const android = parsed.valid ? parsed.android : null;
      this.state.set({ kind: evaluateUpdate(code, android), installedCode: code, target: android });
    }
    this.resolved.set(true);
  }

  private async restoreDeferred(): Promise<void> {
    try {
      const stored = await this.storage.getItem<unknown>(APP_UPDATE_STORAGE.DEFERRED_CODE);
      if (typeof stored === 'number' && Number.isSafeInteger(stored) && stored > 0) {
        // ein inzwischen per defer() gesetzter Code bleibt, wenn er neuer ist
        this.deferredCode.update(current => current === null ? stored : Math.max(current, stored));
      }
    } catch (err) {
      console.warn('Zurückgestellte Version nicht lesbar', err);
    }
    this.deferredLoaded.set(true);
  }

  /** Fragt die Konfiguration ab; gleichzeitige Aufrufe teilen sich einen Request. Wirft nie. */
  check(): Promise<UpdateCheckResult> {
    if (!this.inFlight) {
      this.inFlight = this.runCheck().finally(() => this.inFlight = null);
    }
    return this.inFlight;
  }

  /** Resume: gedrosselt auf `APP_UPDATE_CHECK_INTERVAL_MS`, nach einer gescheiterten Prüfung sofort. */
  checkOnResume(): void {
    if (resumeCheckDue(this.lastSuccessAt, Date.now(), INIT_NUMBERS.APP_UPDATE_CHECK_INTERVAL_MS, this.checkPending())) {
      void this.check();
    }
  }

  /** Reconnect: nur, wenn die letzte Prüfung fehlschlug. */
  checkIfPending(): void {
    if (this.checkPending()) {
      void this.check();
    }
  }

  /** „Später" für genau diese Zielversion; ein älterer Code überschreibt keinen neueren. */
  defer(code: number): void {
    const current = this.deferredCode();
    if (current !== null && code < current) return;
    this.deferredCode.set(code);
    this.deferredWriter.submit(code);
  }

  /** Der automatische Dialog für diese Zielversion wurde gezeigt (höchstens einmal pro App-Lauf). */
  markPrompted(code: number): void {
    this.promptedCodes.update(codes => new Set(codes).add(code));
    if (this.manualPromptCode() === code) this.manualPromptCode.set(null);
  }

  /**
   * Manuelle Prüfung ergab ein optionales Update: den Dialog für die aktuelle Zielversion zeigen, auch wenn sie
   * zurückgestellt oder in diesem Lauf schon gezeigt wurde. Ohne optionales Update ohne Wirkung.
   */
  promptManually(): void {
    const { kind, target } = this.state();
    if (kind === 'optional' && target !== null) this.manualPromptCode.set(target.latestVersionCode);
  }

  private async runCheck(): Promise<UpdateCheckResult> {
    const code = await this.installedCode;
    if (code === null) return 'skipped';
    let body: unknown;
    try {
      body = await firstValueFrom(this.http.get<unknown>(this.configUrl)
        .pipe(timeout(INIT_NUMBERS.APP_CONFIG_TIMEOUT_MS)));
    } catch (err) {
      console.warn('App-Konfiguration nicht abrufbar', err);
      this.checkPending.set(true);
      return 'error';
    }
    const parsed = parseAppConfig(body);
    if (!parsed.valid) {
      console.warn('App-Konfiguration ungültig', body);
      this.checkPending.set(true);
      return 'error';
    }
    const kind = evaluateUpdate(code, parsed.android);
    this.serverConfirmed = true;
    this.lastSuccessAt = Date.now();
    this.checkPending.set(false);
    this.state.set({ kind, installedCode: code, target: parsed.android });
    this.resolved.set(true);
    this.configWriter.submit(parsed.android);
    return kind;
  }
}
