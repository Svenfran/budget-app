#!/usr/bin/env node
// CLI für die Demo-Daten (DIV-147). Phase 1: Argumente und Preflight (Ziel, Datensatz, Referenzdatum, Zugangsdaten)
// ohne Netzwerkzugriff; die Befehle selbst folgen in den nächsten Phasen.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { parseTarget } from './target-guard.mjs';
import { loadDataset, assertValidDataset, checkReferenceDate, LANGUAGES } from './dataset.mjs';
import { loadCredentials } from './credentials.mjs';
import { createLogger } from './log.mjs';

const TOOL_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_TARGET = 'http://localhost:9090';
export const DEFAULT_DB_CONTAINER = 'budgetapp_dev_db';
export const COMMANDS = ['apply', 'verify'];
/** Unterstützte Gruppenwährungen, Gegenstück zu SupportedCurrency.java (ein Test hält beide synchron). */
export const SUPPORTED_CURRENCIES = ['EUR', 'USD', 'GBP', 'CHF', 'CAD', 'AUD', 'MXN', 'BRL', 'PLN', 'CZK', 'NOK', 'SEK'];

export const EXIT = { OK: 0, FAILED: 1, USAGE: 2, NOT_IMPLEMENTED: 3 };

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
    try {
        const context = preflight(options, deps);
        log.info(`Preflight ok: Ziel ${context.target.baseUrl}, Referenzdatum ${context.referenceDate}, ` +
            `${context.dataset.groups.length} Gruppen, Zugangsdaten für ${Object.keys(context.credentials).join(', ')} vorhanden`);
    } catch (e) {
        log.error(e.message);
        return EXIT.FAILED;
    }
    log.warn(`Befehl "${options.command}" ist noch nicht implementiert (folgt in Phase 2–5).`);
    return EXIT.NOT_IMPLEMENTED;
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
    main(process.argv.slice(2)).then(code => { process.exitCode = code; });
}
