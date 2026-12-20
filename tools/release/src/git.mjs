// Dünne Hülle um die git-CLI (keine Abhängigkeiten). Fehler werden zu GitError mit der Meldung von git.

import { execFileSync } from 'node:child_process';

export class GitError extends Error {}

/** Führt git im Verzeichnis `cwd` aus und liefert stdout ohne abschließenden Umbruch. */
export function git(cwd, args, { allowFail = false } = {}) {
    try {
        return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).replace(/\r?\n$/, '');
    } catch (e) {
        if (allowFail) return null;
        const detail = (e.stderr || e.message || '').toString().trim();
        throw new GitError(`git ${args.join(' ')}: ${detail}`);
    }
}

/** Tags als Map name → Objekt-ID (bei annotierten Tags die ID des Tag-Objekts). */
export function localTags(cwd) {
    const out = git(cwd, ['for-each-ref', 'refs/tags', '--format=%(refname:strip=2) %(objectname)']);
    return new Map(out ? out.split(/\r?\n/).map(line => line.split(' ')) : []);
}

/** Tags im Remote laut `git ls-remote` (ohne die ^{}-Zeilen), Map name → Objekt-ID. Wirft, wenn das Remote nicht erreichbar ist. */
export function remoteTags(cwd, remote) {
    const out = git(cwd, ['ls-remote', '--tags', remote]);
    const tags = new Map();
    for (const line of out ? out.split(/\r?\n/) : []) {
        const [id, ref] = line.split('\t');
        if (ref && !ref.endsWith('^{}')) tags.set(ref.replace(/^refs\/tags\//, ''), id);
    }
    return tags;
}
