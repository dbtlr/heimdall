import { expect, test } from 'bun:test';

import {
  checkedUpstream as hubChecksUpstream,
  deliverAlerts,
  hubStatusRecorder,
  issueCode,
  NOW,
  push,
  recordListening,
  report,
  startHub,
} from '@heimdall/hub/testing';
import type { Hub } from '@heimdall/hub/testing';
import type { SQL } from 'bun';

import { hubVerdict } from '../components/hub-status.tsx';
import { phraseText } from '../lib/phrase.ts';
import type { Phrase } from '../lib/phrase.ts';
import type { HubStatus } from './hub-status-types.ts';
import { checkedUpstream, readHubStatus, readHubVersion } from './hub-status.ts';

const ZONE = 'UTC';
const text = (phrase: Phrase | undefined) => (phrase === undefined ? '' : phraseText(phrase, ZONE));
const row = (status: HubStatus, part: string) => {
  const found = status.checks.find((c) => c.part === part);
  return { detail: text(found?.detail), state: found?.state, text: text(found?.text) };
};
const tableOf = (status: HubStatus, title: string) =>
  [...status.tables, ...status.details].find((t) => t.title === title);
const partsWarning = (status: HubStatus) =>
  status.checks.filter((c) => c.state === 'warning').map((c) => c.part);

const SCHEDULES = {
  conditions: { budget_ms: 30_000, interval_ms: 60_000 },
  delivery: { budget_ms: 30_000, interval_ms: 30_000 },
  listening: { budget_ms: 30_000, interval_ms: 30_000 },
  parse: { budget_ms: 30_000, interval_ms: 15_000 },
  prices: { budget_ms: 180_000, interval_ms: 3_600_000 },
  prune: { budget_ms: 30_000, interval_ms: 3_600_000 },
  refresh: { budget_ms: 40_000, interval_ms: 15_000 },
  upstreams: { budget_ms: 30_000, interval_ms: 300_000 },
};

type PassName = keyof typeof SCHEDULES;
const PASSES = Object.keys(SCHEDULES) as PassName[];

const runningHub = async (
  h: Hub,
  { delivery = true, runs = {} }: { delivery?: boolean; runs?: Record<string, object> } = {},
) => {
  await push(h.hub, report('server-1', [NOW]), { token: 'server-token' });
  await push(h.hub, report('laptop-1', [NOW]), { token: 'laptop-token' });
  const lastRuns = Object.fromEntries(
    Object.entries(SCHEDULES)
      .filter(([name]) => delivery || name !== 'delivery')
      .map(([name, schedule]) => [
        name,
        { ...schedule, finished_at: NOW, started_at: NOW - 100, succeeded_at: NOW, ...runs[name] },
      ]),
  );
  await h.db.sql`INSERT INTO hub_status (version, started_at, delivery_configured, last_runs)
    VALUES ('1.2.3', ${new Date(NOW - 60_000)}, ${delivery}, ${h.db.sql.json(lastRuns)}::jsonb)`;
  await h.db
    .sql`UPDATE hub_listening SET heard_at = ${new Date(NOW)}, listening_since = ${new Date(NOW - 86_400_000)}`;
};

const raise = (h: Hub, system: string, kind: string, level: string, subject = '') =>
  h.db
    .sql`INSERT INTO conditions (system, kind, subject, level, raised_at, raised_reason, latest_at, latest_reason)
    VALUES (${system}, ${kind}, ${subject}, ${level}, ${new Date(NOW)}, 'test', ${new Date(NOW)}, 'test')`;

test('a fresh database is empty, and a healthy running Hub reports All well with storage and migrations', async () => {
  await using h = await startHub();
  const fresh = await readHubStatus(h.db.sql, NOW);
  expect(fresh.runtime).toBe('empty');
  expect(text(hubVerdict(fresh).summary)).not.toContain('Upgrade');

  await runningHub(h);
  const status = await readHubStatus(h.db.sql, NOW + 12_000);
  expect(status.checks.filter((c) => c.state !== 'ok')).toEqual([]);
  expect(hubVerdict(status).verdict).toBe('All well');
  expect(await readHubVersion(h.db.sql)).toBe('1.2.3');
  expect(row(status, 'Listening').text).toBe('Since Mon 12:00, last recorded 12 s ago');
  expect(row(status, 'Intake').text).toBe('2 Systems paired · none stale');
  expect(row(status, 'Stored Session totals').text).toMatch(
    /^0 Sessions waiting to refresh · \d+ ranges? · 0 rederiving · no refresh retries$/u,
  );
  expect(row(status, 'Session insight').text).toBe('Read through · 0 failed');
  expect(row(status, 'Conditions').text).toBe('Condition evaluation ran 12 s ago');
  expect(row(status, 'Retention').detail).toContain('raw Vitals kept 14 days, rollups 365 days');
  expect(JSON.stringify(status)).not.toMatch(/\d{4}-\d\d-\d\dT|UTC/u);

  const storage = tableOf(status, 'Storage');
  expect(storage?.aside).toMatch(/ (MiB|GiB)$/u);
  expect(storage?.rows).toHaveLength(6);
  expect(storage?.rows.at(-1)?.[0]).toEqual(['everything else']);
  expect(status.tables.map((t) => t.title)).toEqual([
    'Systems and Collectors',
    'Session insight',
    'Storage',
  ]);
  expect(status.details.map((t) => t.title)).toEqual([
    'Condition evaluations',
    'Migrations applied',
  ]);
  expect(row(status, 'Database').text).toMatch(/schema \d+, applied /u);
});

