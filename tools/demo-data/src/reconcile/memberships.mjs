// Mitgliedschaften (DIV-147, Plan 3.3/3.6): Beitritt per Einladungscode über den bestehenden Pfad, danach Widerruf
// der Einladung; anschließend der lokale SQL-Schritt auf den Gruppenbeginn mit REST-Gegenprobe.
// GET …/invitation wird bewusst nie aufgerufen (kann eine Einladung widerrufen).

import { ApiError } from '../api-client.mjs';
import { backdateMembership } from '../membership-backdate.mjs';
import { ReconcileError } from './writer.mjs';

export const memberKey = (group, userKey) => `member.${group.key}.${userKey}`;
export const backdateKey = (group, userKey) => `backdate.${group.key}.${userKey}`;

const dayOf = instant => new Date(instant).toISOString().slice(0, 10);

/**
 * @param {object} ctx clients, manifest, writer, dataset, log, sqlExecutor, dbLinked
 * @param {Record<string, { id: number|null, name: string|null }>} groups Ergebnis von reconcileGroups
 */
export async function reconcileMemberships(ctx, groups) {
    const { clients, writer, dataset } = ctx;
    const ben = clients.ben;
    for (const group of dataset.groups) {
        const { id: groupId, name } = groups[group.key];
        if (groupId === null) {
            // nur im Dry-run: Gruppe würde erst angelegt
            for (const u of group.members) {
                await writer.run({ key: memberKey(group, u), op: 'join', describe: `${u} tritt ${group.key} per Einladung bei (nach Anlage)` }, null);
                await writer.run({ key: backdateKey(group, u), op: 'backdate', describe: `Lokale DB-Anpassung: Beginn von ${u} in ${group.key} auf ${group.startDate}` }, null);
            }
            continue;
        }
        const members = await ben.call('members', { params: { groupId } });
        if (members.ownerId !== ben.userId) throw new ReconcileError(`Gruppe ${group.key}: Owner ist nicht Ben`);
        const memberIds = new Set(members.members.map(m => m.id));

        for (const u of group.members) {
            const key = memberKey(group, u);
            const isMember = memberIds.has(clients[u].userId);
            if (ctx.manifest.hasObject(key)) {
                if (!isMember) throw new ReconcileError(`Gruppe ${group.key}: ${u} ist nicht mehr Mitglied`);
                continue;
            }
            if (!writer.pendingFor(key) && isMember) {
                throw new ReconcileError(`Gruppe ${group.key}: ${u} ist Mitglied, ohne dass ein Beitritt im Journal steht`);
            }
            await writer.run({
                key, op: 'join', group: group.key, target: { user: u },
                describe: isMember
                    ? `Gruppe ${group.key}: ${u} ist bereits beigetreten, Einladung widerrufen`
                    : `Gruppe ${group.key}: Einladung erzeugen, ${u} tritt bei, Einladung widerrufen`
            }, async () => {
                if (!isMember) {
                    const invitation = await ben.call('invitationCreate', { params: { groupId } });
                    try {
                        const joined = await clients[u].call('invitationAccept', { body: { code: invitation.code } });
                        if (joined.id !== groupId) throw new ReconcileError(`Einladung führte ${u} in Gruppe ${joined.id} statt ${groupId}`);
                    } catch (e) {
                        if (!(e instanceof ApiError && e.code === 'MEMBER_ALREADY_EXISTS')) throw e;
                    }
                }
                await ben.call('invitationRevoke', { params: { groupId } });
            }, () => ({ joined: true }));
            if (!writer.dryRun) memberIds.add(clients[u].userId);
        }

        for (const u of group.members) {
            await backdate(ctx, group, groupId, name, u, memberIds.has(clients[u].userId));
        }
    }
}

async function backdate(ctx, group, groupId, groupName, u, isMember) {
    const { clients, writer } = ctx;
    const key = backdateKey(group, u);
    const describe = `Lokale DB-Anpassung (SQL im Container): Mitgliedschaftsbeginn von ${u} in ${group.key} auf ${group.startDate}`;
    if (!isMember) {
        // nur im Dry-run möglich: Beitritt steht noch aus
        await writer.run({ key, op: 'backdate', describe: `${describe} (nach Beitritt)` }, null);
        return;
    }
    const client = clients[u];
    const readStart = async () => {
        const entries = (await client.call('history', { params: { groupId } })).filter(h => h.userId === client.userId);
        if (entries.length !== 1 || entries[0].endDate !== null) {
            throw new ReconcileError(`Gruppe ${group.key}: ${u} hat ${entries.length} Mitgliedschaftseinträge bzw. eine beendete Mitgliedschaft`);
        }
        return dayOf(entries[0].startDate);
    };
    const start = await readStart();
    if (start === group.startDate) {
        if (writer.pendingFor(key)) writer.settle({ key, op: 'backdate', describe: `Gruppe ${group.key}: Beginn von ${u} ist bereits ${start}` }, { startDate: start });
        return;
    }
    if (start < group.startDate) {
        throw new ReconcileError(`Gruppe ${group.key}: Mitgliedschaft von ${u} beginnt ${start}, vor dem Gruppenbeginn`);
    }
    if (!ctx.dbLinked) throw new ReconcileError('SQL-Schritt ohne erfolgreiche DB-Zuordnungsprüfung');
    await writer.run({ key, op: 'backdate', group: group.key, target: { user: u, startDate: group.startDate }, describe }, async () => {
        await backdateMembership({
            executor: ctx.sqlExecutor, groupId, ownerId: clients[group.owner].userId, userId: client.userId,
            startDate: group.startDate, groupName
        });
        const after = await readStart();
        if (after !== group.startDate) {
            throw new ReconcileError(`REST-Gegenprobe: Mitgliedschaft von ${u} in ${group.key} beginnt ${after} statt ${group.startDate}`);
        }
    }, () => ({ startDate: group.startDate }));
}
