import { Injectable } from '@angular/core';
import { CanActivate, Router, UrlTree } from '@angular/router';
import { INIT_NUMBERS, ONBOARDING_START_URL } from '../constants/default-values';
import { GroupService } from '../service/group.service';

/**
 * Start-Guard für die Tabs (DIV-112): Beim App-Start und nach dem Login wartet er auf die Gruppenliste der Sitzung und
 * leitet bei 0 Gruppen direkt in die Ersteinrichtung – so blitzt die Übersicht nicht erst auf. Schlägt das Laden fehl
 * oder dauert es länger als `START_GROUPS_TIMEOUT_MS`, öffnet er die Seite wie bisher (Health-/Offline-Logik greift
 * dann). Läuft nach `AuthGuard`, der die Anmeldung prüft.
 */
@Injectable({
  providedIn: 'root'
})
export class NoGroupsGuard implements CanActivate {

  constructor(private groupService: GroupService, private router: Router) {}

  async canActivate(): Promise<boolean | UrlTree> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>(resolve => timer = setTimeout(() => resolve(null), INIT_NUMBERS.START_GROUPS_TIMEOUT_MS));
    const groups = await Promise.race([this.groupService.sideNavLoaded(), timeout]);
    clearTimeout(timer);
    return groups !== null && groups.length === 0 ? this.router.parseUrl(ONBOARDING_START_URL) : true;
  }
}
