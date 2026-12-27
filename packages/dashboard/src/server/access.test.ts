import { expect, test } from 'bun:test';

import {
  approveDevice,
  createClient,
  issueApproval,
  NOW,
  operate,
  startHub,
} from '@heimdall/hub/testing';
import type { Hub } from '@heimdall/hub/testing';

import { ACCESS_MAX_CHANGES, ACCESS_MAX_CLIENTS, readAccess } from './access.ts';

const MINUTE = 60_000;

const issueFrom = async (h: Hub, token: string) => {
  const response = await operate(h.hub, ['POST', '/approval-codes'], { body: {}, token });
  return (await response.json()) as { approvalCode: { code: string; id: string } };
};

test('devices show who issued their code and their last use, waiting codes show their expiry, and no secret is read', async () => {
  await using h = await startHub();
  const desk = await approveDevice(h, 'Desk Firefox');
  const first = await issueFrom(h, desk.token);
  h.clock.now = NOW + MINUTE;
  const redeemed = await operate(h.hub, ['POST', '/devices'], {
    body: { code: first.approvalCode.code, name: 'iPhone' },
  });
  const { token } = (await redeemed.json()) as { token: string };
  await operate(h.hub, ['PUT', `/devices/${desk.id}/name`], {
    body: { name: 'Work' },
    token: desk.token,
  });
  const waiting = await issueFrom(h, desk.token);
  const cli = await issueApproval(h);

  const read = await readAccess(h.db.sql, { now: h.clock.now });

  expect(read?.devices).toMatchObject([
    {
      approvalCode: first.approvalCode.id,
      approvedAt: NOW + MINUTE,
      issuer: { id: desk.id, kind: 'device', name: 'Work' },
      lastUsedAt: undefined,
      name: 'iPhone',
    },
    { id: desk.id, issuer: { kind: 'cli' }, lastUsedAt: NOW, name: 'Work' },
  ]);
  expect(read?.waiting).toEqual([
    {
      expiresAt: NOW + 11 * MINUTE,
      id: waiting.approvalCode.id,
      issuer: { id: desk.id, kind: 'device', name: 'Work' },
    },
    { expiresAt: NOW + 11 * MINUTE, id: cli.id, issuer: { kind: 'cli' } },
  ]);
  expect(read?.changes[0]).toMatchObject({
    actor: { id: null, kind: 'cli', name: null },
    count: 1,
    operation: 'issue_approval_code',
    outcome: 'applied',
    target: { id: cli.id, kind: 'approval_code', name: null },
  });
  const payload = JSON.stringify(read);
  const codes = [first.approvalCode.code, waiting.approvalCode.code, cli.code];
  for (const secret of [token, desk.token, ...codes, ...codes.map((c) => c.replace('-', ''))]) {
    expect(payload).not.toContain(secret);
  }
  expect(payload).not.toMatch(/hash/iu);

  // The device that issued a code keeps its last name there once it is revoked,
  // and an expired code is not waiting.
  await operate(h.hub, ['DELETE', `/devices/${desk.id}`], { token });
  const later = await readAccess(h.db.sql, { now: NOW + 11 * MINUTE });
  expect(later?.devices).toMatchObject([{ issuer: { name: 'Work' }, name: 'iPhone' }]);
  expect(later?.waiting).toEqual([]);
});