test('intake counts open Stale System Conditions rather than quiet timestamps alone', async () => {
  await using h = await startHub();
  await runningHub(h);
  await h.db.sql`UPDATE systems SET last_seen_at = ${new Date(NOW - 86_400_000)}`;
  expect(row(await readHubStatus(h.db.sql, NOW), 'Intake').state).toBe('ok');

  await raise(h, 'laptop-1', 'system_stale', 'warning');
  expect(row(await readHubStatus(h.db.sql, NOW), 'Intake')).toEqual({
    detail: 'laptop-1 last seen 1 d ago',
    state: 'warning',
    text: '2 Systems paired · 1 stale',
  });
});

test('upstream checks follow the Hub rule, ignore forgotten/APT/Homebrew upstreams, and name failures', async () => {
  for (const upstream of [
    'apt:nginx',
    'brew:jq',
    'github:example/tool',
    'npm:@example/tool',
    'oci:ghcr.io/example/tool',
    'pypi:tool',
    'githubx:example/tool',
  ]) {
    expect(checkedUpstream(upstream)).toBe(hubChecksUpstream(upstream));
  }

  await using h = await startHub();
  await runningHub(h);
  await h.db.sql`INSERT INTO upstream_checks (upstream, checked_at, next_check_at, failure)
    VALUES ('github:example/forgotten', ${new Date(NOW - 60_000)}, ${new Date(NOW + 60_000)}, 'HTTP 404')`;
  expect(row(await readHubStatus(h.db.sql, NOW), 'Upstream checks')).toMatchObject({
    state: 'ok',
    text: '0 of 0 upstreams checked · none failing',
  });

  await h.db.sql`INSERT INTO mirrored_records (system, kind, name, record)
    VALUES ('server-1', 'service', 'nginx', '{}'), ('server-1', 'service', 'jq', '{}'),
      ('server-1', 'service', 'tool', '{}'), ('server-1', 'service', 'other', '{}')`;
  await h.db.sql`INSERT INTO service_versions (system, service, version, upstream, first_seen_at)
    VALUES ('server-1', 'nginx', '1.0', 'apt:nginx', ${new Date(NOW)}),
      ('server-1', 'jq', '1.7', 'brew:jq', ${new Date(NOW)}),
      ('server-1', 'tool', '1.0', 'github:example/tool', ${new Date(NOW)}),
      ('server-1', 'other', '1.0', 'github:example/other', ${new Date(NOW)})`;
  await h.db.sql`INSERT INTO upstream_checks (upstream, checked_at, next_check_at, failure)
    VALUES ('github:example/tool', ${new Date(NOW - 60_000)}, ${new Date(NOW + 3_600_000)}, 'HTTP 503')`;

  expect(row(await readHubStatus(h.db.sql, NOW), 'Upstream checks')).toEqual({
    detail: 'github:example/tool HTTP 503, checked 11:59, next try 13:00',
    state: 'warning',
    text: '1 of 2 upstreams checked · 1 failing',
  });
});

