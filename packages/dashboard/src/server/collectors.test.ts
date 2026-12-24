import { expect, test } from 'bun:test';

import {
  evaluateSystemConditions,
  issueCode,
  NOW,
  openGeneration,
  purgeSystem,
  push,
  recordListening,
  redeemCode,
  report,
  startHub,
  storeToken,
  SYSTEM_CONDITION_THRESHOLDS,
  timeline,
  unpair,
} from '@heimdall/hub/testing';
import type { Hub } from '@heimdall/hub/testing';

import { collectorGroups, collectorState, namesIn } from '../lib/collectors.ts';
import { readCollectors } from './collectors.ts';

const MINUTE = 60_000;

const stateOf = async (h: Hub, system: string, now: number) => {
  const read = await readCollectors(h.db.sql, now);
  const row = read.collectors.find((r) => r.name === system);
  return row === undefined ? undefined : collectorState(row, now);
};

test('every Pairing code is listed by System, expiry and id, a replacement stays with its System, and no code or token is read', async () => {
  await using h = await startHub();
  h.clock.now = NOW + MINUTE;
  await push(h.hub, report('server-1', [NOW]), { token: 'server-token' });

  const issuedAt = NOW + 2 * MINUTE;
  const secrets: string[] = ['server-token', 'laptop-token'];
  const ids = new Map<string, string>();
  for (const [i, system] of ['server-1', 'nas-1', 'laptop-2', 'server-3', 'media-2'].entries()) {
    // oxlint-disable-next-line no-await-in-loop -- issued one after another.
    const { code, id } = await issueCode(h.db.sql, { now: issuedAt - i * MINUTE, system });
    secrets.push(code);
    ids.set(system, id);
  }
  // A code past its expiry is not waiting.
  await issueCode(h.db.sql, { now: NOW - 20 * MINUTE, system: 'gone-1' });

  const read = await readCollectors(h.db.sql, issuedAt);
  expect(read.newSystemCodes.map((c) => [c.system, (c.expiresAt - issuedAt) / MINUTE])).toEqual([
    ['media-2', 6],
    ['server-3', 7],
    ['laptop-2', 8],
    ['nas-1', 9],
  ]);
  const server = read.collectors.find((r) => r.name === 'server-1');
  expect(server?.replacementExpiresAt).toBe(issuedAt + 10 * MINUTE);
  expect(server?.replacementId).toBe(ids.get('server-1'));
  expect(read.newSystemCodes.map(({ id }) => id)).toEqual(
    ['media-2', 'server-3', 'laptop-2', 'nas-1'].map((system) => ids.get(system) ?? ''),
  );
  expect(server?.firstReport).toEqual({ at: NOW + MINUTE, kind: 'at' });
  const [pairing] = await h.db.sql`
    SELECT id::text FROM paired_systems WHERE system = 'server-1'`;
  expect(server?.pairingId).toBe(pairing.id);
  expect(collectorState(server!, NOW + 2 * MINUTE)).toBe('reporting');

  const payload = JSON.stringify(read);
  for (const secret of secrets) {
    expect(payload).not.toContain(secret);
  }
  expect(payload).not.toMatch(/hash/iu);
});

test('the silence that holds a paired System’s alerts is read with its end, and one that ended is not', async () => {
  await using h = await startHub();
  await h.db.sql`INSERT INTO silences (system, until, created_at) VALUES
    ('server-1', ${new Date(NOW + MINUTE)}, now()), ('laptop-1', ${new Date(NOW)}, now())`;
  const read = await readCollectors(h.db.sql, NOW);
  expect(read.collectors.map(({ name, silencedUntil }) => [name, silencedUntil])).toEqual([
    ['laptop-1', undefined],
    ['server-1', NOW + MINUTE],
  ]);
});

test('a new pairing with only a rejected Report or a transcript upload awaits its first Report, and unpaired history is apart', async () => {
  await using h = await startHub();
  const at = NOW + 2 * MINUTE;
  h.clock.now = at;
  const { code } = await issueCode(h.db.sql, { now: NOW, system: 'pi-1' });
  const pairing = await redeemCode(h.db.sql, { code, now: NOW + MINUTE });
  expect(
    (await push(h.hub, { not: 'a report' }, { token: pairing?.token ?? 'missing' })).status,
  ).toBe(422);
  await openGeneration(
    h.hub,
    { path: 'my-project/a.jsonl', source: 'claude-code' },
    { token: 'laptop-token' },
  );
  await storeToken(h.db.sql, { pairedAt: NOW - 90 * MINUTE, system: 'old-1', token: 'old' });
  h.clock.now = NOW - 80 * MINUTE;
  await push(h.hub, report('old-1', [NOW - 80 * MINUTE]), { token: 'old' });
  await unpair(h.db.sql, 'old-1');

  const read = await readCollectors(h.db.sql, at);
  const byName = new Map(read.collectors.map((r) => [r.name, r]));
  expect(byName.get('pi-1')).toMatchObject({
    firstReport: { kind: 'pending' },
    lastReportAt: undefined,
    lastSeenAt: at,
    pairedAt: NOW + MINUTE,
    rejected: { level: 'alert' },
  });
  expect(byName.get('laptop-1')).toMatchObject({
    firstReport: { kind: 'pending' },
    lastSeenAt: at,
    rejected: undefined,
  });
  expect(byName.get('old-1')).toMatchObject({
    firstReport: undefined,
    lastReportAt: NOW - 80 * MINUTE,
    pairedAt: undefined,
    pairingId: undefined,
  });
  expect(
    collectorGroups(read).map((g) => ({
      key: g.key,
      names: g.key === 'codes' ? [] : namesIn(g),
    })),
  ).toEqual([
    { key: 'attention', names: ['laptop-1', 'pi-1', 'server-1'] },
    { key: 'unpaired', names: ['old-1'] },
  ]);
});

