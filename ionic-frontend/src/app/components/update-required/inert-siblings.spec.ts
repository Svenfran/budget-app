import { shieldSiblings } from './inert-siblings';

describe('shieldSiblings (DIV-153)', () => {
  let root: HTMLElement;
  let keep: HTMLElement;
  let menu: HTMLElement;
  let outlet: HTMLElement;

  beforeEach(() => {
    root = document.createElement('div');
    menu = root.appendChild(document.createElement('nav'));
    outlet = root.appendChild(document.createElement('main'));
    keep = root.appendChild(document.createElement('section'));
    document.body.appendChild(root);
  });

  afterEach(() => root.remove());

  /** MutationObserver meldet asynchron (Microtask). */
  const observed = () => new Promise<void>(resolve => setTimeout(resolve));

  it('macht alle Kinder außer dem Pflichtscreen inert', () => {
    shieldSiblings(root, keep);

    expect(menu.hasAttribute('inert')).toBeTrue();
    expect(outlet.hasAttribute('inert')).toBeTrue();
    expect(keep.hasAttribute('inert')).toBeFalse();
  });

  it('markiert während der Sperre angehängte Elemente (z. B. ein neues Alert) ebenfalls', async () => {
    shieldSiblings(root, keep);
    const alert = root.appendChild(document.createElement('ion-alert'));
    await observed();

    expect(alert.hasAttribute('inert')).toBeTrue();
  });

  it('setzt inert erneut, wenn es während der Sperre entfernt wird (Ionic nach der Overlay-Animation)', async () => {
    shieldSiblings(root, keep);
    const alert = root.appendChild(document.createElement('ion-alert'));
    await observed();

    alert.removeAttribute('inert');
    menu.removeAttribute('inert');
    await observed();

    expect(alert.hasAttribute('inert')).toBeTrue();
    expect(menu.hasAttribute('inert')).toBeTrue();
  });

  it('Inhalte, die nachträglich im Pflichtscreen erscheinen, bleiben erreichbar (Codex-Review F-002)', async () => {
    shieldSiblings(root, keep);
    const wrapper = keep.appendChild(document.createElement('div'));
    const hint = wrapper.appendChild(document.createElement('p'));
    await observed();

    expect(wrapper.hasAttribute('inert')).toBeFalse();
    expect(hint.hasAttribute('inert')).toBeFalse();
  });

  it('Aufheben entfernt nur selbst gesetztes inert und beobachtet nicht weiter', async () => {
    outlet.setAttribute('inert', '');
    const shield = shieldSiblings(root, keep);

    shield.release();
    const later = root.appendChild(document.createElement('ion-toast'));
    await observed();

    expect(menu.hasAttribute('inert')).toBeFalse();
    expect(outlet.hasAttribute('inert')).withContext('vorher schon inert').toBeTrue();
    expect(later.hasAttribute('inert')).toBeFalse();
  });

  it('ein inertes Element lässt sich nicht fokussieren', () => {
    const button = menu.appendChild(document.createElement('button'));
    shieldSiblings(root, keep);

    button.focus();

    expect(document.activeElement).not.toBe(button);
  });
});
