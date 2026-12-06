import { ComponentFixture, TestBed } from '@angular/core/testing';
import { EmptyStateComponent } from './empty-state.component';

describe('EmptyStateComponent', () => {
  let fixture: ComponentFixture<EmptyStateComponent>;
  let element: HTMLElement;

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [EmptyStateComponent] });
    fixture = TestBed.createComponent(EmptyStateComponent);
    fixture.componentRef.setInput('icon', 'cart-outline');
    fixture.componentRef.setInput('text', 'Noch nichts da');
    fixture.componentRef.setInput('actionLabel', 'Anlegen');
    element = fixture.nativeElement;
  });

  const secondary = () => element.querySelector<HTMLElement>('.empty-state__secondary');

  it('zeigt ohne secondaryLabel nur die primäre Aktion', () => {
    fixture.detectChanges();

    expect(element.querySelector('.empty-state__action')).not.toBeNull();
    expect(secondary()).toBeNull();
  });

  it('zeigt die Sekundäraktion als Textbutton unter der primären und meldet den Tipp', () => {
    fixture.componentRef.setInput('secondaryLabel', 'Personen einladen');
    fixture.detectChanges();
    const primaryTaps = jasmine.createSpy('action');
    const secondaryTaps = jasmine.createSpy('secondaryAction');
    fixture.componentInstance.action.subscribe(primaryTaps);
    fixture.componentInstance.secondaryAction.subscribe(secondaryTaps);

    const button = secondary()!;
    expect(button.textContent).toContain('Personen einladen');
    expect(button.getAttribute('fill')).withContext('dezent, ohne Fläche').toBe('clear');
    expect(element.querySelector('.empty-state__action')!.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING)
      .withContext('unterhalb der primären Aktion').toBeTruthy();

    button.click();
    expect(secondaryTaps).toHaveBeenCalledTimes(1);
    expect(primaryTaps).not.toHaveBeenCalled();
  });
});
