import { CommonModule } from '@angular/common';
import { Component, Input } from '@angular/core';
import { IonicModule } from '@ionic/angular';
import { TranslateModule } from '@ngx-translate/core';
import { GroupJoinFlow, INVITATION_CODE_INPUT_MAX_LENGTH } from './group-join-flow';

/**
 * Schritt 1 „Gruppe beitreten“ (DIV-127/128): Hinweis, Codefeld, Format- und Request-Fehler. Gemeinsam für Bottom Sheet
 * und Ersteinrichtung; die Aktion „Einladung prüfen“ liegt beim Host. Enter im Feld prüft wie der Button. Die Klasse
 * `invitation-code-input` nutzt `openGroupJoinSheet` für den Fokus.
 */
@Component({
  selector: 'app-group-join-code-field',
  templateUrl: './group-join-code-field.component.html',
  styleUrls: ['./group-join-code-field.component.scss'],
  standalone: true,
  imports: [CommonModule, IonicModule, TranslateModule],
})
export class GroupJoinCodeFieldComponent {
  @Input({ required: true }) flow!: GroupJoinFlow;

  readonly maxLength = INVITATION_CODE_INPUT_MAX_LENGTH;

  onInput(event: Event): void {
    this.flow.onCodeInput((event as CustomEvent<{ value?: string | null }>).detail?.value ?? '');
  }
}
