import { expect, test } from 'bun:test';

import type { SQL } from 'bun';

import { migrate, MIGRATIONS } from './migrations.ts';
import { storeReport } from './store.ts';
import { issue, NOW, openGeneration, push, redeem, report, startHub } from './testing/hub.ts';
import type { Hub } from './testing/hub.ts';
import { testDatabase } from './testing/postgres.ts';
import { digest } from './tokens.ts';

const MINUTE = 60_000;

// The time `minutes` after NOW.
const at = (minutes: number) => new Date(NOW + minutes * MINUTE);

// What the Hub holds of a System's current pairing and its Reports.
const pairing = async (h: Hub, system: string) => {
  const [row]: {
    first_report_at: Date | null;
    first_report_unknown: boolean;
    last_report_at: Date | null;
  }[] = await h.db.sql`
    SELECT p.first_report_at, p.first_report_unknown, s.last_report_at
    FROM paired_systems p LEFT JOIN systems s ON s.name = p.system
    WHERE p.system = ${system}`;
  return {
    first: row?.first_report_at?.getTime() ?? null,
    last: row?.last_report_at?.getTime() ?? null,
    unknown: row?.first_report_unknown,
  };
};

// Redeems a new code for `system` at the Hub's current time and answers the token.
const pairAgain = async (h: Hub, system: string) => {
  const response = await redeem(h.hub, { code: await issue(h, system) });
  expect(response.status).toBe(200);
  return ((await response.json()) as { token: string }).token;
};

test('the first accepted Report of a pairing is recorded once, and later Reports only move the last', async () => {
  await using h = await startHub();
  expect(await pairing(h, 'server-1')).toEqual({ first: null, last: null, unknown: false });

  h.clock.now = NOW + MINUTE;
  expect((await push(h.hub, report('server-1', [NOW]), { token: 'server-token' })).status).toBe(
    200,
  );
  h.clock.now = NOW + 2 * MINUTE;
  // The same Report sent again is a retry: it moves the last accepted Report only.
  await push(h.hub, report('server-1', [NOW]), { token: 'server-token' });

  expect(await pairing(h, 'server-1')).toEqual({
    first: NOW + MINUTE,
    last: NOW + 2 * MINUTE,
    unknown: false,
  });
});

test('a rejected Report or a transcript upload moves Last seen but records no accepted Report', async () => {
  await using h = await startHub();
  h.clock.now = NOW + MINUTE;
  expect((await push(h.hub, { not: 'a report' }, { token: 'server-token' })).status).toBe(422);
  expect(
    (
      await openGeneration(
        h.hub,
        { path: 'my-project/a.jsonl', source: 'claude-code' },
        { token: 'laptop-token' },
      )
    ).status,
  ).toBe(201);

  const seen: { name: string; last_seen_at: Date }[] = await h.db
    .sql`SELECT name, last_seen_at FROM systems ORDER BY name`;
  expect(seen.map((s) => s.name)).toEqual(['laptop-1', 'server-1']);
  expect(await pairing(h, 'server-1')).toEqual({ first: null, last: null, unknown: false });
  expect(await pairing(h, 'laptop-1')).toEqual({ first: null, last: null, unknown: false });
});

test('redeeming a replacement code starts the pairing over, and its own first Report is recorded', async () => {
  await using h = await startHub();
  h.clock.now = NOW + MINUTE;
  await push(h.hub, report('server-1', [NOW]), { token: 'server-token' });

  h.clock.now = NOW + 10 * MINUTE;
  const token = await pairAgain(h, 'server-1');
  expect(await pairing(h, 'server-1')).toEqual({
    first: null,
    last: NOW + MINUTE,
    unknown: false,
  });

  h.clock.now = NOW + 11 * MINUTE;
  await push(h.hub, report('server-1', [NOW + 11 * MINUTE]), { token });
  expect(await pairing(h, 'server-1')).toEqual({
    first: NOW + 11 * MINUTE,
    last: NOW + 11 * MINUTE,
    unknown: false,
  });
});

// What an older Hub, from before first Reports were recorded, does on the
// same database: its redemption replaces the token and paired_at only, and an
// accepted Report moves Last seen and the clock offset but not the last
// accepted Report.
const olderHubRedeems = (h: Hub, system: string, pairedAt: number, token: string) => h.db.sql`
  INSERT INTO paired_systems (system, token_hash, paired_at)
  VALUES (${system}, ${digest(token)}, ${new Date(pairedAt)})
  ON CONFLICT (system) DO UPDATE SET
    token_hash = excluded.token_hash,
    paired_at = excluded.paired_at`;
