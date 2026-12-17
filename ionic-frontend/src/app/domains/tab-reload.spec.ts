import { tabReloadMode, TabReloadTriggers } from './tab-reload';

describe('tabReloadMode (DIV-135, Phase 6a)', () => {
  const base: TabReloadTriggers = { groupId: 1, session: 1, cartUpdated: 0, memberUpdated: 0 };

  it('ohne vorigen Stand: erstes Laden', () => {
    expect(tabReloadMode(null, base)).toBe('initial');
  });

  it('nur memberUpdated geändert: still', () => {
    expect(tabReloadMode(base, { ...base, memberUpdated: 1 })).toBe('silent');
  });

  const changes: { name: string; change: Partial<TabReloadTriggers> }[] = [
    { name: 'Gruppenwechsel', change: { groupId: 2 } },
    { name: 'neue Sitzung', change: { session: 2 } },
    { name: 'anderer Zähler', change: { cartUpdated: 1 } },
    { name: 'Gruppenwechsel zusammen mit memberUpdated', change: { groupId: 2, memberUpdated: 1 } },
    { name: 'anderer Zähler zusammen mit memberUpdated', change: { cartUpdated: 1, memberUpdated: 1 } },
  ];
  changes.forEach(({ name, change }) => {
    it(`${name}: voll`, () => {
      expect(tabReloadMode(base, { ...base, ...change } as TabReloadTriggers)).toBe('full');
    });
  });

  it('unveränderter Stand: voll (wie bisher)', () => {
    expect(tabReloadMode(base, { ...base })).toBe('full');
  });
});
