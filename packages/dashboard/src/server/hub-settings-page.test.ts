import { expect, test } from 'bun:test';

import {
  changeSettings,
  evaluateSystemConditions,
  LIMITS_AREA,
  lockWaits,
  NOW,
  push,
  report,
  startHub,
  storeToken,
  SYSTEM_CONDITION_THRESHOLDS,
} from '@heimdall/hub/testing';
import type { Hub } from '@heimdall/hub/testing';

import { readConditionDetail } from './condition-detail.ts';
import { readHubSettingsPage } from './hub-settings-page.ts';
import { MINUTE, started } from './hub-settings-testing.ts';
import { readSystemDetail } from './system-detail.ts';

type Edit = { field: string; system: string | null; value: number | null };

const change = (h: Hub, edits: Edit[], now = NOW) =>
  h.db.sql.begin((tx) =>
    changeSettings(tx, LIMITS_AREA, {
      actor: { id: '5', kind: 'client', name: 'agent' },
      edits,
      now,
      operation: 'change_condition_limits',
      section: undefined,
    }),
  );

const read = async (h: Hub, system?: string) => {
  const page = await readHubSettingsPage(h.db.sql, { now: NOW, system });
  if (page === undefined) {
    throw new Error('The page knows no such System.');
  }
  return page;
};

test('a limit somebody cleared says who and when, and a named System only narrows what is shown', async () => {
  await using h = await startHub();
  const limits = await started(h, {
    section: {
      systems: { 'laptop-1': { disk: { warning: 84 } }, 'server-9': { disk: { note: 60 } } },
    },
  });
  await change(h, [{ field: 'disk.warning', system: 'laptop-1', value: null }], NOW + MINUTE);
  await limits.refresh();

  const page = await read(h, 'server-1');
  expect(page.cleared).toEqual([
    {
      field: 'disk.warning',
      setAt: new Date(NOW + MINUTE).toISOString(),
      setBy: { id: '5', kind: 'client', name: 'agent' },
      system: 'laptop-1',
    },
  ]);
  expect(page.read.system).toBe('server-1');
  expect(page.read.conditionLimits.systems.map(({ system }) => system)).toEqual(['server-9']);
  expect(page.paired).toEqual(['laptop-1', 'server-1']);
  expect(page.systems).toEqual(['laptop-1', 'server-1', 'server-9']);
  expect(await readHubSettingsPage(h.db.sql, { now: NOW, system: 'nowhere-1' })).toBeUndefined();
});

test('a database of an older Hub, which counts no rows, still shows its windows', async () => {
  await using h = await startHub({ fresh: true });
  await h.db.sql`DROP TABLE kept_vitals CASCADE`;
  const page = await readHubSettingsPage(h.db.sql, { hasReach: true, now: NOW, system: undefined });
  expect(page?.reach).toBeUndefined();
  expect(page?.read.retention.rawVitalsDays).toBeDefined();
});

test('the page holds every System that sets its own, past the cap of an agent’s answer, in under a second', async () => {
  await using h = await startHub();
  const limits = await started(h);
  await change(
    h,
    Array.from({ length: 150 }, (_, i) =>
      ['disk.alert', 'clock.alert', 'cpu.percent'].map((field, n) => ({
        field,
        system: `server-${String(i)}`,
        value: [95, 400, 80][n] ?? 0,
      })),
    ).flat(),
  );
  await limits.refresh();
  const from = performance.now();
  const page = await read(h);
  const took = performance.now() - from;
  expect(page.read.conditionLimits.systems).toHaveLength(150);
  expect(page.read.conditionLimits.omitted.systems).toBe(0);
  expect(took).toBeLessThan(1000);
  if (process.env.SHOW_TIMES !== undefined) {
    console.info(`150 Systems: ${took.toFixed(0)} ms, ${String(JSON.stringify(page).length)} B`);
  }
});

test('after a change, a System’s charts and a Condition’s page draw the active limit, and its history stays', async () => {
  await using h = await startHub();
  await h.limits.start();
  const body = report('server-1', [NOW]);
  body.samples[0]?.disks.splice(0, body.samples[0].disks.length, {
    mount: '/',
    totalBytes: 1000,
    usedBytes: 860,
  });
  await push(h.hub, body, { token: 'server-token' });
  await evaluateSystemConditions(h.db.sql, () => NOW, {
    ...SYSTEM_CONDITION_THRESHOLDS,
    ...h.limits.current(),
  });
  const [condition]: { id: string }[] = await h.db
    .sql`SELECT id::text AS id FROM conditions WHERE system = 'server-1' AND level = 'warning'`;
  const detail = () =>
    readConditionDetail(h.db.sql, { id: condition?.id ?? '', name: 'server-1', now: NOW });
  const before = await detail();
  expect(before?.limits?.disk.warning).toBe(80);

  await change(h, [{ field: 'disk.warning', system: null, value: 77 }]);
  await h.limits.refresh();

  const after = await detail();
  expect(after?.limits?.disk.warning).toBe(77);
  expect(after?.transitions).toEqual(before?.transitions ?? []);
  expect(after?.transitions.length).toBeGreaterThan(0);
  const system = await readSystemDetail(h.db.sql, { name: 'server-1', now: NOW, range: '24h' });
  expect(system?.limitPercent?.disk.warning).toBe(77);
});

test('the page’s settings, cleared limits and paired Systems come from one snapshot while a change lands', async () => {
  await using h = await startHub();
  const limits = await started(h, {
    section: { systems: { 'laptop-1': { disk: { warning: 84 } } } },
  });
  const writer = await h.db.sql.reserve();
  // One connection runs the reader's statements in the order sent, so the
  // stored limits are read before it stops at the Hub's listening record.
  const reader = await h.db.sql.reserve();
  await writer.unsafe('BEGIN');
  await writer.unsafe('LOCK TABLE hub_listening IN ACCESS EXCLUSIVE MODE');
  let writing = true;
  const pending = readHubSettingsPage(reader, { now: NOW, system: undefined });
  try {
    await lockWaits(h.db.sql, 1);
    await change(h, [{ field: 'disk.warning', system: 'laptop-1', value: null }], NOW + MINUTE);
    await storeToken(h.db.sql, { pairedAt: NOW, system: 'edge-1', token: 'edge-token' });
    await writer.unsafe('COMMIT');
    writing = false;

    const page = await pending;
    expect(page).toMatchObject({ cleared: [], paired: ['laptop-1', 'server-1'] });
    expect(page?.read.conditionLimits.pairedSystems).toBe(2);
    await limits.refresh();
    const fresh = await read(h);
    expect(fresh.paired).toEqual(['edge-1', 'laptop-1', 'server-1']);
    expect(fresh.cleared).toHaveLength(1);
  } finally {
    if (writing) {
      await writer.unsafe('ROLLBACK');
    }
    await Promise.allSettled([pending]);
    await reader.release();
    await writer.release();
  }
});
