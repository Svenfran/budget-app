import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { findProjectVersion, TargetError } from '../src/targets.mjs';
import { POM } from './fixtures.mjs';

describe('pom.xml: Projekt-Version', () => {
    test('findet die Version direkt unter <project>, nicht Parent, Kommentar oder Abhängigkeit', () => {
        const found = findProjectVersion(POM);
        assert.equal(found.value, '0.0.1-SNAPSHOT');
        assert.equal(POM.slice(found.start, found.end), '0.0.1-SNAPSHOT');
    });

    test('Projekt-Version vor dem Parent wird ebenfalls gefunden', () => {
        const pom = '<project><version>1.2.3</version><parent><version>2.7.3</version></parent></project>';
        assert.equal(findProjectVersion(pom).value, '1.2.3');
    });

    test('ohne Projekt-Version (nur Parent) ist das ein Fehler', () => {
        const pom = '<project><parent><version>2.7.3</version></parent><artifactId>x</artifactId></project>';
        assert.throws(() => findProjectVersion(pom), /gefunden 0/);
    });

    test('zwei Projekt-Versionen sind ein Fehler', () => {
        assert.throws(() => findProjectVersion('<project><version>1.0.0</version><version>2.0.0</version></project>'), /gefunden 2/);
    });

    test('falsch verschachteltes XML ist ein Fehler', () => {
        assert.throws(() => findProjectVersion('<project><parent></project>'), TargetError);
    });
});
