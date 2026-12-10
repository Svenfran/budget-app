// Erwartete Werte aus den Einzelbeträgen in Cent (DIV-147, Plan 3.7). Reine Funktionen; die Saldenrundung bildet
// CostShareCalculator.roundBalances nach (exakte Brüche, Floor, größter Rest, Gleichstand: Schuldner, kleinere Id).

/** API-Betrag (Zahl mit höchstens zwei Nachkommastellen) in Cent. */
export function toCents(amount) {
    return Math.round(amount * 100);
}

export function formatCents(cents) {
    const sign = cents < 0 ? '-' : '';
    const abs = Math.abs(cents);
    return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

const gcd = (a, b) => (b === 0n ? (a < 0n ? -a : a) : gcd(b, a % b));
const floorDivMod = (value, divisor) => {
    const r = ((value % divisor) + divisor) % divisor;
    return [(value - r) / divisor, r];
};

/** Kleinstes gemeinsames Vielfaches der Teilnehmerzahlen (CostShareCalculator.commonDenominator). */
export function commonDenominator(counts) {
    let d = 1n;
    for (const c of counts) {
        if (c > 0) {
            const v = BigInt(c);
            d = (d / gcd(d, v)) * v;
        }
    }
    return d;
}

/**
 * Nachbildung von CostShareCalculator.roundBalances.
 * @param {{ userId: number, numerator: bigint }[]} entries exakte Salden als Zähler zum Nenner
 * @param {bigint} denominator
 * @returns {Map<number, number>} Saldo in Cent je User-Id
 */
export function roundBalances(entries, denominator) {
    const total = entries.reduce((s, e) => s + e.numerator, 0n);
    const rounded = new Map();
    const remainders = [];
    let floorSum = 0n;
    for (const e of entries) {
        const [q, r] = floorDivMod(e.numerator, denominator);
        rounded.set(e.userId, q);
        floorSum += q;
        remainders.push({ userId: e.userId, value: r, debtor: e.numerator < 0n });
    }
    const missing = floorDivMod(total, denominator)[0] - floorSum;
    remainders.sort((a, b) => {
        if (a.value !== b.value) return a.value > b.value ? -1 : 1;
        if (a.debtor !== b.debtor) return a.debtor ? -1 : 1;
        return a.userId - b.userId;
    });
    for (let i = 0n; i < missing; i++) {
        const id = remainders[Number(i)].userId;
        rounded.set(id, rounded.get(id) + 1n);
    }
    return new Map([...rounded].map(([id, cents]) => [id, Number(cents)]));
}

/** Beteiligte eines Kaufdatums: alle mit Mitgliedschaft start ≤ Datum ≤ end (SpendingsOverviewService). */
export function participantsAt(date, memberships) {
    return Object.entries(memberships)
        .filter(([, m]) => m.start <= date && (m.end == null || date <= m.end))
        .map(([userKey]) => userKey);
}

/** Mitgliedschaften laut Datensatz: Owner und Mitglieder ab Gruppenbeginn, offen (Entscheidung F1). */
export function datasetMemberships(group) {
    return Object.fromEntries([group.owner, ...group.members].map(k => [k, { start: group.startDate, end: null }]));
}

/**
 * Erwartete Kennzahlen einer Gruppe.
 * @param {object} group Gruppe aus dem Datensatz
 * @param {Record<string, number>} userIds User-Id je Nutzer-Schlüssel (für die Rundungsreihenfolge)
 * @param {Record<string, {start: string, end: string|null}>} [memberships]
 */
export function expectedFigures(group, userIds, memberships = datasetMemberships(group)) {
    const users = Object.keys(memberships);
    const participants = group.carts.map(c => participantsAt(c.date, memberships));
    participants.forEach((p, i) => {
        if (p.length === 0) throw new Error(`Ausgabe ${group.carts[i].key}: keine Beteiligten`);
    });
    const denominator = commonDenominator(participants.map(p => p.length));

    const paidCents = Object.fromEntries(users.map(u => [u, 0]));
    const shareNumerators = Object.fromEntries(users.map(u => [u, 0n]));
    const months = {};
    const categories = {};
    let totalCents = 0;
    group.carts.forEach((c, i) => {
        totalCents += c.amountCents;
        paidCents[c.payer] += c.amountCents;
        const share = BigInt(c.amountCents) * (denominator / BigInt(participants[i].length));
        for (const u of participants[i]) shareNumerators[u] += share;
        const month = c.date.slice(0, 7);
        months[month] = (months[month] ?? 0) + c.amountCents;
        categories[c.category] = (categories[c.category] ?? 0) + c.amountCents;
    });

    const exact = users.map(u => ({
        userKey: u, userId: userIds[u], numerator: BigInt(paidCents[u]) * denominator - shareNumerators[u]
    }));
    const roundedById = roundBalances(exact, denominator);
    const balanceCents = Object.fromEntries(exact.map(e => [e.userKey, roundedById.get(e.userId)]));
    const exactBalance = Object.fromEntries(exact.map(e => [e.userKey, { numerator: e.numerator, denominator }]));

    return {
        count: group.carts.length, totalCents, paidCents, balanceCents, exactBalance, months, categories,
        years: [...new Set(group.carts.map(c => Number(c.date.slice(0, 4))))].sort()
    };
}
