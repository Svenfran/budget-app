#!/usr/bin/env node
// CLI für die Demo-Daten (DIV-147): Argumente, Preflight ohne Netzwerkzugriff (Ziel, Datensatz, Referenzdatum,
// Zugangsdaten), dann der Befehl. verify/verify --contract-only nur lesend; apply legt fehlende Demo-Daten an und
// benennt beim Sprachwechsel um (danach automatisch verify).

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { parseTarget } from './target-guard.mjs';
import { loadDataset, assertValidDataset, checkReferenceDate, LANGUAGES } from './dataset.mjs';
import { loadCredentials } from './credentials.mjs';
import { createLogger } from './log.mjs';
import { ApiClient, withSessions } from './api-client.mjs';
import { Evidence } from './shape-check.mjs';
import { PHASE2_READ_ENDPOINTS } from './contract.mjs';
import { Manifest, manifestPath, STATE_DIR } from './manifest.mjs';
import { checkDbLink, dockerPsqlExecutor } from './db-link-check.mjs';
import { verifyDemo } from './verify.mjs';
import { runApply } from './apply.mjs';

const TOOL_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_TARGET = 'http://localhost:9090';
export const DEFAULT_DB_CONTAINER = 'budgetapp_dev_db';
export const COMMANDS = ['apply', 'verify'];
/** Unterstützte Gruppenwährungen, Gegenstück zu SupportedCurrency.java (ein Test hält beide synchron). */
export const SUPPORTED_CURRENCIES = ['EUR', 'USD', 'GBP', 'CHF', 'CAD', 'AUD', 'MXN', 'BRL', 'PLN', 'CZK', 'NOK', 'SEK'];

export const EXIT = { OK: 0, FAILED: 1, USAGE: 2 };

const HELP = `Divvy demo data (DIV-147) – nur lokales Dev-Backend

Aufruf:
  node src/cli.mjs apply  --lang de|en|es [--dry-run] [--target URL] [--db-container NAME] [--reference-date YYYY-MM-DD]
  node src/cli.mjs apply  --discard-pending <schlüssel>
  node src/cli.mjs verify --lang de|en|es [--target URL] [--reference-date YYYY-MM-DD]
  node src/cli.mjs verify --contract-only [--target URL]

Ziel: nur http://localhost|127.0.0.1|[::1]:<port> (Default ${DEFAULT_TARGET}).
Zugangsdaten: DEMO_BEN_EMAIL, DEMO_BEN_PASSWORD, DEMO_ANNA_*, DEMO_CLARA_* (Umgebung oder tools/demo-data/.env.local).
Details: tools/demo-data/README.md`;

export class UsageError extends Error {
    constructor(message) {
        super(message);
        this.name = 'UsageError';
    }
}

export function parseCli(argv) {
    const { values, positionals } = parseArgs({
        args: argv,
        allowPositionals: true,
        strict: true,
        options: {
            lang: { type: 'string' },
            target: { type: 'string', default: DEFAULT_TARGET },
            'db-container': { type: 'string', default: DEFAULT_DB_CONTAINER },
            'reference-date': { type: 'string' },
            'dry-run': { type: 'boolean', default: false },
            'discard-pending': { type: 'string' },
            'contract-only': { type: 'boolean', default: false },
            help: { type: 'boolean', short: 'h', default: false }
        }
    });
    if (values.help) return { help: true };
    if (positionals.length !== 1 || !COMMANDS.includes(positionals[0])) {
        throw new UsageError(`Genau ein Befehl erwartet: ${COMMANDS.join(' | ')}`);
    }
    const command = positionals[0];
    const options = {
        command,
        lang: values.lang,
        target: values.target,
        dbContainer: values['db-container'],
        referenceDate: values['reference-date'],
        dryRun: values['dry-run'],
        discardPending: values['discard-pending'],
        contractOnly: values['contract-only']
    };
    if (options.discardPending !== undefined && command !== 'apply') throw new UsageError('--discard-pending gehört zu apply');
    if (options.contractOnly && command !== 'verify') throw new UsageError('--contract-only gehört zu verify');
    if (options.dryRun && command !== 'apply') throw new UsageError('--dry-run gehört zu apply');
    const needsLang = options.discardPending === undefined && !options.contractOnly;
    if (needsLang && !LANGUAGES.includes(options.lang)) throw new UsageError(`--lang muss eine von ${LANGUAGES.join(', ')} sein`);
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(options.dbContainer)) throw new UsageError('--db-container: ungültiger Containername');
    return options;
}

/**
 * Preflight ohne Netzwerkzugriff: Ziel, Datensatz, Referenzdatum, Zugangsdaten. Reihenfolge so, dass ein
 * unzulässiges Ziel vor allem anderen abbricht.
 */
export function preflight(options, { env = process.env, now = new Date(), datasetDir, envFile = path.join(TOOL_DIR, '.env.local') } = {}) {
    const target = parseTarget(options.target);
    const { dataset, i18n } = loadDataset(datasetDir);
    const referenceDate = options.referenceDate ?? dataset.referenceDate;
    assertValidDataset(dataset, i18n, { referenceDate, currencies: SUPPORTED_CURRENCIES });
    const dateProblem = checkReferenceDate(referenceDate, now);
    if (dateProblem) throw new UsageError(dateProblem);
    const credentials = loadCredentials({ env, envFile });
    return { target, dataset, i18n, referenceDate, credentials };
}

