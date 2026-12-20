// Temporäres Mini-Repo mit denselben Dateien und Strukturen wie budget-app (Parent-Version, Abhängigkeiten, Lockfile).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const POM = `<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0">
\t<modelVersion>4.0.0</modelVersion>
\t<parent>
\t\t<groupId>org.springframework.boot</groupId>
\t\t<artifactId>spring-boot-starter-parent</artifactId>
\t\t<version>2.7.3</version>
\t\t<relativePath/> <!-- lookup parent from repository -->
\t</parent>
\t<!-- <version>9.9.9</version> auskommentiert -->
\t<groupId>com.example</groupId>
\t<artifactId>budget-app-backend</artifactId>
\t<version>0.0.1-SNAPSHOT</version>
\t<dependencies>
\t\t<dependency>
\t\t\t<groupId>io.jsonwebtoken</groupId>
\t\t\t<artifactId>jjwt-api</artifactId>
\t\t\t<version>0.11.5</version>
\t\t</dependency>
\t</dependencies>
</project>
`;

export const GRADLE = `apply plugin: 'com.android.application'

def versionJsonFile = rootProject.file('../../version.json')
def versionJson = new groovy.json.JsonSlurper().parse(versionJsonFile)
def appVersionName = versionJson.version
def appVersionCode = versionJson.androidVersionCode

android {
    defaultConfig {
        // früher: versionCode 1 / versionName "1.0"
        versionCode appVersionCode
        versionName appVersionName
    }
    productFlavors {
        dev {
            versionNameSuffix "-dev"
        }
    }
}
`;

export function packageJson(version = '0.0.1') {
    return JSON.stringify({ name: 'app', version, author: 'Ionic', scripts: { build: 'ng build' } }, null, 2) + '\n';
}

export function packageLock(rootVersion = '0.0.1', pkgVersion = rootVersion) {
    return JSON.stringify({
        name: 'app', version: rootVersion, lockfileVersion: 3, requires: true,
        packages: { '': { name: 'app', version: pkgVersion, dependencies: { rxjs: '~7.8.0' } }, 'node_modules/rxjs': { version: '7.8.1' } }
    }, null, 2) + '\n';
}

/** Legt ein Mini-Repo an; eol '\r\n' simuliert einen Windows-Checkout mit autocrlf. */
export function createRepo({ version = '0.1.0', code = 10, fe = '0.0.1', lockRoot = fe, lockPkg = lockRoot, pom = POM, gradle = GRADLE, eol = '\n', versionJson } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'divvy-release-'));
    const write = (rel, text) => {
        fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
        fs.writeFileSync(path.join(root, rel), text.replace(/\n/g, eol));
    };
    write('version.json', versionJson ?? JSON.stringify({ version, androidVersionCode: code }, null, 2) + '\n');
    write('ionic-frontend/package.json', packageJson(fe));
    write('ionic-frontend/package-lock.json', packageLock(lockRoot, lockPkg));
    write('spring-backend/pom.xml', pom);
    if (gradle !== null) write('ionic-frontend/android/app/build.gradle', gradle);
    return root;
}

export function read(root, rel) {
    return fs.readFileSync(path.join(root, rel), 'utf8');
}

export function snapshot(root) {
    return ['version.json', 'ionic-frontend/package.json', 'ionic-frontend/package-lock.json', 'spring-backend/pom.xml']
        .map(rel => (fs.existsSync(path.join(root, rel)) ? read(root, rel) : null));
}

export function cleanup(root) {
    fs.rmSync(root, { recursive: true, force: true });
}
