import { openAfterMenuClose, SIDE_MENU_ID } from './side-menu-action';

/** Promise, das der Test selbst auflöst oder ablehnt. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe('openAfterMenuClose (DIV-127)', () => {
  let close: jasmine.Spy;
  let open: jasmine.Spy;
  let session: number;
  /** Guard wie groupSelectGuard: gültig, solange die Sitzung beim Erzeugen besteht. */
  const guard = () => {
    const start = session;
    return () => session === start;
  };
  const menuCtrl = () => ({ close });

  beforeEach(() => {
    session = 1;
    close = jasmine.createSpy('close').and.resolveTo(true);
    open = jasmine.createSpy('open').and.resolveTo();
    spyOn(console, 'error');
  });

  it('öffnet erst nach aufgelöstem close() des Seitenmenüs, mit genau dem beim Tipp erzeugten Guard', async () => {
    const closing = deferred<boolean>();
    close.and.returnValue(closing.promise);
    const isCurrent = guard();

    const action = openAfterMenuClose(menuCtrl(), isCurrent, open);
    await flush();
    expect(close).toHaveBeenCalledOnceWith(SIDE_MENU_ID);
    expect(open).withContext('noch nicht geschlossen').not.toHaveBeenCalled();

    closing.resolve(true);
    await action;
    expect(open).toHaveBeenCalledOnceWith(isCurrent);
  });

  for (const [label, change] of [
    ['Logout', () => session++],
    ['Logout und erneuter Login desselben Nutzers', () => session += 2],
  ] as const) {
    it(`${label} während des Schließens (Guard vor dem Tipp erzeugt): kein open`, async () => {
      const closing = deferred<boolean>();
      close.and.returnValue(closing.promise);

      const action = openAfterMenuClose(menuCtrl(), guard(), open);
      await flush();
      change();
      closing.resolve(true);
      await action;

      expect(open).not.toHaveBeenCalled();
    });
  }

  it('Kontext schon beim Tipp ungültig: kein close, kein open', async () => {
    await openAfterMenuClose(menuCtrl(), () => false, open);

    expect(close).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it('close() liefert false (Animation läuft, Menü schon zu): kein open', async () => {
    close.and.resolveTo(false);

    await openAfterMenuClose(menuCtrl(), guard(), open);

    expect(open).not.toHaveBeenCalled();
  });

  it('close() weist zurück: geloggt, kein open, weist selbst nicht zurück', async () => {
    close.and.rejectWith(new Error('Menü kaputt'));

    await expectAsync(openAfterMenuClose(menuCtrl(), guard(), open)).toBeResolved();

    expect(open).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalled();
  });

  describe('gemeinsame Sperre', () => {
    for (const label of ['gleiche Aktion', 'andere Aktion']) {
      it(`zweiter Aufruf (${label}) während des Schließens: kein zweites close, genau ein Sheet`, async () => {
        const closing = deferred<boolean>();
        close.and.returnValue(closing.promise);
        const other = jasmine.createSpy('otherOpen').and.resolveTo();

        const first = openAfterMenuClose(menuCtrl(), guard(), open);
        await flush();
        await openAfterMenuClose(menuCtrl(), guard(), label === 'gleiche Aktion' ? open : other);
        expect(close).toHaveBeenCalledTimes(1);

        closing.resolve(true);
        await first;
        expect(open).toHaveBeenCalledTimes(1);
        expect(other).not.toHaveBeenCalled();
      });
    }

    it('während open läuft: weiterer Aufruf ohne Wirkung; danach wieder frei', async () => {
      const opening = deferred<void>();
      open.and.returnValue(opening.promise);

      const first = openAfterMenuClose(menuCtrl(), guard(), open);
      await flush();
      await openAfterMenuClose(menuCtrl(), guard(), open);
      expect(close).toHaveBeenCalledTimes(1);

      opening.resolve();
      await first;
      open.and.resolveTo();
      await openAfterMenuClose(menuCtrl(), guard(), open);
      expect(open).toHaveBeenCalledTimes(2);
    });

    for (const [label, arrange] of [
      ['close() liefert false', () => close.and.resolveTo(false)],
      ['close() weist zurück', () => close.and.rejectWith(new Error('x'))],
      ['open weist zurück', () => open.and.rejectWith(new Error('x'))],
    ] as const) {
      it(`Sperre endet nach: ${label}`, async () => {
        arrange();
        await openAfterMenuClose(menuCtrl(), guard(), open);

        close.and.resolveTo(true);
        open.and.resolveTo();
        open.calls.reset();
        await openAfterMenuClose(menuCtrl(), guard(), open);
        expect(open).toHaveBeenCalledTimes(1);
      });
    }

    it('Sperre endet nach ungültigem Kontext', async () => {
      await openAfterMenuClose(menuCtrl(), () => false, open);
      await openAfterMenuClose(menuCtrl(), guard(), open);

      expect(open).toHaveBeenCalledTimes(1);
    });
  });
});
