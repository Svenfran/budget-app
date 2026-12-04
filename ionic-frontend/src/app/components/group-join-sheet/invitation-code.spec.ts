import { formatInvitationCode, normalizeInvitationCode } from './invitation-code';

// Fälle wie GroupInvitationCodesSpec im Backend (DIV-125): gleiche Eingabe → gleiches Ergebnis
describe('invitation-code (DIV-127)', () => {
  describe('normalizeInvitationCode – gültig', () => {
    [
      ['Kleinschrift ohne Trennstrich', 'k7mx9p4r'],
      ['Anzeigeformat', 'K7MX-9P4R'],
      ['Leerzeichen innen und außen', ' K7MX 9P4R '],
      ['Gedankenstrich U+2013', 'k7mx–9p4r'],
      ['Minus U+2212', 'K7MX−9P4R'],
      ['Bindestriche überall, auch am Ende', 'K7MX-9P4R-'],
      ['Tab und geschütztes Leerzeichen', 'K7MX\t9P4R '],
      ['Zeilenumbruch beim Einfügen', 'K7MX\n9P4R'],
    ].forEach(([fall, input]) => {
      it(`${fall} → K7MX9P4R`, () => {
        expect(normalizeInvitationCode(input)).toBe('K7MX9P4R');
      });
    });
  });

  describe('normalizeInvitationCode – ungültig', () => {
    [
      ['leer', ''],
      ['nur Trennzeichen', ' - '],
      ['7 Zeichen', 'K7MX-9P4'],
      ['9 Zeichen', 'K7MX-9P4RX'],
      ['mit 0', 'K7MX-9P40'],
      ['mit O', 'K7MX-9P4O'],
      ['mit 1', 'K7MX-9P41'],
      ['mit I', 'K7MX-9P4I'],
      ['mit L', 'K7MX-9P4L'],
      ['Unterstrich', 'K7MX_9P4R'],
      ['Umlaut', 'K7MX-9P4Ä'],
    ].forEach(([fall, input]) => {
      it(`${fall} → null`, () => {
        expect(normalizeInvitationCode(input)).toBeNull();
      });
    });

    it('null und undefined → null', () => {
      expect(normalizeInvitationCode(null)).toBeNull();
      expect(normalizeInvitationCode(undefined)).toBeNull();
    });
  });

  it('formatInvitationCode: Anzeigeformat XXXX-XXXX', () => {
    expect(formatInvitationCode('K7MX9P4R')).toBe('K7MX-9P4R');
  });
});
