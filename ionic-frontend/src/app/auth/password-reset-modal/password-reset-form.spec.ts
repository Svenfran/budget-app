import { FormBuilder } from '@angular/forms';
import { createPasswordResetForm, normalizeResetCode } from './password-reset-form';

// Formular des Reset-Modals (DIV-121): Code-Format, Passwortregel wie bei Registrierung/Passwortwechsel, Wiederholung
describe('password-reset-form', () => {
  const form = () => createPasswordResetForm(new FormBuilder());

  ['042917', '000000', ' 042917 '].forEach(code => {
    it(`akzeptiert den Code "${code}"`, () => {
      const f = form();
      f.patchValue({ code });
      expect(f.get('code')!.errors).toBeNull();
    });
  });

  ['4291', '1234567', 'abcdef', '04 2917', '０４２９１７'].forEach(code => {
    it(`lehnt den Code "${code}" mit invalidCode ab`, () => {
      const f = form();
      f.patchValue({ code });
      expect(f.get('code')!.errors).toEqual({ invalidCode: true });
    });
  });

  it('meldet einen leeren Code als required', () => {
    expect(form().get('code')!.errors).toEqual({ required: true });
  });

  it('entfernt umgebende Leerzeichen am Code', () => {
    expect(normalizeResetCode(' 042917 ')).toBe('042917');
    expect(normalizeResetCode(null)).toBe('');
  });

  [
    { name: '5 Zeichen', value: 'abcde', error: 'minlength' },
    { name: 'mit Leerzeichen', value: 'abc defg', error: 'pattern' },
    { name: 'leer', value: '', error: 'required' },
  ].forEach(c => {
    it(`lehnt das neue Passwort ab (${c.name})`, () => {
      const f = form();
      f.patchValue({ newPassword: c.value });
      expect(f.get('newPassword')!.hasError(c.error)).toBeTrue();
    });
  });

  it('meldet mismatch, wenn die Wiederholung abweicht, und ist bei Gleichheit gültig', () => {
    const f = form();
    f.patchValue({ code: '042917', newPassword: 'neues-passwort', newPasswordConfirmed: 'anderes-passwort' });
    expect(f.hasError('mismatch')).toBeTrue();
    expect(f.valid).toBeFalse();

    f.patchValue({ newPasswordConfirmed: 'neues-passwort' });
    expect(f.hasError('mismatch')).toBeFalse();
    expect(f.valid).toBeTrue();
  });

  it('meldet bei leerer Wiederholung nur required, kein mismatch', () => {
    const f = form();
    f.patchValue({ newPassword: 'neues-passwort' });
    expect(f.hasError('mismatch')).toBeFalse();
    expect(f.get('newPasswordConfirmed')!.hasError('required')).toBeTrue();
  });
});
