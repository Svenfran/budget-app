import { KeyboardOffset, offsetMinusViewportShift, visibleAreaInsets } from './keyboard-offset';

describe('KeyboardOffset', () => {
  const VIEWPORT = 800;
  const WIDTH = 400;
  const KEYBOARD = 300;
  let offset: KeyboardOffset;

  beforeEach(() => offset = new KeyboardOffset(VIEWPORT, WIDTH));

  it('verschiebt beim ersten Öffnen erst nach dem Einblenden (Geräteverhalten noch unbekannt)', () => {
    expect(offset.willShow(KEYBOARD)).toBeNull();
  });

  it('liefert die Tastaturhöhe, wenn die WebView nicht verkleinert wurde (Edge-to-Edge, Android 15+)', () => {
    expect(offset.didShow(KEYBOARD, VIEWPORT)).toBe(KEYBOARD);
  });

  it('liefert 0, wenn die WebView um die Tastatur verkleinert wurde (adjustResize, Android ≤ 14)', () => {
    expect(offset.didShow(KEYBOARD, VIEWPORT - KEYBOARD)).toBe(0);
  });

  it('liefert 0 auch dann, wenn die WebView nur um die Tastatur ohne Navigationsleiste schrumpft', () => {
    const navigationBar = 48;

    expect(offset.didShow(KEYBOARD, VIEWPORT - (KEYBOARD - navigationBar))).toBe(0);
  });

  it('verschiebt ab dem zweiten Öffnen sofort, wenn das Gerät nicht verkleinert', () => {
    offset.didShow(KEYBOARD, VIEWPORT);
    offset.didHide(VIEWPORT);

    expect(offset.willShow(KEYBOARD)).toBe(KEYBOARD);
  });

  it('verschiebt ab dem zweiten Öffnen nicht, wenn das Gerät verkleinert', () => {
    offset.didShow(KEYBOARD, VIEWPORT - KEYBOARD);
    offset.didHide(VIEWPORT);

    expect(offset.willShow(KEYBOARD)).toBe(0);
  });

  it('misst bei jedem Einblenden neu; willShow nutzt das zuletzt gemessene Verhalten', () => {
    offset.didShow(KEYBOARD, VIEWPORT);
    offset.didHide(VIEWPORT);

    expect(offset.willShow(KEYBOARD)).toBe(KEYBOARD);
    expect(offset.didShow(KEYBOARD, VIEWPORT - KEYBOARD)).toBe(0);
  });

  it('WebView wird erst nach didShow verkleinert (z. B. Querformat): die folgende Größenänderung setzt den Offset auf 0', () => {
    expect(offset.didShow(KEYBOARD, VIEWPORT)).toBe(KEYBOARD);

    expect(offset.viewportResized(WIDTH, VIEWPORT - KEYBOARD)).toBe(0);
    offset.willHide();
    offset.didHide(VIEWPORT);
    expect(offset.willShow(KEYBOARD)).toBe(0);
  });

  it('Größenänderungen bei geschlossener oder sich schließender Tastatur setzen keinen Offset', () => {
    expect(offset.viewportResized(WIDTH, VIEWPORT - 50)).toBeNull();
    offset.didShow(KEYBOARD, VIEWPORT - KEYBOARD);
    offset.willHide();

    expect(offset.viewportResized(WIDTH, VIEWPORT - KEYBOARD / 2)).toBeNull();
  });

  it('misst ohne Tastaturhöhe nicht und liefert 0', () => {
    expect(offset.didShow(0, VIEWPORT)).toBe(0);
    expect(offset.willShow(KEYBOARD)).toBeNull();
  });

  // Codex-Review 4 zu DIV-2, F-001: Start im Querformat, Drehung vor dem ersten Öffnen
  describe('Drehung', () => {
    const LANDSCAPE = { width: 800, height: 400 };
    const PORTRAIT = { width: 400, height: 800 };

    beforeEach(() => offset = new KeyboardOffset(LANDSCAPE.height, LANDSCAPE.width));

    it('Drehung vor dem ersten Öffnen: verkleinerte WebView wird erkannt, kein Offset, auch beim nächsten Öffnen', () => {
      offset.viewportResized(PORTRAIT.width, PORTRAIT.height);

      expect(offset.didShow(KEYBOARD, PORTRAIT.height - KEYBOARD)).toBe(0);
      offset.didHide(PORTRAIT.height);
      expect(offset.willShow(KEYBOARD)).toBe(0);
    });

    it('Drehung vor dem ersten Öffnen ohne Verkleinerung (Edge-to-Edge): Offset = Tastaturhöhe', () => {
      offset.viewportResized(PORTRAIT.width, PORTRAIT.height);

      expect(offset.didShow(KEYBOARD, PORTRAIT.height)).toBe(KEYBOARD);
    });

    it('eine reine Höhenänderung (Tastatur, gleiche Breite) vor willShow ändert die Höhe ohne Tastatur nicht', () => {
      offset.viewportResized(LANDSCAPE.width, LANDSCAPE.height - 200);

      expect(offset.didShow(200, LANDSCAPE.height - 200)).toBe(0);
    });

    it('Drehung beim ersten Öffnen: keine Einordnung und kein Offset, beim nächsten Öffnen mit neuer Höhe gemessen', () => {
      offset.willShow(KEYBOARD);
      offset.viewportResized(PORTRAIT.width, PORTRAIT.height - KEYBOARD);

      expect(offset.didShow(KEYBOARD, PORTRAIT.height - KEYBOARD)).toBe(0);
      offset.didHide(PORTRAIT.height);
      expect(offset.willShow(KEYBOARD)).toBeNull();
      expect(offset.didShow(KEYBOARD, PORTRAIT.height)).toBe(KEYBOARD);
    });

    it('Drehung bei offener Tastatur nach bereits gemessenem Verhalten: nach dem Schließen wird neu gemessen', () => {
      offset.didShow(KEYBOARD, LANDSCAPE.height - KEYBOARD);
      offset.viewportResized(PORTRAIT.width, PORTRAIT.height - KEYBOARD);
      offset.didHide(PORTRAIT.height);

      expect(offset.willShow(KEYBOARD)).toBeNull();
      expect(offset.didShow(KEYBOARD, PORTRAIT.height - KEYBOARD)).toBe(0);
    });
  });
});

