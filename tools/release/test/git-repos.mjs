// Echte temporäre Git-Repos für die Release-Checks: ein Bare-Repo als origin und Arbeitsklone daneben.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { createRepo, POM } from './fixtures.mjs';
import { runSet } from '../src/commands.mjs';

const ENV = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid',
    GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid',
    GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0'
};
// Unabhängig von der Konfiguration des Nutzers (Signatur, autocrlf, Standard-Branch), damit die Tests überall gleich laufen.
const CONFIG = ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', '-c', 'init.defaultBranch=main'];

export function g(cwd, ...args) {
    return execFileSync('git', [...CONFIG, ...args], { cwd, env: ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** Arbeitsrepo mit synchronen Dateien (version, code), erstem Commit auf main und Bare-origin. */
export function createGitSetup({ version = '0.1.0', code = 10 } = {}) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'divvy-release-git-'));
    const origin = path.join(base, 'origin.git');
    g(base, 'init', '-q', '--bare', '-b', 'main', origin);

    const files = createRepo({ version, code, fe: version, pom: POM.replace('0.0.1-SNAPSHOT', version) });
    const work = path.join(base, 'work');
    fs.renameSync(files, work);
    g(work, 'init', '-q', '-b', 'main');
    // Lokale Konfiguration, damit auch die git-Aufrufe des Werkzeugs (ohne CONFIG) gleich arbeiten.
    for (const [k, v] of [['core.autocrlf', 'false'], ['commit.gpgsign', 'false'], ['tag.gpgsign', 'false'], ['user.name', 'Test'], ['user.email', 'test@example.invalid']]) {
        g(work, 'config', k, v);
    }
    g(work, 'remote', 'add', 'origin', origin);
    g(work, 'add', '-A');
    g(work, 'commit', '-q', '-m', 'initial');
    g(work, 'push', '-q', '-u', 'origin', 'main');
    return { base, origin, work, originUrl: pathToFileURL(origin).href };
}

/** Neuer Release-Stand per set + Commit (ohne Push). */
export function commitVersion(work, version, { bumpCode = false } = {}) {
    runSet(work, version, { bumpCode });
    g(work, 'commit', '-q', '-am', `version ${version}`);
}

export function tagAnnotated(work, name, ref = 'HEAD') {
    g(work, 'tag', '-a', name, '-m', `Release ${name}`, ref);
}

export function push(work, ...refs) {
    g(work, 'push', '-q', 'origin', ...refs);
}

/** Zweiter Klon desselben origin (z. B. für Änderungen, die nur im Remote landen). */
export function cloneOrigin(setup, name, ...args) {
    const dir = path.join(setup.base, name);
    g(setup.base, 'clone', '-q', ...args, args.includes('--depth') ? setup.originUrl : setup.origin, dir);
    for (const [k, v] of [['core.autocrlf', 'false'], ['commit.gpgsign', 'false'], ['tag.gpgsign', 'false'], ['user.name', 'Test'], ['user.email', 'test@example.invalid']]) {
        g(dir, 'config', k, v);
    }
    return dir;
}

export function removeSetup(setup) {
    fs.rmSync(setup.base, { recursive: true, force: true });
}
