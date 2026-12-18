import { CommonModule } from '@angular/common';
import { Component, Input } from '@angular/core';
import { IonicModule } from '@ionic/angular';
import { TranslateModule } from '@ngx-translate/core';
import { formatDisplayDate } from 'src/app/domains/cartlist/iso-day';
import { GroupJoinFlow } from './group-join-flow';

/**
 * Schritt 2 „Gruppe beitreten“ (DIV-127/128): Vorschau mit Gruppenname, Admin, Währung und Mitgliedern (keine
 * Finanzdaten), Beginn der Kostenbeteiligung mit Rückwirkungs-Hinweis und Konfliktgrund (DIV-135), Frage bzw. Hinweis
 * „bereits Mitglied“ und Request-Fehler. Gemeinsam für Bottom Sheet und Ersteinrichtung;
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

  /** Rückwirkender Beginn (DIV-135): generischer Hinweis auf bestehende Ausgaben, ohne Finanzdaten. */
  get retroactive(): boolean {
    const info = this.flow.startInfo();
    return info.kind !== 'none' && info.retroactive;
  }

  /** Konfliktgrund mit beiden Tagen (DIV-135); `null`, wenn kein Konflikt oder ein Tag unlesbar ist. */
  get conflictReason(): { requested: string; previousEnd: string } | null {
    const info = this.flow.startInfo();
    if (info.kind !== 'conflict' || !info.requested || !info.previousEnd) return null;
    return { requested: formatDisplayDate(info.requested), previousEnd: formatDisplayDate(info.previousEnd) };
  }
}
