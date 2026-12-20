// Release-Checks (DIV-151): `check --pre-release` vor dem Deploy und `check --release` nach dem Anlegen des Tags.
// Ablauf und Grenzen: RELEASE.md im Repo-Root.

import { runCheck } from './commands.mjs';
import { readVersionFile, parseVersionJson, assertValidVersion, compareVersions, VERSION_FILE } from './version-file.mjs';
import { git, localTags, remoteTags, GitError } from './git.mjs';

export const REMOTE = 'origin';
export const MAIN = 'main';
/** Versions-Tags: alles, was mit `v` und einer Ziffer beginnt; muss genau `v<MAJOR>.<MINOR>.<PATCH>` sein. */
const VERSION_TAG = /^v\d/;

export class ReleaseError extends Error {}

export const tagName = version => `v${version}`;

/**
 * Vorgänger-Releases aus allen bekannten Versions-Tags (lokal und nach dem Fetch aus dem Remote), unabhängig davon,
 * ob sie von HEAD aus erreichbar sind. Andere Tags (z. B. legacy-ionic-frontend) werden ignoriert.
 */
export function predecessorReleases(root, { exclude } = {}) {
    const releases = [];
    const problems = [];
    for (const name of localTags(root).keys()) {
        if (!VERSION_TAG.test(name) || name === exclude) continue;
        const version = name.slice(1);
        try {
            assertValidVersion(version);
        } catch {
            problems.push(`Tag ${name}: keine gültige Version v<MAJOR>.<MINOR>.<PATCH>`);
            continue;
        }
        const text = git(root, ['show', `${name}^{commit}:${VERSION_FILE}`], { allowFail: true });
        if (text === null) {
            problems.push(`Tag ${name}: ${VERSION_FILE} fehlt im Tag-Commit`);
            continue;
        }
        try {
            const values = parseVersionJson(text, `${name}:${VERSION_FILE}`);
            if (values.version !== version) {
                problems.push(`Tag ${name}: ${VERSION_FILE} nennt ${values.version}`);
                continue;
            }
            releases.push({ tag: name, ...values });
        } catch (e) {
            problems.push(`Tag ${name}: ${e.message}`);
        }
    }
    return { releases, problems };
}

/**
 * Vorgängerregel: erster Release ohne Vergleich; sonst Version größer als jede Vorgängerversion, mit APK Code größer
 * als jeder Vorgänger-Code, ohne APK (BE-only) Code gleich dem höchsten Vorgänger-Code.
 */
export function predecessorProblems(current, releases, apk) {
    if (releases.length === 0) return [];
    const problems = [];
    const highestVersion = releases.map(r => r.version).sort(compareVersions).at(-1);
    const highestCode = Math.max(...releases.map(r => r.androidVersionCode));
    if (compareVersions(current.version, highestVersion) <= 0) {
        problems.push(`Version ${current.version} ist nicht größer als die höchste Vorgängerversion ${highestVersion}`);
    }
    if (apk && current.androidVersionCode <= highestCode) {
        problems.push(`--apk: androidVersionCode ${current.androidVersionCode} muss größer sein als der höchste Vorgänger-Code ${highestCode} (set <version> --bump-code)`);
    }
    if (!apk && current.androidVersionCode !== highestCode) {
        problems.push(`--no-apk: androidVersionCode ${current.androidVersionCode} muss gleich dem höchsten Vorgänger-Code ${highestCode} sein (BE-only-Release ohne neue APK)`);
    }
    return problems;
}

