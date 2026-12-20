// Strukturelle Prüfung von android/app/build.gradle (DIV-151): Gradle liest versionName/versionCode aus version.json.
// Das ist bewusst keine Auswertung des Gradle-Builds: welche Werte wirklich in der APK landen, wird beim Release aus
// der gebauten APK ausgelesen (RELEASE.md).

import fs from 'node:fs';
import path from 'node:path';

export const BUILD_GRADLE = 'ionic-frontend/android/app/build.gradle';
const VERSION_JSON_REFERENCE = /rootProject\.file\(\s*['"]\.\.\/\.\.\/version\.json['"]\s*\)/;
const LITERAL_VERSION_CODE = /\bversionCode\s*(=\s*)?\(?\s*\d/;
const LITERAL_VERSION_NAME = /\bversionName\s*(=\s*)?\(?\s*['"]/;

/** Entfernt Zeilen- und Blockkommentare (grob, ohne Strings zu beachten; für die Strukturprüfung genügt das). */
function stripComments(text) {
    return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

/** Liefert die Liste der Probleme; leer = Struktur in Ordnung. */
export function gradleProblems(text) {
    const code = stripComments(text);
    const problems = [];
    if (!VERSION_JSON_REFERENCE.test(code)) problems.push("liest version.json nicht (rootProject.file('../../version.json') fehlt)");
    if (LITERAL_VERSION_CODE.test(code)) problems.push('enthält ein versionCode-Literal');
    if (LITERAL_VERSION_NAME.test(code)) problems.push('enthält ein versionName-Literal');
    return problems;
}

export function checkGradle(root) {
    const file = path.join(root, BUILD_GRADLE);
    if (!fs.existsSync(file)) return [`${BUILD_GRADLE} fehlt`];
    return gradleProblems(fs.readFileSync(file, 'utf8'));
}