test('clients show their grants, who created them and their last use, and none of their tokens is read', async () => {
  await using h = await startHub();
  const desk = await approveDevice(h, 'Desk Firefox');
  const agent = await createClient(h, desk, 'agent');
  h.clock.now = NOW + MINUTE;
  const provisioner = await createClient(h, desk, 'provisioner');
  await operate(h.hub, ['PUT', `/clients/${agent.id}/grants`], {
    body: { grants: ['silence', 'unpair'] },
    token: desk.token,
  });
  await operate(h.hub, ['GET', '/self'], { token: agent.token });
  // Refused, so the read names the client that asked.
  await operate(h.hub, ['DELETE', `/devices/${desk.id}`], { token: agent.token });

  const read = await readAccess(h.db.sql, { now: h.clock.now });

  const creator = { id: desk.id, kind: 'device' as const, name: 'Desk Firefox' };
  expect(read?.clients).toEqual([
    {
      createdAt: NOW + MINUTE,
      creator,
      grants: [],
      id: provisioner.id,
      lastUsedAt: undefined,
      name: 'provisioner',
      pairingCodes: [],
    },
    {
      createdAt: NOW,
      creator,
      grants: ['silence', 'unpair'],
      id: agent.id,
      lastUsedAt: NOW + MINUTE,
      name: 'agent',
      pairingCodes: [],
    },
  ]);
  expect(read?.changes[0]).toMatchObject({
    actor: { id: agent.id, kind: 'client', name: 'agent' },
    operation: 'revoke_device',
    outcome: 'refused',
    target: null,
  });
  const payload = JSON.stringify(read);
  for (const { token } of [agent, desk, provisioner]) {
    expect(payload).not.toContain(token);
  }
  expect(payload).not.toMatch(/hash/iu);
});

test('a device and a client each show the Systems whose waiting Pairing code they issued', async () => {
  await using h = await startHub();
  const desk = await approveDevice(h, 'Desk Firefox');
  const agent = await createClient(h, desk, 'agent');
  expect(agent.id).toBe(desk.id);
  await operate(h.hub, ['PUT', `/clients/${agent.id}/grants`], {
    body: { grants: ['pairing_codes'] },
    token: desk.token,
  });
  const issue = (token: string, system: string) =>
    operate(h.hub, ['POST', '/pairing-codes'], { body: { system }, token });
  await issue(agent.token, 'pi-1');
  h.clock.now = NOW + 10 * MINUTE;
  await issue(agent.token, 'server-1');
  await issue(agent.token, 'laptop-1');
  await issue(agent.token, 'nas-1');
  await issue(desk.token, 'nas-1');

  const read = await readAccess(h.db.sql, { now: h.clock.now });

  // An expired code and one that another caller replaced are nobody's to withdraw.
  expect(read?.clients[0]?.pairingCodes).toEqual(['laptop-1', 'server-1']);
  expect(read?.devices[0]?.pairingCodes).toEqual(['nas-1']);
});

test('clients past the cap are counted', async () => {
  await using h = await startHub();
  await h.db.sql`
    INSERT INTO clients (name, name_key, token_hash, creator_device, creator_name, created_at)
    SELECT 'c' || n, 'c' || n, sha256(n::text::bytea), 1, 'Desk Firefox', ${new Date(NOW)}
    FROM generate_series(1, ${ACCESS_MAX_CLIENTS + 2}) n`;
  const read = await readAccess(h.db.sql, { now: NOW });
  expect([read?.clients.length, read?.omitted.clients]).toEqual([ACCESS_MAX_CLIENTS, 2]);
});

test('change records come newest first in pages that count the older ones, and none repeats', async () => {
  await using h = await startHub();
  const total = ACCESS_MAX_CHANGES + 3;
  for (let i = 0; i < total; i += 1) {
    // Pairs share a time, so the id has to order them.
    h.clock.now = NOW + Math.floor(i / 2) * MINUTE;
    // oxlint-disable-next-line no-await-in-loop -- one after another.
    await issueApproval(h);
  }
  const first = await readAccess(h.db.sql, { now: h.clock.now });
  expect(first?.changes).toHaveLength(ACCESS_MAX_CHANGES);
  expect(first?.omitted.changes).toBe(3);
  const second = await readAccess(h.db.sql, { after: first?.next, now: h.clock.now });
  expect([second?.changes.length, second?.omitted.changes, second?.next]).toEqual([
    3,
    0,
    undefined,
  ]);
  const ids = [...(first?.changes ?? []), ...(second?.changes ?? [])].map(({ id }) => Number(id));
  expect(new Set(ids).size).toBe(total);
  expect(ids).toEqual(ids.toSorted((a, b) => b - a));
});

test('a Hub that predates approval reads as unknown, not as no devices', async () => {
  await using h = await startHub({ fresh: true });
  await h.db.sql`DROP TABLE approval_codes, approved_devices, change_records, clients`;
  expect(await readAccess(h.db.sql, { now: NOW })).toBeUndefined();
});
