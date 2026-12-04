import { ComponentFixture } from '@angular/core/testing';
import { TranslateService } from '@ngx-translate/core';
import { ionicReady } from './ionic-ready';

/**
 * Prüfungen des zweizeiligen Tab-Headers (DIV-79/116/117) – Übersicht, Ausgaben und Einkaufslisten teilen Markup und
 * Styling (`.page-title*` in global.scss), deshalb prüfen alle drei Page-Specs mit denselben Helfern.
 */

/**
 * Echte deutsche Header-Texte statt Übersetzungsschlüsseln: Layoutmessungen sollen mit der Titellänge der App laufen,
 * und das `aria-label` wird interpoliert. `page` ist der Schlüssel unter `domains` (`overview`, `spendings`,
 * `shoppinglists`). Vor `fixture.detectChanges()` bzw. {@link renderPageAt} aufrufen.
 */
export function useHeaderTranslations(translate: TranslateService, page: string, title: string): void {
  translate.setTranslation('de', {
    global: { change_group: 'Gruppe wechseln, aktuell: {{name}}' },
    domains: { [page]: { title } },
  }, true);
  translate.use('de');
}

/** Der Titel-Button (Seitentitel + Gruppen-Chip), der die Gruppenauswahl öffnet. */
export function pageTitleButton(root: HTMLElement): HTMLButtonElement {
  return root.querySelector('ion-title button.page-title') as HTMLButtonElement;
}

/**
 * Aufbau und Zugänglichkeit: echter Button, Titel, voller Gruppenname im DOM (Kürzung nur per CSS), exaktes
 * `aria-label` (Seite + Wechselhinweis), `aria-haspopup`, dekoratives Gruppen-Icon (DIV-127; `groupIcon` optional, sonst
 * nur dekorativ geprüft) und dekorativer Chevron – beide über eigene Klassen, nicht über die Reihenfolge.
 */
export function expectPageTitleButton(
  root: HTMLElement,
  expected: { title: string; groupName: string; ariaLabel: string; groupIcon?: 'people-outline' | 'person-outline' },
): void {
  const button = pageTitleButton(root);
  expect(button).withContext('Titel-Button').toBeTruthy();
  expect(button.type).toBe('button');
  expect(button.querySelector('.page-title__text')!.textContent!.trim()).toBe(expected.title);
  expect(button.querySelector('.page-title__group-name')!.textContent!.trim()).toBe(expected.groupName);
  expect(button.getAttribute('aria-haspopup')).toBe('dialog');
  expect(button.getAttribute('aria-label')).toBe(expected.ariaLabel);
  const icon = button.querySelector('.page-title__group .page-title__group-icon') as HTMLIonIconElement | null;
  expect(icon).withContext('Gruppen-Icon').toBeTruthy();
  if (expected.groupIcon) expect(icon!.name).withContext('Gruppen-Icon').toBe(expected.groupIcon);
  expect(icon!.getAttribute('aria-hidden')).toBe('true');
  const chevron = button.querySelector('.page-title__group .page-title__chevron')!;
  expect(chevron.getAttribute('name')).toBe('chevron-down-outline');
  expect(chevron.getAttribute('aria-hidden')).toBe('true');
}

const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));

/**
 * Rendert die Seite in fester Größe für Layoutmessungen (Muster aus ionic-frontend/CLAUDE.md → Layout tests). Der
 * Menübutton wird sichtbar gemacht: in der Fixture fehlt das Seitenmenü `m1` aus app.component.html, und Ionic blendet
 * `ion-menu-button` ohne Menü aus (`autoHide`) – der Titel hätte im Test sonst mehr Platz als in der App.
 */
export async function renderPageAt(fixture: ComponentFixture<unknown>, width: number, height: number): Promise<void> {
  const root = fixture.nativeElement as HTMLElement;
  root.classList.add('ion-page');
  root.style.cssText = `position: fixed; top: 0; left: 0; width: ${width}px; height: ${height}px;`;
  fixture.detectChanges();
  await ionicReady(root);
  const menuButton = root.querySelector('ion-menu-button') as HTMLIonMenuButtonElement;
  menuButton.autoHide = false;
  await ionicReady(root);
  await nextFrame();
  await nextFrame();
}

const hits = (element: Element, x: number, y: number) => element.contains(document.elementFromPoint(x, y));
const center = (box: DOMRect): [number, number] => [box.left + box.width / 2, box.top + box.height / 2];

/**
 * Layout des Headers nach {@link renderPageAt}: Titel-Button ≥ 44px hoch und an beiden Rändern treffbar, nicht höher
 * als die Toolbar, Toolbar nicht höher als ihre Standardhöhe (`--min-height` von ion-toolbar, Innenabstände sind
 * dort enthalten) – der zweizeilige Titel mit Chip vergrößert den Header also nicht; Chip innerhalb der Button-Box
 * (der Wrapper von ion-title schneidet ab); Menübutton links und `actions` Aktionen rechts sichtbar, treffbar, im
 * Bild und ohne Überlappung mit dem Titel-Button.
 */
