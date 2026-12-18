import { HttpClient } from '@angular/common/http';
import { toCents } from 'src/app/service/amount';
import { computed, effect, Injectable, signal, untracked, WritableSignal } from '@angular/core';
import { environment } from 'src/environments/environment';
import { Cart } from '../model/cart';
import { Group } from 'src/app/model/group';
import { INIT_VALUES } from 'src/app/constants/default-values';
import { AlertService } from 'src/app/service/alert.service';
import { SettlementPaymentDto } from '../model/settlement-payment-dto';
import { RECURRENCE_TYPE } from 'src/app/constants/recurrence-type';
import { TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { FileExportService } from 'src/app/service/file-export.service';
import { ExportOptions } from '../model/export-options';
import { exportFileName, exportMimeType } from './export-file';
import { LoadOptions } from 'src/app/model/load-options';
import { SettlementEditData } from '../settlement-sheet/settlement-form';
import { UserDto } from 'src/app/model/user-dto';
import { API_ERROR_CODES, apiErrorCode, apiErrorUserId } from 'src/app/service/api-error';
import { userDisplayName } from 'src/app/domains/overview/overview-display';
import { GroupService } from 'src/app/service/group.service';

@Injectable({
  providedIn: 'root'
})
export class CartService {

  private apiBaseUrl = environment.apiBaseUrl;
  private cartlistUrl = `${this.apiBaseUrl}/api/carts/carts-by-groupid`;
  private deleteCartUrl = `${this.apiBaseUrl}/api/carts/delete`;
  private addCartUrl = `${this.apiBaseUrl}/api/carts/add`;
  private updateCartUrl = `${this.apiBaseUrl}/api/carts/update`;
  private exportUrl = `${this.apiBaseUrl}/api/carts/export`;
  private settlementPaymentUrl = `${this.apiBaseUrl}/api/carts/settlement-payment/add`;
  private updateSettlementPaymentUrl = `${this.apiBaseUrl}/api/carts/settlement-payment/update`;
  private deleteSettlementPaymentUrl = `${this.apiBaseUrl}/api/carts/settlement-payment/delete`;
  
  public cartList: WritableSignal<Cart[]> = signal<Cart[]>([]);
  public initCartList: WritableSignal<Cart[]> = signal<Cart[]>([]);
  /**
   * Summe in Cent wie im Backend (DIV-77, `toCents`: HALF_UP auf der kürzesten Dezimaldarstellung je Betrag), damit
   * weder Gleitkommafehler (0.1 + 0.2) noch Altbeträge mit mehr als zwei Nachkommastellen die Anzeige verfälschen.
   */
  public sum = computed(() => this.cartList().reduce((cents, c) => cents + toCents(+c.amount), 0) / 100 || 0);
  public count = computed(() => this.cartList().length);

  public cartUpdated = signal(0);

  /**
   * DIV-115: Der vollständige Serverstand der Liste wurde für den aktuellen Kontext (aktive Gruppe + Anmelde-Sitzung)
   * mindestens einmal erfolgreich geladen. Unterscheidet „tatsächlich leer“ (Empty State) von „nie geladen bzw. nach
   * einem Fehler verworfen“ (Fehlerzustand). Mutationen ändern es nicht.
   */
  public cartListConfirmed = signal(false);

  /** Kontext (Gruppe + Sitzung) der letzten Ladung; die Generation steigt bei jedem Wechsel, auch A→B→A (DIV-115) */
  private contextGeneration = 0;
  private contextGroupId: number | null = null;
  private contextSession: number | null = null;
  
  constructor(
    private http: HttpClient,
    private alertService: AlertService,
    private translate: TranslateService,
    private fileExportService: FileExportService,
    private groupService: GroupService
  ) {
    // jeden Kontextwechsel sofort erfassen, nicht erst beim nächsten Laden – sonst bliebe A→B→A ohne Ladung in B
    // unbemerkt (gleiches Muster wie ShoppinglistService)
    effect(() => {
      this.groupService.activeGroupId();
      this.groupService.session();
      untracked(() => this.syncContext());
    });
  }

  triggerUpdate() {
    this.cartUpdated.set(this.cartUpdated() + 1)
  }

  /**
   * Lädt die Einkäufe der Gruppe in beide Listen. Ohne Optionen wie bisher (Fehler leert beide Listen).
   * `options.silent`: bei einem Fehler bleibt der bisherige Stand (stilles Neuladen, DIV-74);
   * `options.isCurrent`: eine Antwort, für die es `false` liefert, wird verworfen (Gruppen-/Sitzungswechsel, überholte
   * Seitenladung). Unabhängig davon verwirft der Service jede Antwort aus einem früheren Kontext (DIV-115, auch A→B→A).
   *
   * `onComplete(ok)` meldet nur das HTTP-Ergebnis (Erfolg `true`, Fehler `false`), auch für stille und verworfene
   * Anfragen; ob die Daten übernommen wurden, zeigt `cartListConfirmed` (DIV-115).
   */
  getCartListByGroupId(group: Group, refresh?: boolean, onComplete?: (ok: boolean) => void, options: LoadOptions = {}): void {
    if (group.flag?.includes(INIT_VALUES.DEFAULT)) {
      this.cartList.set([]);
      this.initCartList.set([]);
      onComplete?.(true);
      return;
    };

    const inContext = this.captureContext();
    const isCurrent = () => inContext() && (options.isCurrent?.() ?? true);
    // ein nicht-stiller Ladevorgang ersetzt bzw. leert den Stand: bis zur Antwort gilt er nicht als bestätigt
    if (!options.silent) this.cartListConfirmed.set(false);
    this.http
      .get<Cart[]>(`${this.cartlistUrl}/${group.id}`)
      .subscribe({
        next: (result) => {
          if (isCurrent()) {
            this.cartList.set(result || []);
            this.initCartList.set(result || []);
            this.cartListConfirmed.set(true);
          }
          onComplete?.(true);
          if (refresh && isCurrent()) this.triggerUpdate();
        },
        error: (err) => {
          if (options.silent || !isCurrent()) {
            console.warn('Error fetching cartlist, keeping current state:', err);
            onComplete?.(false);
            return;
          }
          console.error('Error fetching cartlist:', err);
          this.cartList.set([]);
          this.initCartList.set([]);
          this.cartListConfirmed.set(false);
          onComplete?.(false);
        }
      });
  }

  /** Kontextwechsel (aktive Gruppe oder Anmelde-Sitzung) erkennen: neue Generation, Bestätigung verfällt (DIV-115). */
  private syncContext(): void {
    const groupId = this.groupService.activeGroupId();
    const session = this.groupService.session();
    if (groupId === this.contextGroupId && session === this.contextSession) return;
    this.contextGroupId = groupId;
    this.contextSession = session;
    this.contextGeneration++;
    this.cartListConfirmed.set(false);
  }

  /** Prüfung „noch derselbe Kontext wie beim Start?“ – eine spätere Rückkehr zur selben Gruppe zählt als neuer Kontext. */
  private captureContext(): () => boolean {
    this.syncContext();
    const generation = this.contextGeneration;
    return () => {
      this.syncContext();
      return generation === this.contextGeneration;
    };
  }

  /**
   * Ausgabe anlegen. Der State ändert sich wie bisher nur nach Erfolg, synchron im `next`.
   *
   * @returns true nach Erfolg, false bei jedem Fehler (das Promise wird nie zurückgewiesen); das Formular bleibt dann
   * mit den Eingaben offen (DIV-136). Den Hinweis zum Fehler zeigt der Service.
   */
  addCart(cart: Cart): Promise<boolean> {
    let resolve!: (saved: boolean) => void;
    const saved = new Promise<boolean>(r => resolve = r);
    this.http
      .post<Cart>(this.addCartUrl, cart)
      .subscribe({
        next: (result) => {
          const newCart: Cart = {
            id: result.id,
            title: result.title,
            description: result.description,
            amount: result.amount,
            datePurchased: result.datePurchased,
            groupId: result.groupId,
            userDto: result.userDto,
            categoryDto: result.categoryDto,
            deleted: result.deleted,
            recurrenceType: result.recurrenceType,
            hasActiveTemplate: result.hasActiveTemplate,
            nextExecutionDate: result.nextExecutionDate
          }

          this.cartList.update(carts => {
            const updatedCarts = [...carts, newCart];
            return updatedCarts.sort((a, b) => new Date(b.datePurchased).getTime() - new Date(a.datePurchased).getTime());
          });

          this.initCartList.update(carts => {
            const updatedCarts = [...carts, newCart];
            return updatedCarts.sort((a, b) => new Date(b.datePurchased).getTime() - new Date(a.datePurchased).getTime());
          });

          this.triggerUpdate();
          resolve(true);
        },
        error: (err) => {
          console.error('Error adding cart:', err);

          if (isDateInFuture(err)) {
            this.showDateInFutureAlert();
          } else if (isNotWithinMembership(err)) {
            const header = this.translate.instant("alerts.cart.invalid_membership.header");
            const message = this.translate.instant("alerts.cart.invalid_membership.message_new_edit");
            this.alertService.showErrorAlert(header, message);
          } else {
            this.alertService.showErrorAlert(
              this.translate.instant("alerts.cart.add_failed.header"),
              this.translate.instant("alerts.cart.add_failed.message")
            );
          }
          resolve(false);
        }
      });
    return saved;
  }

  /**
   * Ausgabe ändern. Der State ändert sich wie bisher nur nach Erfolg, synchron im `next`.
   *
   * @returns true nach Erfolg, false bei jedem Fehler (das Promise wird nie zurückgewiesen); das Formular bleibt dann
   * mit den Eingaben offen (DIV-136). Den Hinweis zum Fehler zeigt der Service.
   */
  updateCart(cart: Cart): Promise<boolean> {
    let resolve!: (saved: boolean) => void;
    const saved = new Promise<boolean>(r => resolve = r);
    this.http
      .put<Cart>(this.updateCartUrl, cart)
      .subscribe({
        next: (result) => {
          const updatedCart: Cart = {
            id: result.id,
            title: result.title,
            description: result.description,
            amount: result.amount,
            datePurchased: result.datePurchased,
            groupId: result.groupId,
            userDto: result.userDto,
            categoryDto: result.categoryDto,
            deleted: result.deleted,
            recurrenceType: result.recurrenceType,
            hasActiveTemplate: result.hasActiveTemplate,
            nextExecutionDate: result.nextExecutionDate,
            templateUpdateSelected: cart.templateUpdateSelected,
            templateId: result.templateId
          }

          this.cartList.update(carts => {
            const oldCart = carts.find(c => c.id === result.id);

            const recurrenceTypeChanged =
              oldCart && oldCart.recurrenceType !== result.recurrenceType;

            let updatedCarts = carts.map(c => {
              if (c.id === result.id) {
                // das geänderte Cart updaten
                return { ...c, ...updatedCart };
              }
              
              if ((recurrenceTypeChanged || updatedCart?.templateUpdateSelected) && result.hasTemplateChanged &&
                  c.templateId && c.templateId === oldCart?.templateId) {
                return { ...c, recurrenceType: RECURRENCE_TYPE.NONE, hasActiveTemplate: false};
              }

              return c;
            });

            return updatedCarts.sort(
              (a, b) => new Date(b.datePurchased).getTime() - new Date(a.datePurchased).getTime()
            );
          });

          this.initCartList.update(carts => {
            const oldCart = carts.find(c => c.id === result.id);

            const recurrenceTypeChanged =
              oldCart && oldCart.recurrenceType !== result.recurrenceType;

            let updatedCarts = carts.map(c => {
              if (c.id === result.id) {
                // das geänderte Cart updaten
                return { ...c, ...updatedCart };
              }

              if ((recurrenceTypeChanged || updatedCart?.templateUpdateSelected) && result.hasTemplateChanged && 
                  c.templateId && c.templateId === oldCart?.templateId) {
                return { ...c, recurrenceType: RECURRENCE_TYPE.NONE, hasActiveTemplate: false};
              }

              return c;
            });

            return updatedCarts.sort(
              (a, b) => new Date(b.datePurchased).getTime() - new Date(a.datePurchased).getTime()
            );
          });

          this.triggerUpdate();
          resolve(true);
        },
        error: (err) => {
          console.error('Error updating cart:', err);

          if (isDateInFuture(err)) {
            this.showDateInFutureAlert();
          } else if (isNotWithinMembership(err)) {
            const header = this.translate.instant("alerts.cart.invalid_membership.header");
            const message = this.translate.instant("alerts.cart.invalid_membership.message_new_edit");
            this.alertService.showErrorAlert(header, message);
          } else {
            this.alertService.showErrorAlert(
              this.translate.instant("alerts.cart.update_failed.header"),
              this.translate.instant("alerts.cart.update_failed.message")
            );
          }
          resolve(false);
        }
      });
    return saved;
  }

  deleteCart(cartId: number): void {
    this.http
      .delete<void>(`${this.deleteCartUrl}/${cartId}`)
      .subscribe({
        next: () => {
          this.cartList.update(carts => carts.filter(cart => 
            cart.id !== cartId
          ));

          this.initCartList.update(carts => carts.filter(cart => 
            cart.id !== cartId
          ));

          this.triggerUpdate();
        },
        error: (err) => {
          console.error('Error deleting cart:', err);
        }
      })
  }

  /**
   * Ausgleichszahlung bearbeiten (DIV-74): Betrag, Datum und (nur Zahler) Empfänger. Nach Erfolg ersetzt die Antwort beide
   * Einkäufe per Id in beiden Listen. Bei Fehler bleibt der State unverändert: Mitgliedschaftsfehler zeigen den bisherigen
   * Hinweis (M1) mit der betroffenen Partei aus `details.userId` (DIV-108; Fallback: Gegenpartei, DIV-110), 404 einen Hinweis „existiert nicht mehr“ plus
   * stilles Neuladen, sonst einen allgemeinen Alert.
   *
   * @param group Gruppe, zu der die Ausgleichszahlung gehört (für das Neuladen)
   * @param isCurrent false, sobald Gruppe oder Anmelde-Sitzung gewechselt haben: die Antwort wird dann verworfen
   * @param settlement Rolle des angemeldeten Nutzers und Zahler der bearbeiteten Ausgleichszahlung
   * @returns true, wenn das Sheet schließen soll (gespeichert, nicht mehr vorhanden oder überholt), false sonst; das
   * Promise wird nie zurückgewiesen
   */
  updateSettlementPayment(payment: SettlementPaymentDto, group: Group, isCurrent: () => boolean,
                          settlement: Pick<SettlementEditData, 'role' | 'payer'>): Promise<boolean> {
    return new Promise(resolve => {
      this.http
        .put<Cart[]>(this.updateSettlementPaymentUrl, payment)
        .subscribe({
          next: (result) => {
            if (!isCurrent()) {
              resolve(true);
              return;
            }
            const replace = (carts: Cart[]) => carts
              .map(cart => result.find(updated => updated.id === cart.id) ?? cart)
              .sort((a, b) => new Date(b.datePurchased).getTime() - new Date(a.datePurchased).getTime());
            this.cartList.update(replace);
            this.initCartList.update(replace);
            this.triggerUpdate();
            resolve(true);
          },
          error: (err) => {
            console.error('Error updating settlement payment:', err);
            if (!isCurrent()) {
              resolve(true);
              return;
            }
            if (err?.status === 404) {
              this.alertService.showErrorAlert(
                this.translate.instant('alerts.cart.settlement_not_found.header'),
                this.translate.instant('alerts.cart.settlement_not_found.message')
              );
              this.getCartListByGroupId(group, true, undefined, { silent: true, isCurrent });
              resolve(true);
              return;
            }
            if (isDateInFuture(err)) {
              this.showDateInFutureAlert();
            } else if (isNotWithinMembership(err)) {
              // Betroffene Partei per details.userId (DIV-108): zuerst der aktuelle Empfänger `payment.member` (der Zahler kann
              // ihn geändert haben), dann der Zahler. Ohne bekannte Id die Gegenpartei des angemeldeten Nutzers (DIV-110).
              // Der Zahler kommt roh aus dem Cart: ein gelöschter heißt dort `DELETED` und wird zum Label (DIV-109)
              const payer = { ...settlement.payer,
                userName: userDisplayName(settlement.payer.userName, this.translate.instant('global.user.deleted')) };
              const counterpart = settlement.role === 'payer' ? payment.member : payer;
              const userName = affectedPartyName(err, [payment.member, payer], counterpart);
              this.alertService.showErrorAlert(
                this.translate.instant('alerts.cart.invalid_membership.header'),
                this.translate.instant('alerts.cart.invalid_membership.message_settlementpayment', { userName })
              );
            } else {
              this.alertService.showErrorAlert(
                this.translate.instant('alerts.cart.settlement_update_failed.header'),
                this.translate.instant('alerts.cart.settlement_update_failed.message')
              );
            }
            resolve(false);
          }
        });
    });
  }

  /**
   * Ausgleichszahlung mit beiden Einkäufen löschen (DIV-74). Nach Erfolg verschwinden alle Einkäufe mit dieser
   * `settlementId` aus beiden Listen. 404: Die Ausgleichszahlung ist schon weg – kein Fehler-Alert, nur ein Hinweis und
   * stilles Neuladen der Liste. Andere Fehler lassen den State unverändert und zeigen einen Alert.
   *
   * @param group Gruppe, zu der die Ausgleichszahlung gehört (für das Neuladen)
   * @param isCurrent false, sobald Gruppe oder Anmelde-Sitzung gewechselt haben: die Antwort wird dann verworfen
   */
  deleteSettlementPayment(settlementId: number, group: Group, isCurrent: () => boolean): void {
    this.http
      .delete<void>(`${this.deleteSettlementPaymentUrl}/${settlementId}`)
      .subscribe({
        next: () => {
          if (!isCurrent()) return;
          this.cartList.update(carts => carts.filter(cart => cart.settlementId !== settlementId));
          this.initCartList.update(carts => carts.filter(cart => cart.settlementId !== settlementId));
          this.triggerUpdate();
        },
        error: (err) => {
          console.error('Error deleting settlement payment:', err);
          if (!isCurrent()) return;
          if (err?.status === 404) {
            this.alertService.showToast(this.translate.instant('alerts.cart.settlement_already_deleted'));
            this.getCartListByGroupId(group, true, undefined, { silent: true, isCurrent });
            return;
          }
          this.alertService.showErrorAlert(
            this.translate.instant('alerts.cart.settlement_delete_failed.header'),
            this.translate.instant('alerts.cart.settlement_delete_failed.message')
          );
        }
      });
  }

  /**
   * Ausgleichszahlung speichern (DIV-70). Der State ändert sich wie bisher nur nach Erfolg, synchron im `next`.
   *
   * @param self angemeldeter Nutzer: bei einer gesendeten Zahlung der implizite Zahler (`payment.payer` fehlt), damit ein
   * Mitgliedschaftsfehler mit `details.userId` des Zahlers dessen Namen findet (DIV-108)
   * @returns true nach Erfolg, false bei jedem Fehler (das Promise wird nie zurückgewiesen); das Sheet bleibt dann mit
   * den Eingaben offen.
   */
  addSettlementPayment(payment: SettlementPaymentDto, self: UserDto): Promise<boolean> {
    return new Promise(resolve => {
      this.http
        .post<Cart[]>(this.settlementPaymentUrl, payment)
        .subscribe({
          next: (result) => {
            this.cartList.update(carts => {
              const updatedCarts = [...carts, ...result];
              return updatedCarts.sort((a, b) => new Date(b.datePurchased).getTime() - new Date(a.datePurchased).getTime());
            });

            this.initCartList.update(carts => {
              const updatedCarts = [...carts, ...result];
              return updatedCarts.sort((a, b) => new Date(b.datePurchased).getTime() - new Date(a.datePurchased).getTime());
            });

            this.triggerUpdate();
            resolve(true);
          },
          error: (err) => {
            console.error("Error adding settlement payment:", err);

            if (isDateInFuture(err)) {
              this.showDateInFutureAlert();
            } else if (isNotWithinMembership(err)) {
              this.alertService.showErrorAlert(
                this.translate.instant("alerts.cart.invalid_membership.header"),
                this.translate.instant("alerts.cart.invalid_membership.message_settlementpayment", {
                  userName: affectedPartyName(err, [payment.payer, payment.member, self], payment.payer ?? payment.member)
                })
              )
            } else {
              this.alertService.showErrorAlert(
                this.translate.instant("alerts.cart.settlement_failed.header"),
                this.translate.instant("alerts.cart.settlement_failed.message")
              )
            }
            resolve(false);
          }
        })
    });
  }

  /**
   * Kaufdatum in der Zukunft (DIV-136, M12): Die Formulare begrenzen auf den UTC-Tag der Geräteuhr; der Fall tritt daher
   * bei abweichender Geräteuhr oder beim Bearbeiten eines Bestandseintrags mit Zukunftsdatum auf.
   */
  private showDateInFutureAlert(): void {
    this.alertService.showErrorAlert(
      this.translate.instant('alerts.cart.date_in_future.header'),
      this.translate.instant('alerts.cart.date_in_future.message')
    );
  }

  /**
   * Ausgabenexport (DIV-68): lädt die Datei, speichert sie in „Dokumente“ und öffnet sie. Reiner Lesevorgang, ändert
   * keinen Signal-State. Fehler (HTTP oder Speichern) zeigen einen Alert.
   *
   * @returns true, wenn die Datei gespeichert wurde (auch wenn sie nicht geöffnet werden konnte)
   */
  async exportCarts(options: ExportOptions, group: Group): Promise<boolean> {
    if (options.scope === 'GROUP' && group.flag?.includes(INIT_VALUES.DEFAULT)) {
      return false;
    }
    const params: Record<string, string> = { format: options.format };
    if (options.scope === 'GROUP') {
      params['groupId'] = String(group.id);
    }
    const fileName = exportFileName(options, group.name, {
      prefix: this.translate.instant('domains.spendings.title'),
      allGroups: this.translate.instant('domains.spendings.export.filename_all_groups'),
    }, new Date());

    try {
      const blob = await firstValueFrom(this.http.get(this.exportUrl, { params, responseType: 'blob' }));
      const result = await this.fileExportService.saveAndOpen(blob, fileName, exportMimeType(options.format));
      this.alertService.showToast(this.translate.instant(result === 'opened'
        ? 'domains.spendings.toast.message'
        : 'domains.spendings.export.toast_saved_not_opened'));
      return true;
    } catch (err) {
      console.error('Error exporting carts:', err);
      this.alertService.showErrorAlert(
        this.translate.instant('alerts.export.header'),
        this.translate.instant('alerts.export.message'));
      return false;
    }
  }
}

/** Kaufdatum nach dem heutigen UTC-Tag des Servers, nur am Fehlercode erkannt (Vertrag M12, DIV-136). */
function isDateInFuture(err: unknown): boolean {
  return apiErrorCode(err) === API_ERROR_CODES.DATE_PURCHASED_IN_FUTURE;
}

/** Mitgliedschafts-Fehler des Backends, nur am Fehlercode erkannt (Vertrag M1, DIV-108). */
function isNotWithinMembership(err: unknown): boolean {
  return apiErrorCode(err) === API_ERROR_CODES.DATE_NOT_WITHIN_MEMBERSHIP;
}

/**
 * Name der Partei, die `details.userId` des Mitgliedschaftsfehlers nennt (DIV-108), gesucht in `parties` (erste passende
 * gewinnt); ohne bzw. mit unbekannter Id der Name von `fallback`.
 */
function affectedPartyName(err: unknown, parties: (UserDto | undefined)[], fallback: UserDto): string {
  const userId = apiErrorUserId(err);
  const affected = userId === null ? undefined : parties.find(party => party?.id === userId);
  return (affected ?? fallback).userName;
}
