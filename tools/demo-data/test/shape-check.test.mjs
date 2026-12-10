import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { checkShape, assertShape, ContractError, Evidence } from '../src/shape-check.mjs';
import { ENDPOINTS } from '../src/contract.mjs';

const spendings = ENDPOINTS.spendings.response;
const statistics = ENDPOINTS.statistics.response;
const validSpendings = () => ({
    spendingsTotalYear: { sumTotalYear: 10.5, spendingsTotalUser: [{ userId: 1, userName: 'Ben', sum: 10.5, diff: 5.25 }] }
});
const validStatistics = () => ({
    totalSpent: 12, paidByUser: 3,
    groupView: { cartCount: 2, timeline: [{ year: 2026, month: 9, amount: 12 }], categories: [{ name: 'X', amount: 12, settlement: false }] }
});

describe('shape-check', () => {
    test('gültige Antworten', () => {
        assert.deepEqual(checkShape(validSpendings(), spendings), { errors: [], unobserved: [] });
        assert.deepEqual(checkShape(validStatistics(), statistics), { errors: [], unobserved: [] });
    });

    test('fehlendes Feld im verschachtelten Pfad spendingsTotalYear.spendingsTotalUser[]', () => {
        const body = validSpendings();
        delete body.spendingsTotalYear.spendingsTotalUser[0].diff;
        assert.deepEqual(checkShape(body, spendings).errors, ['$.spendingsTotalYear.spendingsTotalUser[0].diff: fehlt']);
    });

    test('falscher Typ wird mit Pfad gemeldet', () => {
        const body = validSpendings();
        body.spendingsTotalYear.sumTotalYear = '10.50';
        assert.match(checkShape(body, spendings).errors[0], /sumTotalYear: erwartet Zahl, ist string/);
    });

    test('cartCount gehört zu groupView, totalSpent zur Wurzel', () => {
        const moved = validStatistics();
        moved.cartCount = moved.groupView.cartCount;
        delete moved.groupView.cartCount;
        assert.deepEqual(checkShape(moved, statistics).errors, ['$.groupView.cartCount: fehlt']);
        const wrongPlace = validStatistics();
        wrongPlace.groupView.totalSpent = wrongPlace.totalSpent;
        delete wrongPlace.totalSpent;
        assert.deepEqual(checkShape(wrongPlace, statistics).errors, ['$.totalSpent: fehlt']);
    });

    test('completed muss boolean sein, Datum YYYY-MM-DD', () => {
        const lists = [{ id: 1, name: 'L', shoppingItems: [{ id: 2, name: 'I', completed: 'true' }] }];
        assert.match(checkShape(lists, ENDPOINTS.shoppingLists.response).errors[0], /completed: erwartet boolean/);
        const carts = [{
            id: 1, title: 'T', amount: 1, datePurchased: '2026-09-01T00:00:00.000Z', groupId: 1, userDto: { id: 1 },
            categoryDto: { id: 1 }, recurrenceType: 'NONE', hasActiveTemplate: false, templateId: null, nextExecutionDate: null, settlementId: null
        }];
        assert.match(checkShape(carts, ENDPOINTS.carts.response).errors[0], /datePurchased: erwartet Datum/);
    });

    test('null nur bei nullable Feldern, unbekannter Enum-Wert wird erkannt', () => {
        const cart = {
            id: 1, title: 'T', amount: 1, datePurchased: '2026-09-01', groupId: 1, userDto: { id: 1 }, categoryDto: { id: 1 },
            recurrenceType: 'HOURLY', hasActiveTemplate: false, templateId: null, nextExecutionDate: null, settlementId: null
        };
        assert.match(checkShape([cart], ENDPOINTS.carts.response).errors[0], /recurrenceType: erwartet einen von/);
        cart.recurrenceType = 'NONE';
        cart.title = null;
        assert.deepEqual(checkShape([cart], ENDPOINTS.carts.response).errors, ['$[0].title: ist null']);
    });

    test('leere Arrays sind gültig, ihre Elementfelder aber nicht beobachtet', () => {
        assert.deepEqual(checkShape([], ENDPOINTS.shoppingLists.response), { errors: [], unobserved: ['$[]'] });
        assert.deepEqual(checkShape([{ id: 1, name: 'L', shoppingItems: [] }], ENDPOINTS.shoppingLists.response).unobserved,
            ['$[0].shoppingItems[]']);
    });

    test('assertShape bricht mit ContractError ab', () => {
        assert.throws(() => assertShape('spendings', {}, spendings), ContractError);
    });

    test('Evidence: ausgeführt, Elementfelder beobachtet, offen', () => {
        const evidence = new Evidence();
        evidence.record('carts', 200, ['$[]']);
        evidence.record('members', 200, []);
        const rows = evidence.report(['carts', 'members', 'statistics']);
        assert.deepEqual(rows.map(r => [r.endpointKey, r.level]), [
            ['carts', 'ausgeführt'], ['members', 'Elementfelder beobachtet'], ['statistics', 'offen']
        ]);
        evidence.record('carts', 200, []);
        assert.equal(evidence.report(['carts'])[0].level, 'Elementfelder beobachtet');
    });
});
