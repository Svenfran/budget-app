import { CommonModule } from '@angular/common';
import { Component, Input } from '@angular/core';
import { IonicModule } from '@ionic/angular';
import { TranslateModule } from '@ngx-translate/core';
import { GroupJoinFlow } from './group-join-flow';

/**
 * Schritt 2 „Gruppe beitreten“ (DIV-127/128): Vorschau mit Gruppenname, Admin, Währung und Mitgliedern (keine
 * Finanzdaten), Frage bzw. Hinweis „bereits Mitglied“ und Request-Fehler. Gemeinsam für Bottom Sheet und Ersteinrichtung;
 * die Aktionen liegen beim Host.
 */
@Component({
  selector: 'app-group-join-preview',
  templateUrl: './group-join-preview.component.html',
  styleUrls: ['./group-join-preview.component.scss'],
  standalone: true,
  imports: [CommonModule, IonicModule, TranslateModule],
})
export class GroupJoinPreviewComponent {
  @Input({ required: true }) flow!: GroupJoinFlow;
}