test('alert delivery waits 10 minutes before warning on failing sends unless the pass is overdue', async () => {
  await using h = await startHub();
  await runningHub(h);
  await raise(h, 'server-1', 'service_down', 'alert', 'nginx');

  let t = NOW;
  const status = hubStatusRecorder({ now: () => t, sql: h.db.sql, warn: () => undefined });
  await status.start({
    deliveryConfigured: true,
    passes: {
      delivery: {
        budgetMs: SCHEDULES.delivery.budget_ms,
        intervalMs: SCHEDULES.delivery.interval_ms,
      },
      listening: {
        budgetMs: SCHEDULES.listening.budget_ms,
        intervalMs: SCHEDULES.listening.interval_ms,
      },
    },
    version: '1.2.3',
  });
  const passesAt = async (at: number, delivers = true) => {
    t = at;
    await status.pass(
      'listening',
      () => h.db.sql`UPDATE hub_listening SET heard_at = ${new Date(at)}`,
    );
    if (delivers) {
      try {
        await status.pass('delivery', () =>
          deliverAlerts(h.db.sql, () =>
            Promise.resolve({
              dashboard: new URL('http://hub.test/'),
              now: at,
              send: async () => {
                throw new Error('channel unreachable');
              },
            }),
          ),
        );
      } catch {
        // Expected delivery failure.
      }
    }
    return readHubStatus(h.db.sql, at);
  };

  expect(row(await passesAt(NOW), 'Alert delivery').state).toBe('ok');
  expect(row(await passesAt(NOW + 200_000, false), 'Alert delivery')).toMatchObject({
    state: 'warning',
    text: 'Delivery pass overdue: last started 3 min ago',
  });
  expect(row(await passesAt(NOW + 599_000), 'Alert delivery').state).toBe('ok');
  const failing = await passesAt(NOW + 600_000);
  expect(row(failing, 'Alert delivery')).toMatchObject({
    state: 'warning',
    text: 'Failing since 12:00 (10 min) · 1 alert not pushed',
  });
  expect(hubVerdict(failing)).toMatchObject({
    verdict: '1 needs a look',
  });
  expect(text(hubVerdict(failing).summary)).toContain('Alert delivery needs attention.');
});

test('a silent Hub transitions past the listening limit and suppresses individual pass warnings', async () => {
  await using h = await startHub();
  await runningHub(h);

  const atLimit = await readHubStatus(h.db.sql, NOW + 90_000);
  expect(atLimit.down).toBeUndefined();
  expect(partsWarning(atLimit)).toEqual([]);

  const justOver = await readHubStatus(h.db.sql, NOW + 91_000);
  expect(justOver.down).toBeDefined();
  expect(partsWarning(justOver)).toEqual(['Listening']);

  const hoursLater = await readHubStatus(h.db.sql, NOW + 3 * 3_600_000);
  expect(text(hoursLater.down)).toBe(
    'The Hub has recorded nothing for 3 h: it may be stopped or stuck.',
  );
  expect(hubVerdict(hoursLater).verdict).toBe('Hub silent');
  expect(partsWarning(hoursLater)).toEqual(['Listening']);
  expect(row(hoursLater, 'Conditions').text).toBe('Condition evaluation last ran 3 h ago');
});

test('Intake is unknown while the Hub is silent, and dates what it says of stale Systems', async () => {
  await using h = await startHub();
  await runningHub(h);
  const silent = NOW + 3 * 3_600_000;
  expect(row(await readHubStatus(h.db.sql, silent), 'Intake')).toEqual({
    detail: '',
    state: 'unknown',
    text: '2 Systems paired · none stale when the Hub was last heard',
  });

  await raise(h, 'laptop-1', 'system_stale', 'warning');
  expect(row(await readHubStatus(h.db.sql, silent), 'Intake')).toEqual({
    detail: 'laptop-1 last seen 3 h ago',
    state: 'unknown',
    text: '2 Systems paired · 1 stale when the Hub was last heard',
  });
});

