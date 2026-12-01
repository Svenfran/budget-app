/**
 * Ersatz für ein von `ModalController.create()` geliefertes Modal (DIV-116): `present`/`dismiss`/`remove` als Spies,
 * `dismiss()` löst wie bei Ionic `onDidDismiss()` aus. Für Opener mit Sperre bis zum Schließen (z. B.
 * `openGroupSelectSheet`): jedes im Test geöffnete Modal am Ende mit `dismiss()` schließen, sonst bleibt die Sperre für
 * spätere Tests gesetzt.
 */
export function fakeModal() {
  let resolveDidDismiss!: (value: unknown) => void;
  const didDismiss = new Promise<unknown>(resolve => resolveDidDismiss = resolve);
  return {
    present: jasmine.createSpy('present').and.resolveTo(),
    remove: jasmine.createSpy('remove'),
    dismiss: jasmine.createSpy('dismiss').and.callFake(async () => {
      resolveDidDismiss({});
      return true;
    }),
    onDidDismiss: () => didDismiss,
    querySelector: () => null,
  };
}
export type FakeModal = ReturnType<typeof fakeModal>;
