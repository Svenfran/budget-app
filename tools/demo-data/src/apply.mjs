// apply (DIV-147, Plan 3.1/3.6): Demo-Daten idempotent herstellen (Gruppen, Mitgliedschaften, Kategorien, Ausgaben,
// Einkaufslisten) und am Ende automatisch vollständig verifizieren.

import { ApiClient, withSessions } from './api-client.mjs';
import { Manifest, manifestPath, STATE_DIR } from './manifest.mjs';
import { checkDbLink, dockerPsqlExecutor } from './db-link-check.mjs';
import { verifyDemo, VERIFY_PARTS } from './verify.mjs';
import { Writer, ReconcileError } from './reconcile/writer.mjs';
import { assertNoPendingGroupCreation, reconcileGroups } from './reconcile/groups.mjs';
import { reconcileMemberships } from './reconcile/memberships.mjs';
import { reconcileCategories } from './reconcile/categories.mjs';
import { reconcileCarts } from './reconcile/carts.mjs';
import { reconcileShopping } from './reconcile/shopping.mjs';


/** --discard-pending: verwirft nach manueller Klärung eine offene Gruppenanlage; sendet keinen Request. */
export function discardPending(manifest, key, log) {
    const entries = manifest.pending().filter(e => e.key === key);
    if (entries.length === 0) throw new ReconcileError(`Kein offener Journal-Eintrag für ${key}`);
    if (!entries.every(e => e.op === 'create' && e.key.startsWith('group.'))) {
        throw new ReconcileError(`--discard-pending ist nur für offene Gruppenanlagen vorgesehen (${key}: ${entries[0].op})`);
    }
    manifest.discard(key);
    log.info(`Journal-Eintrag ${key} verworfen (kein Request gesendet). Nächster apply legt die Gruppe neu an.`);
}

/**
 * @returns {Promise<number>} 0 = ok, 1 = Abbruch/Abweichung
 */
export async function runApply(options, context, { log, fetchImpl, executor, stateDir = STATE_DIR, now = new Date(), fsImpl }) {
    const manifest = Manifest.load(manifestPath(context.target, stateDir), fsImpl ? { fsImpl } : {});
    if (options.discardPending !== undefined) {
        discardPending(manifest, options.discardPending, log);
        return 0;
    }
    // vor jedem Request: offene Gruppenanlagen klären lassen
    assertNoPendingGroupCreation(manifest);

    const { dryRun, lang } = options;
    const clients = Object.fromEntries(['ben', 'anna', 'clara'].map(userKey => [userKey, new ApiClient({
        baseUrl: context.target.baseUrl, userKey, credential: context.credentials[userKey],
        expectedName: context.dataset.users[userKey].displayName, lang, fetchImpl, log, allowWrites: !dryRun
    })]));
    const writer = new Writer({ manifest, dryRun, log, today: now.toISOString().slice(0, 10) });
    const ctx = {
        clients, manifest, writer, dataset: context.dataset, i18n: context.i18n, lang, log, today: writer.today,
        sqlExecutor: executor ?? dockerPsqlExecutor(options.dbContainer), dbLinked: false
    };
    if (dryRun) log.info('Dry-run: nur lesende Requests und lesendes SQL, kein Journal');

    return withSessions(Object.values(clients), async () => {
        for (const [key, id] of Object.entries(manifest.state.users ?? {})) {
            if (clients[key] && clients[key].userId !== id) {
                throw new ReconcileError(`Manifest gehört zu einem anderen Backend: User-Id von ${key} ist ${clients[key].userId} statt ${id}`);
            }
        }
        await checkDbLink({
            sessions: Object.values(clients).map(c => ({ userKey: c.userKey, userId: c.userId, sessionId: c.sessionId, expectedName: c.expectedName })),
            executor: ctx.sqlExecutor, log
        });
        ctx.dbLinked = true;
        if (!dryRun && Object.keys(manifest.state.users ?? {}).length === 0) {
            manifest.state.users = Object.fromEntries(Object.entries(clients).map(([k, c]) => [k, c.userId]));
            manifest.save();
        }

        const groups = await reconcileGroups(ctx);
        await reconcileMemberships(ctx, groups);
        await reconcileCategories(ctx, groups);
        await reconcileCarts(ctx, groups);
        await reconcileShopping(ctx, groups);

        if (dryRun) {
            log.info(`Dry-run: ${writer.planned.length} geplante Operation(en), nichts geschrieben`);
            return 0;
        }
        const open = manifest.pending();
        if (open.length > 0) throw new ReconcileError(`Journal: ${open.length} Eintrag/Einträge noch offen (${open.map(e => e.key).join(', ')})`);
        manifest.state.language = lang;
        manifest.save();
        log.info(`apply (${lang}): ${writer.writes} Schreibzugriff(e); verify folgt`);

        const result = await verifyDemo({
            clients, manifest, dataset: context.dataset, i18n: context.i18n, lang, referenceDate: context.referenceDate,
            log, parts: VERIFY_PARTS
        });
        for (const s of result.schedulerCarts) {
            log.warn(`Scheduler-Ausgabe: Gruppe ${s.group}, "${s.title}" vom ${s.datePurchased} (Id ${s.id}, Vorlage ${s.templateId})`);
        }
        if (result.status === 'ok') {
            log.info(`verify ok (${lang}): alle Demo-Gruppen, Ausgaben, Listen und berechneten Werte stimmen`);
            return 0;
        }
        for (const p of result.problems) log.error(p);
        log.error(`verify fehlgeschlagen: ${result.problems.length} Abweichung(en)`);
        return 1;
    });
}