const olderHubAccepts = (h: Hub, system: string, receivedAt: number) => h.db.sql`
  INSERT INTO systems (name, last_seen_at, collector_platform, clock_offset_ms, clock_offset_at)
  VALUES (${system}, ${new Date(receivedAt)}, 'linux', 0, ${new Date(receivedAt)})
  ON CONFLICT (name) DO UPDATE SET
    last_seen_at = GREATEST(systems.last_seen_at, excluded.last_seen_at),
    clock_offset_ms = excluded.clock_offset_ms,
    clock_offset_at = excluded.clock_offset_at`;

test("a first Report from before a pairing an older Hub redeemed gives way to that pairing's own first", async () => {
  await using h = await startHub();
  h.clock.now = NOW + MINUTE;
  await push(h.hub, report('server-1', [NOW]), { token: 'server-token' });
  await olderHubRedeems(h, 'server-1', NOW + 60 * MINUTE, 'new-token');

  h.clock.now = NOW + 61 * MINUTE;
  await push(h.hub, report('server-1', [NOW + 61 * MINUTE]), { token: 'new-token' });
  expect(await pairing(h, 'server-1')).toEqual({
    first: NOW + 61 * MINUTE,
    last: NOW + 61 * MINUTE,
    unknown: false,
  });
});

test('a pairing whose first Report an older Hub accepted has an unknown first Report', async () => {
  await using h = await startHub();
  // A new System the older Hub paired and heard from first.
  await olderHubRedeems(h, 'pi-1', NOW, 'pi-token');
  await olderHubAccepts(h, 'pi-1', NOW + MINUTE);
  // A System this Hub heard from, re-paired and then heard from by the older Hub.
  h.clock.now = NOW + MINUTE;
  await push(h.hub, report('server-1', [NOW]), { token: 'server-token' });
  await olderHubRedeems(h, 'server-1', NOW + 60 * MINUTE, 'new-token');
  await olderHubAccepts(h, 'server-1', NOW + 61 * MINUTE);

  h.clock.now = NOW + 90 * MINUTE;
  await push(h.hub, report('pi-1', [NOW + 90 * MINUTE]), { token: 'pi-token' });
  await push(h.hub, report('server-1', [NOW + 90 * MINUTE]), { token: 'new-token' });
  for (const system of ['pi-1', 'server-1']) {
    // oxlint-disable-next-line no-await-in-loop -- one System at a time.
    expect(await pairing(h, system)).toEqual({
      first: null,
      last: NOW + 90 * MINUTE,
      unknown: true,
    });
  }
});

// Resolves once `count` sessions wait for a lock.
const lockWaits = async (sql: SQL, count: number) => {
  const deadline = Date.now() + 5000;
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- polls until the sessions block.
    const [row]: { n: number }[] = await sql`
      SELECT count(*)::int AS n FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'
    `;
    if ((row?.n ?? 0) >= count) {
      return;
    }
    if (Date.now() > deadline) {
      throw new Error(`Fewer than ${String(count)} sessions wait for a lock.`);
    }
    // oxlint-disable-next-line no-await-in-loop -- polls until the sessions block.
    await Bun.sleep(10);
  }
};

test('a Report under the old token is not the first accepted Report of the pairing that replaced it', async () => {
  await using h = await startHub();
  h.clock.now = NOW + MINUTE;
  await push(h.hub, report('server-1', [NOW]), { token: 'server-token' });
  const code = await issue(h, 'server-1');

  // Row locks only order the steps. The redemption reads its clock and waits
  // on the code; the old Collector's Report authenticates under the old token
  // a second later and waits on the System; the redemption commits first.
  const codeLock = await h.db.sql.reserve();
  await codeLock`BEGIN`;
  await codeLock`SELECT 1 FROM pairing_codes WHERE system = 'server-1' FOR UPDATE`;
  const systemLock = await h.db.sql.reserve();
  await systemLock`BEGIN`;
  await systemLock`SELECT 1 FROM systems WHERE name = 'server-1' FOR UPDATE`;

  h.clock.now = NOW + 10 * MINUTE;
  const redeemed = redeem(h.hub, { code });
  await lockWaits(h.db.sql, 1);
  h.clock.now = NOW + 10 * MINUTE + 1000;
  const pushed = push(h.hub, report('server-1', [NOW + 10 * MINUTE]), { token: 'server-token' });
  await lockWaits(h.db.sql, 2);
  await codeLock`COMMIT`;
  await codeLock.release();
  const response = await redeemed;
  expect(response.status).toBe(200);
  await systemLock`COMMIT`;
  await systemLock.release();
  expect((await pushed).status).toBe(200);

  expect(await pairing(h, 'server-1')).toEqual({
    first: null,
    last: NOW + 10 * MINUTE + 1000,
    unknown: false,
  });

  // This Hub accepted that Report, so the new pairing's own first stays known.
  const { token } = (await response.json()) as { token: string };
  h.clock.now = NOW + 11 * MINUTE;
  await push(h.hub, report('server-1', [NOW + 11 * MINUTE]), { token });
  expect(await pairing(h, 'server-1')).toEqual({
    first: NOW + 11 * MINUTE,
    last: NOW + 11 * MINUTE,
    unknown: false,
  });
});

