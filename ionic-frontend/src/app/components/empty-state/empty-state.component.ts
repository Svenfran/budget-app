import { Component, EventEmitter, Input, Output } from '@angular/core';
import { CommonModule } from '@angular/common';
import { IonicModule } from '@ionic/angular';

/**
 * Leerer Zustand bzw. Ladefehler einer Tab-Seite (DIV-115): Icon, optional Titel, Erläuterung, eine primäre Aktion und
 * optional eine dezente Sekundäraktion als Textbutton darunter (z. B. „Personen einladen“; ohne `secondaryLabel` keine).
 * Ohne eigene Logik; Texte kommen übersetzt aus dem Template der Seite. Standalone wie die Pipes, damit die
 * NgModule-Seiten sie ohne Shared-Module importieren können.
 */
@Component({
  selector: 'app-empty-state',
  templateUrl: './empty-state.component.html',
  styleUrls: ['./empty-state.component.scss'],
  standalone: true,
  imports: [CommonModule, IonicModule],
})
export class EmptyStateComponent {
  @Input({ required: true }) icon!: string;
  @Input() title?: string;
  @Input({ required: true }) text!: string;
  @Input({ required: true }) actionLabel!: string;
  @Input() actionIcon = 'add';
  /** Darstellung des Buttons: `solid` für den primären CTA, `outline` z. B. für „Erneut versuchen“ */
  @Input() actionFill: 'solid' | 'outline' = 'solid';
  @Output() action = new EventEmitter<void>();
  /** Text der Sekundäraktion; ohne Text wird sie nicht angezeigt. */
  @Input() secondaryLabel?: string;
  @Input() secondaryIcon = 'person-add-outline';
  @Output() secondaryAction = new EventEmitter<void>();
}