/** Holt main und alle Tags, ohne lokale Tags zu überschreiben. Liefert die Tags des Remotes (vor dem Fetch gelesen). */
function fetchRemote(root, problems) {
    if (git(root, ['rev-parse', '--is-shallow-repository']) === 'true') {
        throw new ReleaseError('Flacher Klon: die Release-Prüfung braucht die vollständige Historie (git fetch --unshallow)');
    }
    let remote;
    try {
        remote = remoteTags(root, REMOTE);
    } catch (e) {
        throw new ReleaseError(`Remote ${REMOTE} nicht erreichbar: ${e.message}`);
    }
    const local = localTags(root);
    for (const [name, id] of remote) {
        if (local.has(name) && local.get(name) !== id) {
            problems.push(`Tag ${name} zeigt lokal und im Remote auf verschiedene Objekte`);
        }
    }
    try {
        git(root, ['fetch', '--no-force', '--tags', REMOTE, MAIN]);
    } catch (e) {
        if (!problems.length) throw new ReleaseError(`git fetch fehlgeschlagen: ${e.message}`);
    }
    return remote;
}

/**
 * mode: 'pre-release' | 'release'; apk: true (--apk) | false (--no-apk).
 * Liefert { ok, lines }; wirft ReleaseError nur bei Abbrüchen (Remote, flacher Klon, version.json).
 */
export function runReleaseCheck(root, { mode, apk }) {
    const base = runCheck(root);
    const lines = [...base.lines];
    const problems = base.ok ? [] : ['Versionen weichen ab (siehe oben)'];
    const current = readVersionFile(root);
    const tag = tagName(current.version);
    lines.push(`${mode === 'pre-release' ? 'Pre-Release' : 'Release'}-Prüfung für ${tag} (${apk ? 'mit APK' : 'ohne APK, BE-only'})`);

    try {
        const remote = fetchRemote(root, problems);
        const local = localTags(root);
        const head = git(root, ['rev-parse', 'HEAD']);

        if (git(root, ['status', '--porcelain'])) problems.push('Arbeitsverzeichnis nicht sauber (git status)');

        if (mode === 'pre-release') {
            const originMain = git(root, ['rev-parse', '--verify', '--quiet', `refs/remotes/${REMOTE}/${MAIN}`], { allowFail: true });
            if (originMain !== head) problems.push(`HEAD ist nicht ${REMOTE}/${MAIN} (HEAD ${head.slice(0, 7)}, ${REMOTE}/${MAIN} ${originMain ? originMain.slice(0, 7) : 'fehlt'})`);
            if (local.has(tag)) problems.push(`Tag ${tag} existiert bereits lokal`);
            if (remote.has(tag)) problems.push(`Tag ${tag} existiert bereits im Remote`);
        } else {
            if (!local.has(tag)) {
                problems.push(`Tag ${tag} fehlt (git tag -a ${tag} -F <nachricht>)`);
            } else {
                if (git(root, ['cat-file', '-t', `refs/tags/${tag}`]) !== 'tag') problems.push(`Tag ${tag} ist nicht annotiert (leichtgewichtig)`);
                if (git(root, ['rev-parse', `${tag}^{commit}`]) !== head) problems.push(`Tag ${tag} zeigt nicht auf HEAD`);
            }
            if (remote.has(tag)) problems.push(`Tag ${tag} existiert bereits im Remote`);
        }

        const { releases, problems: tagProblems } = predecessorReleases(root, { exclude: tag });
        problems.push(...tagProblems);
        if (releases.length === 0 && !tagProblems.length) {
            lines.push('Kein Vorgänger-Release: erster Release, kein Vergleich');
        } else if (releases.length) {
            lines.push(`Vorgänger: ${releases.map(r => `${r.tag} (${r.androidVersionCode})`).join(', ')}`);
        }
        problems.push(...predecessorProblems(current, releases, apk));
    } catch (e) {
        if (e instanceof GitError) throw new ReleaseError(e.message);
        throw e;
    }

    problems.forEach(p => lines.push(`FEHLER      ${p}`));
    const ok = problems.length === 0;
    lines.push(ok ? `${mode === 'pre-release' ? 'Pre-Release' : 'Release'}-Prüfung bestanden.` : `${mode === 'pre-release' ? 'Pre-Release' : 'Release'}-Prüfung fehlgeschlagen.`);
    return { ok, lines };
}
