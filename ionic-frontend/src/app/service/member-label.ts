import { GroupMembers } from 'src/app/groupmembers/model/groupmembers-dto';
import { UserDto } from 'src/app/model/user-dto';

/**
 * Unterscheidbare Personennamen (DIV-124): Anzeigenamen sind nicht eindeutig, daher bekommen gleichnamige Personen den
 * Zusatz „ (#<userId>)“. Dieselbe Regel und dieselbe Testmatrix hat das Backend für den Export
 * (`spring-backend/.../helper/export/ExportUserNames.java`) – Änderungen immer auf beiden Seiten.
 *
 * 1. Kommt eine ID mehrfach vor, gilt der erste Eintrag. Aufrufer übergeben die aktuellste Quelle zuerst: den
 *    angemeldeten Nutzer (Name aus dem Profil), dann die Mitgliederliste der angezeigten Gruppe (`membersOfGroup`),
 *    dann Parteien bzw. Ersteller aus Settlement, Salden oder Carts.
 * 2. Schlüssel eines Namens: Leerraum am Rand nach `NAME_WHITESPACE` entfernt, dann ohne Locale klein geschrieben.
 *    Leerraum innerhalb des Namens zählt mit.
 * 3. Haben mindestens zwei IDs denselben Schlüssel, bekommen alle den Zusatz, sonst bleibt der Name unverändert.
 * 4. Haben danach noch mindestens zwei IDs denselben Label-Schlüssel (ein Name sieht selbst wie ein Label aus, z. B.
 *    „Anna (#17)“), bekommen alle Beteiligten ein weiteres „ (#<userId>)“, bis alle Labels eindeutig sind.
 */

/** Label einer Person: `name` darf per CSS gekürzt werden, `suffix` („ (#17)“ oder leer) muss sichtbar bleiben. */
export interface MemberLabel {
  name: string;
  suffix: string;
}

/** Person mit ID und (rohem) Namen, z. B. `UserDto` oder eine Settlement-Partei. */
export interface NamedUser {
  id: number;
  userName: string;
}

/**
 * Leerraum am Rand als feste, ausgeschriebene Zeichenmenge – identisch zu `ExportUserNames.WHITESPACE_CLASS` im Backend.
 * Bewusst nicht `String.prototype.trim()`: die Menge ist auf beiden Seiten ausgeschrieben, U+0085 (NEL) gehört nicht dazu.
 */
export const NAME_WHITESPACE =
  '[\\u0009-\\u000D\\u0020\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF]';
const EDGE_WHITESPACE = new RegExp(`^${NAME_WHITESPACE}+|${NAME_WHITESPACE}+$`, 'g');

/** Kollisionsschlüssel (Schritt 2); `toLowerCase()` ohne Locale, damit Geräte- und App-Sprache nichts ändern. */
export function nameKey(name: string | null | undefined): string {
  return (name ?? '').replace(EDGE_WHITESPACE, '').toLowerCase();
}

/**
 * Labels je User-ID. `display` bildet den rohen Namen auf den Anzeigenamen ab (z. B. `userDisplayName`: gelöschte
 * Nutzer → übersetztes Label, Marker „REMOVED“ entfernt); verglichen wird der Anzeigename.
 */
export function memberLabels(people: ReadonlyArray<NamedUser>,
                             display: (userName: string) => string = name => name): Map<number, MemberLabel> {
  const names = new Map<number, string>();
  for (const person of people) {
    if (!names.has(person.id)) names.set(person.id, display(person.userName ?? ''));
  }

  const byKey = groupByKey(names);
  const labels = new Map<number, MemberLabel>();
  names.forEach((name, id) => labels.set(id, { name, suffix: byKey.get(nameKey(name))!.length > 1 ? suffixFor(id) : '' }));

  let collisions = collidingIds(labels);
  while (collisions.length > 0) {
    for (const id of collisions) {
      const label = labels.get(id)!;
      labels.set(id, { name: label.name, suffix: label.suffix + suffixFor(id) });
    }
    collisions = collidingIds(labels);
  }
  return labels;
}

/** Label als ein Text (Select-Optionen, Dialogparameter). */
export function labelText(label: MemberLabel): string {
  return label.name + label.suffix;
}

/** Label einer Person als Text; ohne Eintrag in `labels` der Anzeigename ohne Zusatz. */
export function labelTextFor(labels: Map<number, MemberLabel>, user: NamedUser,
                             display: (userName: string) => string = name => name): string {
  const label = labels.get(user.id);
  return label ? labelText(label) : display(user.userName ?? '');
}

/**
 * Owner und Mitglieder aus der Mitgliederliste – nur, wenn sie zur Gruppe `groupId` gehört (F-010: der globale
 * State enthält die zuletzt geladene Liste, nach einem Gruppenwechsel ggf. die einer anderen Gruppe), sonst leer.
 */
export function membersOfGroup(groupMembers: GroupMembers, groupId: number): UserDto[] {
  if (groupMembers.id !== groupId) return [];
  return [{ id: groupMembers.ownerId, userName: groupMembers.ownerName }, ...groupMembers.members];
}

function suffixFor(id: number): string {
  return ` (#${id})`;
}

function groupByKey(names: Map<number, string>): Map<string, number[]> {
  const byKey = new Map<string, number[]>();
  names.forEach((name, id) => {
    const key = nameKey(name);
    byKey.set(key, [...(byKey.get(key) ?? []), id]);
  });
  return byKey;
}

function collidingIds(labels: Map<number, MemberLabel>): number[] {
  const texts = new Map<number, string>();
  labels.forEach((label, id) => texts.set(id, labelText(label)));
  const colliding: number[] = [];
  groupByKey(texts).forEach(ids => {
    if (ids.length > 1) colliding.push(...ids);
  });
  return colliding;
}