test('hung passes, failing passes, and stalled parser rebuilds report individually while the Hub writes', async () => {
  await using h = await startHub();
  await push(h.hub, report('server-1', [NOW]), { token: 'server-token' });
  const clock = { t: NOW };
  const status = hubStatusRecorder({ now: () => clock.t, sql: h.db.sql, warn: () => undefined });
  await status.start({
    deliveryConfigured: true,
    passes: Object.fromEntries(
      PASSES.map((name) => [
        name,
        { budgetMs: SCHEDULES[name].budget_ms, intervalMs: SCHEDULES[name].interval_ms },
      ]),
    ),
    version: '1.2.3',
  });
  for (const name of PASSES) {
    // oxlint-disable-next-line no-await-in-loop -- sequential pass recording.
    await status.pass(
      name,
      name === 'listening' ? () => recordListening(h.db.sql, clock.t) : async () => undefined,
    );
  }

  clock.t = NOW + 1_000;
  for (const name of ['listening', 'parse', 'conditions'] as const) {
    const { promise, resolve } = Promise.withResolvers<void>();
    void status.pass(name, async () => {
      resolve();
      await Promise.withResolvers<void>().promise;
    });
    // oxlint-disable-next-line no-await-in-loop -- wait for start write.
    await promise;
  }

  const hourLater = NOW + 3_600_000;
  expect(hubVerdict(await readHubStatus(h.db.sql, hourLater)).verdict).toBe('Hub silent');

  clock.t = hourLater;
  for (const name of ['delivery', 'refresh', 'upstreams'] as const) {
    // oxlint-disable-next-line no-await-in-loop -- sequential writes.
    await status.pass(name, async () => undefined);
  }
  const writing = await readHubStatus(h.db.sql, hourLater);
  expect(writing.down).toBeUndefined();
  expect(partsWarning(writing)).toEqual(['Listening', 'Session insight', 'Conditions']);
  expect(row(writing, 'Listening').text).toContain('longer than its usual most');
  expect(row(writing, 'Session insight').detail).toContain('Parse pass running');
  expect(row(writing, 'Conditions').text).toContain('Condition evaluation running');

  // Stalled parser rebuild on an overdue parse pass.
  await h.db.sql`INSERT INTO current_parsers VALUES ('codex', 1)`;
  await h.db
    .sql`INSERT INTO transcript_generations (id, system, source, path, opened_at, last_upload_at)
    VALUES (1, 'server-1', 'codex', 'session.jsonl', ${new Date(NOW)}, ${new Date(NOW)})`;
  await h.db
    .sql`INSERT INTO parse_progress (harness, parser_version, generation, parsed_through, held_seen)
    VALUES ('codex', 2, 1, 0, 0)`;
  await h.db.sql`UPDATE hub_status SET last_runs = jsonb_set(last_runs, '{parse}',
    ${h.db.sql.json({ ...SCHEDULES.parse, finished_at: NOW, started_at: NOW - 100 })}::jsonb)`;
  const stalled = await readHubStatus(h.db.sql, hourLater);
  expect(row(stalled, 'Session insight').text).toContain('Codex parser rebuilding to v2');
  expect(row(stalled, 'Session insight').detail).toContain('Parser rebuild stalled');
});

test('parser failures and refresh retries cap listed notes at three and never expose failure text', async () => {
  await using h = await startHub();
  await runningHub(h);
  await h.db.sql`INSERT INTO current_parsers VALUES ('codex', 1)`;
  for (const id of [1, 2, 3, 4]) {
    // oxlint-disable-next-line no-await-in-loop -- fixture rows.
    await h.db
      .sql`INSERT INTO transcript_generations (id, system, source, path, held, opened_at, last_upload_at)
      VALUES (${id}, 'server-1', ${`s${String(id)}`}, 'session.jsonl', 100, ${new Date(NOW)}, ${new Date(NOW)})`;
    // oxlint-disable-next-line no-await-in-loop -- fixture rows.
    await h.db
      .sql`INSERT INTO parse_progress (harness, parser_version, generation, parsed_through, held_seen, failed_attempts, failed_at, failure)
      VALUES ('codex', 1, ${id}, 0, 100, 3, ${new Date(NOW - id * 1000)}, 'SECRET TRANSCRIPT CONTENT')`;
  }
  await h.db
    .sql`INSERT INTO stale_sessions VALUES ('codex', 'server-1', 'codex', 's1', true, true, 3)`;
  await h.db.sql`INSERT INTO rederiving_sessions VALUES ('codex', 'server-1', 'codex', 's1')`;

  const status = await readHubStatus(h.db.sql, NOW);
  expect(row(status, 'Session insight').text).toContain('4 generations failed');
  expect(row(status, 'Stored Session totals').text).toMatch(
    /^1 Session waiting to refresh · \d+ ranges? · 1 rederiving · 1 refresh retry$/u,
  );
  const notes = tableOf(status, 'Session insight')?.notes.map(text);
  expect(notes).toHaveLength(5);
  expect(notes?.[3]).toBe('1 more failed generation.');
  expect(notes?.[4]).toBe('The reason is kept out of the dashboard.');
  expect(JSON.stringify(status)).not.toContain('SECRET TRANSCRIPT CONTENT');
});

