// Befehle check und set (DIV-151). Beide liefern { ok, lines } statt selbst zu loggen, damit Tests die Ausgabe prüfen.

import { readVersionFile, writeVersionFile, assertValidVersion, assertValidVersionCode } from './version-file.mjs';
import { TARGETS } from './targets.mjs';
import { checkGradle, BUILD_GRADLE } from './gradle.mjs';

/**
 * Vergleicht version.json mit allen Sync-Zielen. Jede Abweichung und jedes unlesbare Ziel wird einzeln genannt.
 * Wirft nur, wenn version.json selbst fehlt oder ungültig ist.
 */
export function runCheck(root) {
    const expected = readVersionFile(root);
    const lines = [`version.json: ${expected.version} (androidVersionCode ${expected.androidVersionCode})`];
    let ok = true;
    for (const target of TARGETS) {
        let actual;
        try {
            actual = target.read(root);
        } catch (e) {
            ok = false;
            lines.push(`FEHLER      ${target.name}: ${e.message}`);
            continue;
        }
        if (actual === expected.version) {
            lines.push(`OK          ${target.name}: ${actual}`);
        } else {
            ok = false;
            lines.push(`ABWEICHUNG  ${target.name}: ${JSON.stringify(actual)} statt ${expected.version}`);
        }
    }
    const gradle = checkGradle(root);
    if (gradle.length) {
        ok = false;
        gradle.forEach(problem => lines.push(`FEHLER      ${BUILD_GRADLE} (Struktur): ${problem}`));
    } else {
        lines.push(`OK          ${BUILD_GRADLE} (Struktur): liest version.json, keine Literale`);
    }
    lines.push(ok ? 'Alle Versionen stimmen überein.' : 'Versionen weichen ab: node tools/release/version.mjs set <version> synchronisiert sie.');
    return { ok, lines };
}

/**
 * Setzt die Version (und mit bumpCode den versionCode + 1) in version.json und synchronisiert alle Ziele.
 * Liest vorher alle Ziele, damit ein kaputtes Ziel nicht zu einem halb geschriebenen Stand führt.
 */
export function runSet(root, version, { bumpCode = false } = {}) {
    assertValidVersion(version);
    const current = readVersionFile(root);
    const androidVersionCode = assertValidVersionCode(bumpCode ? current.androidVersionCode + 1 : current.androidVersionCode);
    for (const target of TARGETS) target.read(root);

    writeVersionFile(root, { version, androidVersionCode });
    for (const target of TARGETS) target.write(root, version);
    return {
        ok: true,
        lines: [
            `version.json: ${current.version} (${current.androidVersionCode}) → ${version} (${androidVersionCode})`,
            ...TARGETS.map(t => `gesetzt     ${t.name}: ${version}`)
        ]
    };
}
