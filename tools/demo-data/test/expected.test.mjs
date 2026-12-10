import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { loadDataset } from '../src/dataset.mjs';
import { expectedFigures, roundBalances, commonDenominator, participantsAt, toCents, formatCents } from '../src/expected.mjs';

const { dataset } = loadDataset();
const group = key => dataset.groups.find(g => g.key === key);
const IDS = { ben: 1, anna: 2, clara: 3 };

describe('erwartete Werte (Plan 3.7)', () => {
    test('household: Anzahl, Summe, bezahlt, Saldo', () => {
        const f = expectedFigures(group('household'), IDS);
        assert.equal(f.count, 39);
        assert.equal(f.totalCents, 585098);
        assert.deepEqual(f.paidCents, { ben: 294548, anna: 290550 });
        assert.deepEqual(f.balanceCents, { ben: 1999, anna: -1999 });
    });

    test('household: Monate und Kategorien', () => {
        const f = expectedFigures(group('household'), IDS);
        assert.deepEqual(f.months, { '2026-09': 140040, '2026-10': 145829, '2026-11': 151029, '2026-12': 148200 });
        assert.deepEqual(f.categories, {
            housing: 380000, groceries: 66985, utilities: 43160, mobility: 23480, gifts: 21480, restaurant: 18850,
            leisure: 15850, drugstore: 12295, subscriptions: 2998
        });
    });

    test('spain: Anzahl, Summe, bezahlt, Monat, Kategorien', () => {
        const f = expectedFigures(group('spain'), IDS);
        assert.equal(f.count, 12);
        assert.equal(f.totalCents, 137240);
        assert.deepEqual(f.paidCents, { ben: 60250, anna: 35050, clara: 41940 });
        assert.deepEqual(f.months, { '2026-08': 137240 });
        assert.deepEqual(f.categories, {
            accommodation: 48000, restaurant: 29240, transport: 26350, activities: 17100, groceries: 12260, shopping: 4290
        });
    });

    test('spain: exakte Salden +145,03⅓ / −106,96⅔ / −38,06⅔', () => {
        const { exactBalance } = expectedFigures(group('spain'), IDS);
        const asThirds = ({ numerator, denominator }) => numerator * 3n / denominator;
        assert.equal(exactBalance.ben.denominator, 3n);
        assert.deepEqual([asThirds(exactBalance.ben), asThirds(exactBalance.anna), asThirds(exactBalance.clara)],
            [43510n, -32090n, -11420n]);
    });

    test('spain: fehlender Cent geht an den Schuldner mit kleinerer User-Id (beide Reihenfolgen)', () => {
        assert.deepEqual(expectedFigures(group('spain'), { ben: 1, anna: 2, clara: 3 }).balanceCents,
            { ben: 14503, anna: -10696, clara: -3807 });
        assert.deepEqual(expectedFigures(group('spain'), { ben: 1, anna: 3, clara: 2 }).balanceCents,
            { ben: 14503, anna: -10697, clara: -3806 });
        // Ben als größte Id ändert nichts: er ist Gläubiger
        assert.deepEqual(expectedFigures(group('spain'), { ben: 9, anna: 2, clara: 3 }).balanceCents,
            { ben: 14503, anna: -10696, clara: -3807 });
    });

    test('Saldensumme ist 0', () => {
        for (const key of ['household', 'spain']) {
            const f = expectedFigures(group(key), IDS);
            assert.equal(Object.values(f.balanceCents).reduce((a, b) => a + b, 0), 0, key);
        }
    });

    test('Gruppen ohne Ausgaben', () => {
        const f = expectedFigures(group('london'), IDS);
        assert.equal(f.count, 0);
        assert.equal(f.totalCents, 0);
        assert.deepEqual(f.balanceCents, { ben: 0, anna: 0, clara: 0 });
    });
});

describe('roundBalances (Nachbildung CostShareCalculator)', () => {
    test('ein Einkauf, drei Beteiligte: Zahler trägt den Rundungsrest', () => {
        // 100 Cent, Ben zahlt: +66⅔ / −33⅓ / −33⅓
        const r = roundBalances([{ userId: 1, numerator: 200n }, { userId: 2, numerator: -100n }, { userId: 3, numerator: -100n }], 3n);
        assert.deepEqual([...r], [[1, 66], [2, -33], [3, -33]]);
    });

    test('größter Rest gewinnt vor Schuldner-Regel', () => {
        const r = roundBalances([{ userId: 1, numerator: 5n }, { userId: 2, numerator: -2n }, { userId: 3, numerator: -3n }], 4n);
        // exakt 1,25 / −0,5 / −0,75 → Floor 1/−1/−1 (Reste 1, 2, 1), ein Cent fehlt → User 2
        assert.deepEqual([...r], [[1, 1], [2, 0], [3, -1]]);
    });
});

describe('Hilfsfunktionen', () => {
    test('commonDenominator ist das kgV', () => {
        assert.equal(commonDenominator([2, 3, 2, 4]), 12n);
        assert.equal(commonDenominator([]), 1n);
    });

    test('participantsAt berücksichtigt Beginn und Ende inklusive', () => {
        const m = { ben: { start: '2026-08-01', end: null }, anna: { start: '2026-08-05', end: '2026-08-10' } };
        assert.deepEqual(participantsAt('2026-08-04', m), ['ben']);
        assert.deepEqual(participantsAt('2026-08-10', m), ['ben', 'anna']);
        assert.deepEqual(participantsAt('2026-08-11', m), ['ben']);
    });

    test('toCents und formatCents', () => {
        assert.equal(toCents(19.99), 1999);
        assert.equal(toCents(0.29), 29);
        assert.equal(toCents(-106.96), -10696);
        assert.equal(formatCents(-10696), '-106.96');
        assert.equal(formatCents(585098), '5850.98');
    });
});
