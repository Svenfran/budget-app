/** Aufheben der Abschirmung: Beobachtung beenden, nur selbst gesetztes `inert` entfernen. */
export interface InertShield {
  release(): void;
}

/**
 * Direkte Kindelemente über den nativen DOM-Getter: Stencil überschreibt `children` bei hydrierten Ionic-Komponenten wie
 * `ion-app` (Slot-Polyfill) und liefert dann nur Slot-Inhalte – hier eine leere Liste.
 */
function nativeChildren(root: Element): Element[] {
  const getter = Object.getOwnPropertyDescriptor(Element.prototype, 'children')!.get!;
  return Array.from(getter.call(root) as HTMLCollection);
}

/**
 * Macht alles unter `root` außer `keep` unerreichbar (DIV-153, Codex-Review 3 F-002): `inert` auf jedes direkte Kind
 * von `root` – bei `ion-app` sind das Menü, Router-Outlet und alle präsentierten Ionic-Overlays (Alert, Modal, Toast …).
 * Ein MutationObserver markiert währenddessen neu angehängte Elemente sofort ebenfalls und setzt `inert` erneut, wenn
 * es jemand entfernt (Ionic tut das am Ende jeder Overlay-Präsentation). `inert` sperrt Tippen, Fokus und Screenreader;
 * schon vor der Abschirmung gesetztes `inert` bleibt beim Aufheben unangetastet.
 */
export function shieldSiblings(root: Element, keep: Element): InertShield {
  const marked = new Set<Element>();
  const mark = (el: Element) => {
    if (el === keep || el.hasAttribute('inert')) return;
    el.setAttribute('inert', '');
    marked.add(el);
  };
  nativeChildren(root).forEach(mark);
  const observer = new MutationObserver(records => records.forEach(record => {
    if (record.type === 'childList') {
      // nur neue direkte Kinder (Overlays); Inhalte, die im Pflichtscreen selbst erscheinen, bleiben erreichbar
      if (record.target === root) record.addedNodes.forEach(node => { if (node instanceof Element) mark(node); });
    } else if (record.target instanceof Element && record.target.parentElement === root) {
      // Ionic entfernt `inert` nach der Einblend-Animation eines Overlays wieder: erneut setzen
      mark(record.target);
    }
  }));
  observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['inert'] });
  return {
    release() {
      observer.disconnect();
      marked.forEach(el => el.removeAttribute('inert'));
      marked.clear();
    },
  };
}
