import { signal } from '@angular/core';
import { ModalController } from '@ionic/angular';
import type { GroupService } from 'src/app/service/group.service';
import type { MembersSheetView } from './members-sheet.component';

/** Laufende Nummer der Öffnungsversuche; `openToken` ist der gerade offene bzw. sich öffnende Versuch (Sperre). */
let openSeq = 0;
let openToken: number | null = null;

/**
 * „Personen einladen“ aus dem Empty State einer Tab-Seite: öffnet das Mitglieder-Sheet direkt in der Einladungsansicht
 * (Einstieg `invite`) – ohne Navigation zur Gruppenübersicht; nach dem Schließen bleibt der Nutzer auf seiner Seite.
 * Abruf bzw. Erstellen des Codes übernimmt das Sheet wie in der Mitgliederverwaltung (erst nach dem Öffnen). Weist nie
 * zurück.
 * - Das Sheet wird erst beim Tipp nachgeladen (`import()`), damit es nicht in den Bundles der Tab-Seiten landet.
 * - `isCurrent`: Kontext des Aufrufers (beim Tipp erzeugt, z. B. gleiche Sitzung und aktive Gruppe). Ist er nach dem
 *   Nachladen oder `create()` ungültig, öffnet nichts.
 * - Sperre wie `openGroupJoinSheet`: Solange ein so geöffnetes Sheet offen ist oder sich öffnet, bleibt ein weiterer
 *   Aufruf (Doppeltipp) ohne Wirkung.
 */
export async function openInviteSheet(
  modalCtrl: ModalController, group: { id: number; name: string }, isCurrent: () => boolean,
): Promise<void> {
  if (openToken !== null) return;
  const token = ++openSeq;
  openToken = token;
  const release = () => {
    if (openToken === token) openToken = null;
  };
  let modal: HTMLIonModalElement | undefined;
  let presented = false;
  try {
    const { membersSheetModalOptions } = await import('./members-sheet-options');
    if (!isCurrent()) return;
    modal = await modalCtrl.create(membersSheetModalOptions({
      groupId: group.id,
      groupName: group.name,
      saving: signal(false),
      view: signal<MembersSheetView>('invite'),
      entry: 'invite',
    }));
    if (!isCurrent()) {
      modal.remove();
      return;
    }
    modal.onDidDismiss().then(release, release);
    await modal.present();
    presented = true;
  } catch (err) {
    console.error('Einladungs-Sheet konnte nicht geöffnet werden:', err);
    if (!presented) modal?.remove();
  } finally {
    if (!presented) release();
  }
}

/**
 * Sekundäraktion „Personen einladen“ der Tab-Empty-States: Einladungsansicht für die aktive Gruppe, nur solange der Nutzer
 * dort einladen darf (`canInviteToActiveGroup`). Das Sheet öffnet nur, wenn Sitzung und aktive Gruppe seit dem Tipp
 * gleich geblieben sind.
 */
export function openInviteSheetForActiveGroup(
  modalCtrl: ModalController,
  groupService: Pick<GroupService, 'activeGroup' | 'activeGroupId' | 'canInviteToActiveGroup' | 'sessionGuard'>,
): Promise<void> {
  if (!groupService.canInviteToActiveGroup()) return Promise.resolve();
  const group = groupService.activeGroup();
  const sameSession = groupService.sessionGuard();
  return openInviteSheet(modalCtrl, group, () => sameSession() && groupService.activeGroupId() === group.id);
}