// DIV-70: Werte vom Gerät (Samsung S22, Android 16, Edge-to-Edge): Tastatur 358, WebView bleibt 832 hoch.
describe('offsetMinusViewportShift', () => {
  it('ohne Verschiebung des sichtbaren Bereichs: voller Offset', () => {
    expect(offsetMinusViewportShift(358, 0)).toBe(358);
  });

  it('sichtbarer Bereich nach oben geschoben: Offset um die Verschiebung kleiner (Buttons bleiben direkt über der Tastatur)', () => {
    expect(offsetMinusViewportShift(358, 120)).toBe(238);
  });

  it('nie negativ, auch bei größerer Verschiebung oder Rundung', () => {
    expect(offsetMinusViewportShift(358, 400)).toBe(0);
    expect(offsetMinusViewportShift(0, 50)).toBe(0);
    expect(offsetMinusViewportShift(358, -0.4)).toBe(358);
  });
});

// DIV-121 Phase 7: Werte aus dem Geräte-Log (Samsung S22, Android 16, Edge-to-Edge): Fenster 832 hoch, Tastatur 358,
// sichtbarer Bereich 473,6 hoch; manchmal schob die WebView ihn auf offsetTop 224,36 hoch.
describe('visibleAreaInsets', () => {
  /** Mitte des Bereichs, in dem der Alert zentriert wird (Layout-Koordinaten). */
  const center = (layoutHeight: number, insets: { top: number; bottom: number }) =>
    (insets.top + layoutHeight - insets.bottom) / 2;

  it('Tastatur zu: keine Abstände', () => {
    expect(visibleAreaInsets(832, 0, 832)).toEqual({ top: 0, bottom: 0 });
  });

  it('Edge-to-Edge, Tastatur offen, nicht verschoben: unten um den verdeckten Teil', () => {
    const insets = visibleAreaInsets(832, 0, 473.6);

    expect(insets.top).toBe(0);
    expect(insets.bottom).toBeCloseTo(358.4, 5);
    expect(center(832, insets)).toBeCloseTo(473.6 / 2, 5);
  });

  it('sichtbarer Bereich hochgeschoben (Regression): Alert in der Mitte des sichtbaren Bereichs, nicht darüber', () => {
    const offsetTop = 224.35556030273438;
    const insets = visibleAreaInsets(832, offsetTop, 473.6);

    expect(insets.top).toBeCloseTo(offsetTop, 5);
    expect(insets.bottom).toBeCloseTo(832 - offsetTop - 473.6, 5);
    expect(center(832, insets)).toBeCloseTo(offsetTop + 473.6 / 2, 5);
  });

  it('adjustResize (Fenster selbst verkleinert): keine Abstände', () => {
    expect(visibleAreaInsets(474, 0, 474)).toEqual({ top: 0, bottom: 0 });
  });

  it('nie negativ (Rundung)', () => {
    expect(visibleAreaInsets(832, -0.4, 832.5)).toEqual({ top: 0, bottom: 0 });
  });
});