test('the price table counts bundled/configured/fetched models and reflects pass states', async () => {
  await using h = await startHub();
  await runningHub(h);
  await h.db.sql`
    INSERT INTO model_prices (model, valid_from, source, input_per_mtok, output_per_mtok, context_window)
    VALUES ('model-a', '2026-01-01', 'bundled', 1, 1, 1000),
           ('model-b', '2026-01-01', 'bundled', 1, 1, 1000),
           ('model-b', '2026-01-01', 'configured', 2, 2, 1000)`;
  await h.db.sql`
    INSERT INTO fetched_model_prices (model, valid_from, input_per_mtok, output_per_mtok, context_window)
    VALUES ('model-b', '2026-01-01', 3, 3, 1000), ('model-c', '2026-01-01', 3, 3, 1000)`;

  expect(row(await readHubStatus(h.db.sql, NOW + 12_000), 'Price table')).toEqual({
    detail: 'Price fetch ran 12 s ago · Every stored request has a price',
    state: 'ok',
    text: '3 models, 1 configured, 2 fetched',
  });

  // Failing prices pass warns.
  await h.db.sql`UPDATE hub_status SET last_runs = jsonb_set(last_runs, '{prices}',
    last_runs->'prices' || ${h.db.sql.json({ failing_since: NOW - 60_000, succeeded_at: NOW - 3_600_000 })}::jsonb)`;
  expect(row(await readHubStatus(h.db.sql, NOW), 'Price table')).toMatchObject({
    detail: expect.stringContaining('Price fetch failing since 11:59'),
    state: 'warning',
  });

  // Fetching off vs absent prices pass.
  await h.db.sql`UPDATE hub_status SET last_runs = jsonb_set(last_runs, '{prices}',
    ${h.db.sql.json({ ...SCHEDULES.prices, off: true })}::jsonb)`;
  expect(row(await readHubStatus(h.db.sql, NOW), 'Price table')).toMatchObject({
    detail: 'Fetching off · Every stored request has a price',
    state: 'ok',
  });

  await h.db.sql`UPDATE hub_status SET last_runs = last_runs - 'prices'`;
  expect(row(await readHubStatus(h.db.sql, NOW), 'Price table')).toMatchObject({
    detail: 'Price fetch unknown · Every stored request has a price',
    state: 'unknown',
  });
});

test('pairing notes beyond three lead to every Pairing code on Collectors, and Intake leads to Collectors', async () => {
  await using h = await startHub();
  await runningHub(h);
  for (const system of ['nas-1', 'laptop-2', 'server-3', 'media-2', 'desk-1']) {
    // oxlint-disable-next-line no-await-in-loop -- one code per System.
    await issueCode(h.db.sql, { now: NOW, system });
  }
  const status = await readHubStatus(h.db.sql, NOW + 1000);
  const table = tableOf(status, 'Systems and Collectors');
  expect(table?.notes.map(text)).toEqual([
    'Pairing code issued for desk-1, expires in 9 min.',
    'Pairing code issued for laptop-2, expires in 9 min.',
    'Pairing code issued for media-2, expires in 9 min.',
    '2 more',
  ]);
  expect(table?.link).toEqual({ label: 'View all 5 Pairing codes', to: '/collectors' });
  expect(status.checks.find((c) => c.part === 'Intake')?.link).toEqual({
    label: 'View Collectors',
    to: '/collectors',
  });
});

// Runs `land` once, before the first statement of `sql` or of its transactions
// that names `table`. A lock would stop the read too late to tell: a transaction takes
// its snapshot before its first statement waits on one.
const landingBefore = (sql: SQL, table: string, land: () => Promise<unknown>): SQL => {
  let hasLanded = false;
  const wrap = (target: SQL): SQL =>
    new Proxy(target, {
      apply: (query, self, args: [TemplateStringsArray, ...unknown[]]) => {
        const run = () => Reflect.apply(query, self, args) as Promise<unknown>;
        if (hasLanded || !args[0].join('').includes(table)) {
          return run();
        }
        hasLanded = true;
        return land().then(run);
      },
      get: (query, key) =>
        key === 'begin'
          ? (options: string, work: (tx: SQL) => Promise<unknown>) =>
              query.begin(options, (tx) => work(wrap(tx)))
          : Reflect.get(query, key),
    });
  return wrap(sql);
};

test('the Hub’s version and its checks come from one snapshot while an upgrade lands', async () => {
  await using h = await startHub();
  await runningHub(h);
  const before = await readHubStatus(h.db.sql, NOW);
  const upgrade = () =>
    h.db.sql.begin(async (tx) => {
      await tx`UPDATE hub_status SET version = '2.0.0', started_at = ${new Date(NOW)}`;
      await tx`INSERT INTO schema_migrations (version, applied_at) VALUES (100000, ${new Date(NOW)})`;
    });

  const status = await readHubStatus(landingBefore(h.db.sql, 'hub_listening', upgrade), NOW);

  expect(row(status, 'Listening')).toEqual(row(before, 'Listening'));
  expect(row(status, 'Database').text).not.toContain('schema 100000');
  const fresh = await readHubStatus(h.db.sql, NOW);
  expect(row(fresh, 'Listening').detail).toContain('Hub v2.0.0');
  expect(row(fresh, 'Database').text).toContain('schema 100000');
});
