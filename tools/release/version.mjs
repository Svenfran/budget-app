#!/usr/bin/env node
// Zentrale Version für Frontend, Backend und Android (DIV-151). Details: tools/release/README.md und RELEASE.md.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { runCheck, runSet } from './src/commands.mjs';

export const EXIT = { OK: 0, FAILED: 1, USAGE: 2 };
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const HELP = `Divvy release version (DIV-151)

Aufruf (im Repo-Root):
  node tools/release/version.mjs check
      version.json mit package.json, package-lock.json und pom.xml vergleichen
  node tools/release/version.mjs set <MAJOR.MINOR.PATCH> [--bump-code]
      version.json setzen (--bump-code: androidVersionCode + 1) und alle Ziele synchronisieren

Optionen:
  --root <dir>   Repo-Root (Default: zwei Ebenen über diesem Skript)
  --help`;

/** Führt die CLI aus und liefert den Exit-Code; out/err sind austauschbar für Tests. */
export function main(argv, { out = console.log, err = console.error } = {}) {
    let parsed;
    try {
        parsed = parseArgs({
            args: argv,
            allowPositionals: true,
            options: {
                root: { type: 'string' },
                'bump-code': { type: 'boolean', default: false },
                help: { type: 'boolean', default: false }
            }
        });
    } catch (e) {
        err(`${e.message}\n\n${HELP}`);
        return EXIT.USAGE;
    }
    const { values, positionals } = parsed;
    if (values.help) {
        out(HELP);
        return EXIT.OK;
    }
    const [command, ...rest] = positionals;
    const root = path.resolve(values.root ?? REPO_ROOT);

    const usage = message => {
        err(`${message}\n\n${HELP}`);
        return EXIT.USAGE;
    };
    if (command === 'check') {
        if (rest.length || values['bump-code']) return usage('check erwartet keine weiteren Argumente');
        return report(() => runCheck(root), out, err);
    }
    if (command === 'set') {
        if (rest.length !== 1) return usage('set erwartet genau eine Version');
        return report(() => runSet(root, rest[0], { bumpCode: values['bump-code'] }), out, err);
    }
    return usage(command ? `Unbekannter Befehl ${command}` : 'Befehl fehlt');
}

function report(run, out, err) {
    try {
        const { ok, lines } = run();
        lines.forEach(l => (ok ? out : err)(l));
        return ok ? EXIT.OK : EXIT.FAILED;
    } catch (e) {
        err(`FEHLER: ${e.message}`);
        return EXIT.FAILED;
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    process.exitCode = main(process.argv.slice(2));
}