test('a System quiet through a Hub outage is not stale while the Hub holds judgment, then follows the Hub’s Condition', async () => {
  await using h = await startHub();
  h.clock.now = NOW;
  await push(h.hub, report('server-1', [NOW]), { token: 'server-token' });
  await push(h.hub, report('laptop-1', [NOW]), { token: 'laptop-token' });
  await recordListening(h.db.sql, NOW);
  // The Hub is down from NOW until 30 minutes later, then listens every minute.
  const back = NOW + 30 * MINUTE;
  const evaluate = (now: number) =>
    evaluateSystemConditions(h.db.sql, () => now, SYSTEM_CONDITION_THRESHOLDS);
  for (let t = back; t <= back + 11 * MINUTE; t += MINUTE) {
    // oxlint-disable-next-line no-await-in-loop -- listening, minute by minute.
    await recordListening(h.db.sql, t);
    // laptop-1 reports again once the Hub is back; server-1 stays quiet.
    h.clock.now = t;
    // oxlint-disable-next-line no-await-in-loop -- in order.
    await push(h.hub, report('laptop-1', [t]), { token: 'laptop-token' });
    // oxlint-disable-next-line no-await-in-loop -- in order.
    await evaluate(t);
    if (t === back + 5 * MINUTE) {
      // oxlint-disable-next-line no-await-in-loop -- one check mid-hold.
      expect(await stateOf(h, 'server-1', t)).toBe('quiet');
    }
  }
  const after = back + 11 * MINUTE;
  expect(await stateOf(h, 'server-1', after)).toBe('stale');
  expect(await stateOf(h, 'laptop-1', after)).toBe('reporting');
  const read = await readCollectors(h.db.sql, after);
  expect(read.collectors.find((r) => r.name === 'server-1')?.stale).toMatchObject({
    level: 'alert',
    raisedAt: after,
  });
});

test('a first Report from before the current pairing began, left by an older Hub’s redemption, is unknown', async () => {
  await using h = await startHub();
  h.clock.now = NOW + MINUTE;
  await push(h.hub, report('server-1', [NOW]), { token: 'server-token' });
  // An older Hub redeems a replacement code: it moves paired_at and leaves first_report_at.
  await h.db.sql`UPDATE paired_systems SET paired_at = ${new Date(NOW + 60 * MINUTE)}
    WHERE system = 'server-1'`;

  const read = await readCollectors(h.db.sql, NOW + 62 * MINUTE);
  expect(read.collectors.find((r) => r.name === 'server-1')).toMatchObject({
    firstReport: { kind: 'unknown' },
    pairedAt: NOW + 60 * MINUTE,
  });
});

test('an unpaired System tells who unpaired it when and what its Vitals span, and a purged one what is kept', async () => {
  await using h = await startHub();
  const { sql } = h.db;
  await push(h.hub, report('laptop-1', [NOW - 60 * MINUTE, NOW]), { token: 'laptop-token' });
  await push(h.hub, report('server-1', [NOW]), { token: 'server-token' });
  for (const [system, id] of [
    ['laptop-1', 's1'],
    ['server-1', 's2'],
    // Purged before the Hub recorded it.
    ['older-1', 's3'],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one Session at a time.
    await timeline(NOW).addSession(sql, { id, requests: [1, 2], system });
  }
  await sql`UPDATE transcript_generations SET stored_bytes = 700`;
  await unpair(sql, 'laptop-1', NOW + MINUTE);
  await unpair(sql, 'server-1', NOW + MINUTE);
  await purgeSystem(sql, { system: 'server-1', transcripts: false });

  const cli = { kind: 'cli', name: null } as const;
  const read = await readCollectors(sql, NOW + 2 * MINUTE);
  expect(read.retired).toEqual([
    {
      history: { from: NOW - 60 * MINUTE, to: NOW },
      name: 'laptop-1',
      unpaired: { at: NOW + MINUTE, by: cli },
    },
  ]);
  expect(read.purged).toEqual([
    { bytes: 700, files: 1, name: 'older-1', purged: undefined, sessions: 1 },
    { bytes: 700, files: 1, name: 'server-1', purged: { at: NOW, by: cli }, sessions: 1 },
  ]);
  expect(read.purges).toMatchObject([{ by: cli, outcome: 'applied', system: 'server-1' }]);

  await purgeSystem(sql, { system: 'server-1', transcripts: true });
  const after = await readCollectors(sql, NOW + 2 * MINUTE);
  expect(after.purged.map(({ name }) => name)).toEqual(['older-1']);
  expect(after.purges).toMatchObject([{ outcome: 'applied', system: 'server-1' }]);
});