export function expectPageTitleLayout(root: HTMLElement, expected: { actions: number }): void {
  const page = root.getBoundingClientRect();
  const button = pageTitleButton(root);
  const box = button.getBoundingClientRect();
  const toolbarElement = root.querySelector('ion-header ion-toolbar')!;
  const toolbar = toolbarElement.getBoundingClientRect();
  const toolbarMinHeight = parseFloat(getComputedStyle(toolbarElement).getPropertyValue('--min-height'));
  const x = box.left + Math.min(box.width / 2, 20);
  expect(box.height).withContext('Tippfläche').toBeGreaterThanOrEqual(44);
  expect(box.height).withContext('nicht höher als die Toolbar').toBeLessThanOrEqual(toolbar.height);
  expect(toolbarMinHeight).withContext('Standardhöhe der Toolbar lesbar').toBeGreaterThan(0);
  expect(toolbar.height).withContext('Toolbar bleibt in ihrer Standardhöhe').toBeLessThanOrEqual(toolbarMinHeight + 0.5);
  expect(hits(button, x, box.top + 2)).withContext('oberer Rand').toBeTrue();
  expect(hits(button, x, box.bottom - 2)).withContext('unterer Rand').toBeTrue();

  const chip = button.querySelector('.page-title__group')!.getBoundingClientRect();
  expect(chip.top).withContext('Chip oben in der Button-Box').toBeGreaterThanOrEqual(box.top);
  expect(chip.bottom).withContext('Chip unten in der Button-Box').toBeLessThanOrEqual(box.bottom);
  expect(chip.right).withContext('Chip rechts in der Button-Box').toBeLessThanOrEqual(box.right);

  const menu = root.querySelector('ion-buttons[slot="start"] ion-menu-button')!;
  const menuBox = menu.getBoundingClientRect();
  expect(menuBox.width).withContext('Menübutton sichtbar').toBeGreaterThan(0);
  expect(hits(menu, ...center(menuBox))).withContext('Menübutton treffbar').toBeTrue();
  expect(box.left).withContext('Titel rechts vom Menübutton').toBeGreaterThanOrEqual(menuBox.right);

  const actions = Array.from(root.querySelectorAll('ion-buttons[slot="primary"] > ion-button'))
    .filter(action => action.getBoundingClientRect().width > 0);
  expect(actions.length).withContext('sichtbare Aktionen rechts').toBe(expected.actions);
  actions.forEach((action, index) => {
    const actionBox = action.getBoundingClientRect();
    expect(actionBox.left).withContext(`Aktion ${index} links im Bild`).toBeGreaterThanOrEqual(page.left);
    expect(actionBox.right).withContext(`Aktion ${index} rechts im Bild`).toBeLessThanOrEqual(page.right);
    expect(hits(action, ...center(actionBox))).withContext(`Aktion ${index} treffbar`).toBeTrue();
    expect(box.right).withContext(`Titel links von Aktion ${index}`).toBeLessThanOrEqual(actionBox.left);
  });
}

/**
 * Langer Gruppenname: per CSS-Ellipsis gekürzt (Überlauf und berechnete Styles), im DOM vollständig; Gruppen-Icon und
 * Chevron bleiben neben dem gekürzten Namen sichtbar und in der Button-Box, Reihenfolge Icon → Name → Chevron.
 */
export function expectGroupNameEllipsis(root: HTMLElement, groupName: string): void {
  const button = pageTitleButton(root);
  const name = button.querySelector('.page-title__group-name') as HTMLElement;
  expect(name.textContent!.trim()).toBe(groupName);
  expect(name.scrollWidth).withContext('Name läuft über').toBeGreaterThan(name.clientWidth);
  const style = getComputedStyle(name);
  expect(style.textOverflow).toBe('ellipsis');
  expect(style.overflow).toBe('hidden');
  expect(style.whiteSpace).toBe('nowrap');
  const box = button.getBoundingClientRect();
  const icon = button.querySelector('.page-title__group-icon')!.getBoundingClientRect();
  const chevron = button.querySelector('.page-title__chevron')!.getBoundingClientRect();
  const nameBox = name.getBoundingClientRect();
  expect(icon.width).withContext('Gruppen-Icon sichtbar').toBeGreaterThan(0);
  expect(icon.left).withContext('Gruppen-Icon in der Button-Box').toBeGreaterThanOrEqual(box.left);
  expect(chevron.width).withContext('Chevron sichtbar').toBeGreaterThan(0);
  expect(chevron.right).withContext('Chevron in der Button-Box').toBeLessThanOrEqual(box.right);
  expect(icon.right).withContext('Icon vor dem Namen').toBeLessThanOrEqual(nameBox.left + 0.5);
  expect(nameBox.right).withContext('Chevron nach dem Namen').toBeLessThanOrEqual(chevron.left + 0.5);
}