test('pairings older than the recording are unknown once an accepted Report came, and the last accepted Report comes from the clock offset', async () => {
  await using db = await testDatabase();
  await migrate(
    db.sql,
    MIGRATIONS.filter(({ version }) => version < 67),
  );
  // The Hub began measuring clock offsets, which only accepted Reports do, at -100.
  await db.sql`UPDATE schema_migrations SET applied_at = ${at(-100)} WHERE version = 33`;
  await db.sql`INSERT INTO paired_systems (system, token_hash, paired_at) VALUES
    ('server-1', 'a'::bytea, ${at(0)}), ('laptop-1', 'b'::bytea, ${at(0)}),
    ('server-2', 'c'::bytea, ${at(10)}), ('pi-1', ${digest('pi-token')}, ${at(0)}),
    ('server-3', 'd'::bytea, ${at(-200)})`;
  // server-1 reported since pairing; laptop-1 was heard only by a rejection;
  // server-2 was last heard before its current pairing began; pi-1 reported
  // under the pairing before and was heard since only by a transcript upload;
  // server-3 was paired and last heard before the Hub measured clock offsets.
  await db.sql`INSERT INTO systems (name, last_seen_at, clock_offset_ms, clock_offset_at) VALUES
    ('server-1', ${at(2)}, 100, ${at(2)}), ('laptop-1', ${at(3)}, NULL, NULL),
    ('server-2', ${at(5)}, 0, ${at(5)}), ('old-1', ${at(-60)}, 0, ${at(-60)}),
    ('pi-1', ${at(3)}, 0, ${at(-30)}), ('server-3', ${at(-150)}, NULL, NULL)`;

  await migrate(db.sql);

  expect(
    await db.sql`SELECT p.system, p.first_report_at, p.first_report_unknown
      FROM paired_systems p ORDER BY p.system`,
  ).toEqual([
    { first_report_at: null, first_report_unknown: false, system: 'laptop-1' },
    { first_report_at: null, first_report_unknown: false, system: 'pi-1' },
    { first_report_at: null, first_report_unknown: true, system: 'server-1' },
    { first_report_at: null, first_report_unknown: false, system: 'server-2' },
    { first_report_at: null, first_report_unknown: true, system: 'server-3' },
  ]);
  expect(await db.sql`SELECT name, last_report_at FROM systems ORDER BY name`).toEqual([
    { last_report_at: null, name: 'laptop-1' },
    { last_report_at: at(-60), name: 'old-1' },
    { last_report_at: at(-30), name: 'pi-1' },
    { last_report_at: at(2), name: 'server-1' },
    { last_report_at: at(5), name: 'server-2' },
    { last_report_at: null, name: 'server-3' },
  ]);

  // An unknown first Report stays unknown however many Reports follow; a
  // known wait ends with the next accepted Report.
  for (const [system, token] of [
    ['server-1', 'server-token'],
    ['pi-1', 'pi-token'],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one Report per System, in turn.
    await storeReport(db.sql, {
      onWarn: () => {},
      receivedAt: NOW + 20 * MINUTE,
      report: report(system, [NOW]),
      token,
    });
  }
  expect(
    await db.sql`SELECT system, first_report_at, first_report_unknown FROM paired_systems
      WHERE system IN ('server-1', 'pi-1') ORDER BY system`,
  ).toEqual([
    { first_report_at: at(20), first_report_unknown: false, system: 'pi-1' },
    { first_report_at: null, first_report_unknown: true, system: 'server-1' },
  ]);
});