export async function main(argv, deps = {}) {
    const log = deps.log ?? createLogger();
    let options;
    try {
        options = parseCli(argv);
    } catch (e) {
        log.error(e.message);
        log.info(HELP);
        return EXIT.USAGE;
    }
    if (options.help) {
        log.info(HELP);
        return EXIT.OK;
    }
    let context;
    try {
        context = preflight(options, deps);
        log.info(`Preflight ok: Ziel ${context.target.baseUrl}, Referenzdatum ${context.referenceDate}, ` +
            `${context.dataset.groups.length} Gruppen, Zugangsdaten für ${Object.keys(context.credentials).join(', ')} vorhanden`);
    } catch (e) {
        log.error(e.message);
        return EXIT.FAILED;
    }
    try {
        if (options.command === 'apply') {
            return (await runApply(options, context, { ...deps, log })) === 0 ? EXIT.OK : EXIT.FAILED;
        }
        return options.contractOnly
            ? await runContractOnly(context, { ...deps, log })
            : await runVerify(options, context, { ...deps, log });
    } catch (e) {
        log.error(e.message);
        return EXIT.FAILED;
    }
}

function createClients(context, keys, { lang, fetchImpl, log, evidence }) {
    return Object.fromEntries(keys.map(userKey => [userKey, new ApiClient({
        baseUrl: context.target.baseUrl, userKey, credential: context.credentials[userKey],
        expectedName: context.dataset.users[userKey].displayName, lang, fetchImpl, log, evidence, allowWrites: false
    })]));
}

/** verify --lang: nur lesend (Login/Logout ausgenommen), inkl. DB-Zuordnungsprüfung. */
export async function runVerify(options, context, { log, fetchImpl, executor, stateDir = STATE_DIR, fsImpl }) {
    const manifest = Manifest.load(manifestPath(context.target, stateDir), fsImpl ? { fsImpl } : {});
    const clients = createClients(context, ['ben', 'anna', 'clara'], { lang: options.lang, fetchImpl, log });
    const result = await withSessions(Object.values(clients), async () => {
        await checkDbLink({
            sessions: Object.values(clients).map(c => ({
                userKey: c.userKey, userId: c.userId, sessionId: c.sessionId, expectedName: c.expectedName
            })),
            executor: executor ?? dockerPsqlExecutor(options.dbContainer), log
        });
        return verifyDemo({
            clients, manifest, dataset: context.dataset, i18n: context.i18n, lang: options.lang,
            referenceDate: context.referenceDate, log
        });
    });
    for (const s of result.schedulerCarts) {
        log.warn(`Scheduler-Ausgabe: Gruppe ${s.group}, "${s.title}" vom ${s.datePurchased} (Id ${s.id}, Vorlage ${s.templateId})`);
    }
    if (result.status === 'ok') {
        log.info(`verify ok (${options.lang}): alle Demo-Gruppen, Ausgaben, Listen und berechneten Werte stimmen`);
        return EXIT.OK;
    }
    for (const p of result.problems) log.error(p);
    log.error(result.status === 'missing' ? 'verify: Demo-Daten fehlen' : `verify fehlgeschlagen: ${result.problems.length} Abweichung(en)`);
    return EXIT.FAILED;
}

/**
 * verify --contract-only: prüft die Antwortformen der Lesepfade (Plan 6.1, Zeile Phase 2) an einer bestehenden Gruppe
 * von Ben außerhalb des Manifests, löst einmal gezielt einen Refresh aus und gibt den Nachweis je Pfad aus.
 */
export async function runContractOnly(context, { log, fetchImpl, stateDir = STATE_DIR, now = new Date(), fsImpl }) {
    const manifest = Manifest.load(manifestPath(context.target, stateDir), fsImpl ? { fsImpl } : {});
    const evidence = new Evidence();
    const { ben } = createClients(context, ['ben'], { lang: 'de', fetchImpl, log, evidence });
    const demoIds = new Set(manifest.objectKeys('group.').map(k => manifest.objectId(k)));
    await withSessions([ben], async () => {
        const groups = await ben.call('sidenav');
        const group = groups.find(g => !demoIds.has(g.id));
        if (!group) throw new Error('Ben hat keine Gruppe außerhalb der Demo-Daten für den Vertragslauf');
        log.info(`Vertragslauf an Bens Gruppe Id ${group.id} (nur lesend)`);
        const params = { groupId: group.id };
        for (const key of ['members', 'history', 'categories', 'carts', 'shoppingLists', 'spendings']) {
            await ben.call(key, { params });
        }
        await ben.call('statistics', { query: { groupId: group.id, period: 'YEAR', year: now.getUTCFullYear() } });
        await ben.call('statistics', { query: { groupId: group.id, period: 'ALL' } });
        await ben.refresh();
        await ben.call('sidenav');
    });
    log.info('Vertragsnachweis (Plan 6.1, Phase 2):');
    for (const row of evidence.report(PHASE2_READ_ENDPOINTS)) {
        const open = row.unobserved.length > 0 ? ` – offen: ${row.unobserved.join(', ')}` : '';
        log.info(`  ${row.endpointKey.padEnd(14)} ${String(row.status).padEnd(4)} ${row.level}${open}`);
    }
    return EXIT.OK;
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
    main(process.argv.slice(2)).then(code => { process.exitCode = code; });
}
