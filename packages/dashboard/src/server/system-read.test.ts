import { expect, test } from 'bun:test';

import { NOW, push, report, startHub, timeline, unpair } from '@heimdall/hub/testing';
import {
  SystemJobsReadSchema,
  SystemServicesReadSchema,
  SystemVitalsReadSchema,
} from '@heimdall/schema';
import type { Client } from '@modelcontextprotocol/client';

import { countingSql } from './counting-sql.ts';
import { readJobs } from './jobs.ts';
import { connect, connectTo, textOf } from './mcp-testing.ts';
import { readServiceStops } from './service-stops.ts';
import { readServices } from './services.ts';
import { readVitalsWindow } from './vitals-window.ts';

const { addCondition, addVitals, at } = timeline(NOW);
const iso = (seconds: number) => at(seconds).toISOString();
const system = 'laptop-1';

const answer = async (client: Client, name: string, input: Record<string, unknown>) => {
  const result = await client.callTool({ arguments: { system, ...input }, name });
  expect(result.isError, textOf(result)).not.toBe(true);
  expect(JSON.parse(textOf(result))).toEqual(result.structuredContent);
  return result.structuredContent;
};

const vitals = async (client: Client, input: Record<string, unknown> = {}) =>
  SystemVitalsReadSchema.parse(await answer(client, 'system_vitals', input));

test('a sleeping System keeps its latest sample beside an earlier window of chart averages and gaps', async () => {
  await using h = await startHub();
  const { sql } = h.db;
  await sql`INSERT INTO systems (name, cpu_cores, last_seen_at, sleeps) VALUES (${system}, 8, ${at(-600)}, true)`;
  await addVitals(sql, system, -3600, 40);
  await addVitals(sql, system, -3585, 60);
  await addVitals(sql, system, -3120, 30);
  await addVitals(sql, system, -615, 90);
  await using mcp = await connectTo(h);
  const found = await vitals(mcp.client, { range: '6h', until: '2026-10-06T13:10:30+02:00' });
  const chart = await readVitalsWindow(sql, {
    from: at(-24570).getTime(),
    limits: undefined,
    now: NOW,
    platform: undefined,
    system,
    to: at(-2970).getTime(),
  });
  expect(found.points.map(({ cpuPercent }) => cpuPercent)).toEqual(
    chart.points.map(({ cpu }) => cpu),
  );
  expect(found).toEqual({
    cpuCores: 8,
    gaps: [
      { from: iso(-24600), to: iso(-3600) },
      { from: iso(-3480), to: iso(-3120) },
    ],
    lastSeenAt: iso(-600),
    latest: {
      at: iso(-615),
      cpuBusyPercent: 90,
      disks: [],
      load: [1, 1, 1],
      memoryTotalBytes: 1000,
      memoryUsedBytes: 500,
      uptimeSeconds: 100,
    },
    limits: { cpuPercent: null, memoryPercent: null },
    now: iso(0),
    omitted: { disks: 0 },
    points: [
      { at: iso(-3600), cpuPercent: 50, load1: 1, memoryPercent: 50, samples: 2 },
      { at: iso(-3120), cpuPercent: 30, load1: 1, memoryPercent: 50, samples: 1 },
    ],
    sleeps: true,
    status: 'asleep',
    system,
    window: { bucketMs: 120000, from: iso(-24570), range: '6h', source: 'samples', to: iso(-2970) },
  });
});

test('a never-seen System has one gap through the last completed bucket and no raw sample', async () => {
  await using h = await startHub();
  await using mcp = await connectTo(h);
  const found = await vitals(mcp.client, { until: iso(60) });
  expect(found).toMatchObject({
    cpuCores: null,
    gaps: [{ from: iso(-43200), to: iso(0) }],
    lastSeenAt: null,
    latest: null,
    points: [],
    status: 'never_seen',
    window: { bucketMs: 300000, from: iso(-43200), range: '12h', source: 'rollups', to: iso(0) },
  });
});

test('the newest sample keeps its first 64 mounts and counts the rest', async () => {
  await using h = await startHub();
  const { sql } = h.db;
  await sql`INSERT INTO systems(name) VALUES (${system})`;
  await addVitals(sql, system, -120);
  const disks = Array.from({ length: 66 }, (_, i) => ({
    mount: `/disk-${String(i)}`,
    totalBytes: 100,
    usedBytes: 10,
  }));
  await sql`UPDATE vitals_samples SET disks=${JSON.stringify(disks)}::text::jsonb WHERE system=${system}`;
  await using mcp = await connectTo(h);
  const found = await vitals(mcp.client);
  expect(found.latest?.disks).toEqual(disks.slice(0, 64));
  expect(found.omitted.disks).toBe(2);
});

test.each([
  ['6h', -15 * 86400, 300000],
  ['12h', 0, 300000],
  ['24h', 0, 600000],
  ['7d', 0, 3600000],
  ['30d', 0, 21600000],
  ['1y', 0, 259200000],
] as const)(
  '%s reads the chart rollups with the full sample count',
  async (range, until, bucketMs) => {
    await using h = await startHub();
    const { sql } = h.db;
    await sql`INSERT INTO systems(name) VALUES (${system})`;
    await addVitals(sql, system, until - 60, 10);
    await addVitals(sql, system, until - 30, 30);
    await using mcp = await connectTo(h);
    const found = await vitals(mcp.client, { range, until: iso(until) });
    expect(found.window).toMatchObject({ bucketMs, source: 'rollups' });
    expect(found.points).toMatchObject([{ cpuPercent: 20, samples: 2 }]);
  },
);

test('macOS Vitals use the System CPU limit and leave the memory limit unknown', async () => {
  await using h = await startHub();
  const { sql } = h.db;
  await sql`INSERT INTO systems(name,collector_platform) VALUES (${system},'darwin')`;
  await sql`INSERT INTO condition_limits(system,limits)
    VALUES ('','{"cpu":{"percent":90},"memory":{"percent":90}}'),
           (${system},'{"cpu":{"percent":77},"memory":{"percent":88}}')`;
  await using mcp = await connectTo(h);
  expect((await vitals(mcp.client)).limits).toEqual({ cpuPercent: 77, memoryPercent: null });
});

const services = async (client: Client, input: Record<string, unknown> = {}) =>
  SystemServicesReadSchema.parse(await answer(client, 'system_services', input));

test('a restart leaves a passing Service up and a Service down takes precedence over both', async () => {
  await using h = await startHub();
  const { sql } = h.db;
  await sql`INSERT INTO systems (name,last_seen_at) VALUES (${system},${at(0)})`;
  await sql`INSERT INTO mirrored_records (system,kind,name,record)
    SELECT ${system},'service',name,'{"supervisor":"systemd"}'::jsonb FROM unnest(ARRAY['api','web','other']) name`;
  const checks = ['api', 'web'].map((service) => ({
    check: 'supervisor',
    detail: 'running',
    service,
    since: NOW - 60000,
    state: 'up',
  }));
  await sql`INSERT INTO check_sets (system,sent_at,received_at,services) VALUES (${system},${at(-10)},${at(-5)},${JSON.stringify(checks)}::text::jsonb)`;
  await sql`INSERT INTO service_versions (system,service,version,first_seen_at) VALUES (${system},'api','1.0',${at(-180)})`;
  const note = { kind: 'service_restarted', level: 'note' as const, raisedAt: -100, system };
  const id = await addCondition(sql, { ...note, subject: 'api' });
  await addCondition(sql, { ...note, subject: 'web' });
  const down = await addCondition(sql, {
    kind: 'service_down',
    raisedAt: -60,
    reason: 'Stopped.',
    subject: 'web',
    system,
  });
  await using mcp = await connectTo(h);
  const page = await readServices(sql, NOW, system);
  const found = await services(mcp.client);
  expect(found.status).toBe('needs_you');
  expect(found.checksAt).toBe(iso(-5));
  expect(found.services.map(({ service, version }) => [service, version])).toEqual(
    page.map(({ name, version }) => [name, version]),
  );
  expect(page.map(({ status }) => status)).toEqual(['down', 'up', 'unknown']);
  expect(found.services[0]).toMatchObject({
    down: { id: down, raisedAt: iso(-60), reason: 'Stopped.' },
    restarted: { raisedAt: iso(-100) },
    status: 'down',
  });
  expect(found.services[1]).toMatchObject({
    checks: [{ check: 'supervisor', detail: 'running', since: iso(-60), state: 'up' }],
    down: null,
    recorded: true,
    restarted: { id, raisedAt: iso(-100), reason: 'service_restarted' },
    status: 'up',
    supervisor: 'systemd',
  });
  expect(found.services[2]).toMatchObject({ checks: [], status: 'unknown' });
});

test('the stop cap keeps the newest across Services and preserves complete counts on narrowing', async () => {
  await using h = await startHub();
  const { sql } = h.db;
  await sql`INSERT INTO systems (name) VALUES (${system})`;
  await sql`INSERT INTO mirrored_records (system,kind,name,record) VALUES (${system},'service','web','{}')`;
  await sql`INSERT INTO service_stops (system,service,stopped_at,ongoing,restarts,sent_at,received_at)
    SELECT ${system},'web',${at(0)}::timestamptz-n*interval '1 minute',false,n,${at(0)},${at(0)}
    FROM generate_series(1,201) n`;
  await sql`INSERT INTO service_stops (system,service,stopped_at,ongoing,restarts,sent_at,received_at)
    VALUES (${system},'web',${at(-90000)},false,0,${at(0)},${at(0)}),
           (${system},'web',${at(60)},false,0,${at(0)},${at(0)}),
           (${system},'gone',${at(-90000)},true,1,${at(0)},${at(0)}),
           (${system},'old',${at(-90000)},false,0,${at(0)},${at(0)})`;
  await using mcp = await connectTo(h);
  const all = await services(mcp.client);
  expect(all.services).toHaveLength(1);
  expect(all.services[0]).toMatchObject({
    latestStopAt: iso(60),
    service: 'web',
    stopsInWindow: 201,
  });
  expect(all.omitted.stops).toBe(2);
  expect(all.stops).toHaveLength(200);
  expect(all.stops.at(-1)?.stoppedAt).toBe(iso(-12000));
  const gone = await services(mcp.client, { range: '6h', service: 'gone' });
  const [api] = await readServiceStops(sql, { includeUnpaired: true, service: 'gone', system });
  expect(gone.services).toMatchObject([
    { recorded: false, service: 'gone', stopsInWindow: 1, supervisor: null },
  ]);
  expect(gone.stops).toEqual([
    {
      exitStatus: null,
      ongoing: true,
      receivedAt: iso(0),
      restarts: 1,
      result: null,
      service: 'gone',
      startedAt: null,
      stoppedAt: iso(-90000),
    },
  ]);
  expect(api).toMatchObject(gone.stops[0] ?? {});
  expect(gone.omitted.stops).toBe(0);
  const old = await services(mcp.client, { service: 'old' });
  expect(old.services[0]).toMatchObject({ latestStopAt: iso(-90000), stopsInWindow: 0 });
  expect(old.stops).toEqual([]);
});

test.each([
  ['asleep', -121, -121, true, 'up'],
  ['quiet', -121, -121, false, 'up'],
  ['late checks', 0, -7201, false, 'up'],
  ['failure before Service down', 0, 0, false, 'unhealthy'],
] as const)(
  '%s leaves Service status unknown and preserves the last checks',
  async (_label, seen, received, sleeps, state) => {
    await using h = await startHub();
    const { sql } = h.db;
    await sql`INSERT INTO systems(name,last_seen_at,sleeps) VALUES (${system},${at(seen)},${sleeps})`;
    await sql`INSERT INTO mirrored_records(system,kind,name,record) VALUES (${system},'service','web','{}')`;
    const checks = ['health', 'supervisor'].map((check) => ({
      check,
      detail: 'observed',
      service: 'web',
      since: at(received).getTime(),
      state: check === 'health' ? state : 'up',
    }));
    await sql`INSERT INTO check_sets(system,sent_at,received_at,services) VALUES (${system},${at(received)},${at(received)},${JSON.stringify(checks)}::text::jsonb)`;
    await using mcp = await connectTo(h);
    const found = await services(mcp.client);
    expect(found.checksAt).toBe(iso(received));
    expect(found.services[0]).toMatchObject({
      checks: [
        { check: 'supervisor', state: 'up' },
        { check: 'health', state },
      ],
      status: 'unknown',
    });
  },
);

test('Services cap after down, restart and code-unit ordering, with a fresh cap for one Service', async () => {
  await using h = await startHub();
  const { sql } = h.db;
  await sql`INSERT INTO systems(name) VALUES (${system})`;
  await sql`INSERT INTO mirrored_records(system,kind,name,record)
    SELECT ${system},'service','app-'||n,'{}'::jsonb FROM generate_series(100,299) n`;
  await addCondition(sql, {
    kind: 'service_restarted',
    level: 'note',
    raisedAt: -20,
    subject: 'Z',
    system,
  });
  await addCondition(sql, { kind: 'service_down', raisedAt: -10, subject: 'zz', system });
  await using mcp = await connectTo(h);
  const all = await services(mcp.client);
  expect(all.services).toHaveLength(200);
  expect(all.services.slice(0, 3).map((r) => r.service)).toEqual(['zz', 'Z', 'app-100']);
  expect(all.services.at(-1)?.service).toBe('app-297');
  expect(all.omitted.services).toBe(2);
  const one = await services(mcp.client, { service: 'app-299' });
  expect(one.services.map((r) => r.service)).toEqual(['app-299']);
  expect(one.omitted.services).toBe(0);
});

const run = (start: number, exitStatus = 0) =>
  JSON.stringify({
    exitStatus,
    finished: iso(start + 1).replace('.000Z', 'Z'),
    started: iso(start).replace('.000Z', 'Z'),
  });

const jobs = async (client: Client, input: Record<string, unknown> = {}) =>
  SystemJobsReadSchema.parse(await answer(client, 'system_jobs', input));

test('an overdue job before its first run shows the Jobs page’s missed times even when selected alone', async () => {
  await using h = await startHub();
  const { sql } = h.db;
  await sql`INSERT INTO systems (name,time_zone,last_seen_at) VALUES (${system},'UTC',${at(0)})`;
  await sql`INSERT INTO mirrored_records (system,kind,name,record)
    SELECT ${system},'job',name,'{"schedule":[{"hour":3,"minute":0}]}'::jsonb FROM unnest(ARRAY['backup','rotate']) name`;
  await sql`INSERT INTO records_first_mirrored (system,kind,name,first_mirrored_at) VALUES (${system},'job','backup',${at(-172800)})`;
  await sql`INSERT INTO run_sets (system,sent_at,received_at) VALUES (${system},${at(-90)},${at(-80)})`;
  await sql`INSERT INTO job_runs (system,job,started_at,finished_at,exit_status,sent_at,received_at)
    VALUES (${system},'rotate',${at(-600)},${at(-590)},0,${at(-90)},${at(-80)})`;
  const id = await addCondition(sql, {
    kind: 'job_overdue',
    raisedAt: -28800,
    reason: 'No successful run.',
    subject: 'backup',
    system,
  });
  await using mcp = await connectTo(h);
  const page = await readJobs(sql, { now: NOW });
  const found = await jobs(mcp.client, { job: 'backup' });
  expect(found.timeZone).toBe('UTC');
  expect(found.runsAt).toBe(iso(-80));
  expect<string | undefined>(found.jobs[0]?.state).toBe(page.jobs[0]?.state);
  expect(page.jobs[0]?.strip?.map((cell) => cell.kind)).toEqual(['missed', 'missed']);
  expect(found.jobs).toEqual([
    {
      failing: null,
      graceMinutes: 60,
      job: 'backup',
      latestRun: null,
      missed: [iso(-32400), iso(-118800)],
      nextDueAt: iso(54000),
      omittedRuns: 0,
      overdue: { id, raisedAt: iso(-28800), reason: 'No successful run.' },
      runs: [],
      runsKnown: true,
      state: 'overdue',
      stateSince: iso(-28800),
      wasDueAt: iso(-32400),
    },
  ]);
});

// A job's record, due at 10:30.
const dailyJob = (name: string) => ({
  kind: 'job',
  name,
  record: { label: name, name, schedule: [{ hour: 10, minute: 30 }], scheduler: 'launchd' },
});

// A records section listing only the named jobs.
const dailyJobs = (...names: string[]) => ({
  records: { records: names.map(dailyJob), unreadable: [] },
});

test('forgetting the only job with stored runs leaves the other job’s missed times', async () => {
  await using h = await startHub();
  // 10:00, half an hour before `backup` is due.
  const start = -7200;
  const send = async (from: string, seconds: number, sections: Record<string, unknown>) => {
    h.clock.now = at(seconds).getTime();
    const response = await push(
      h.hub,
      {
        ...report(from, [h.clock.now]),
        runs: { jobs: [], unreadable: [] },
        sentAt: h.clock.now,
        timeZone: 'UTC',
        ...sections,
      },
      { token: from === system ? 'laptop-token' : 'server-token' },
    );
    expect(response.status).toBe(200);
  };
  await send(system, start, dailyJobs('backup', 'rotate'));
  await send('server-1', start, dailyJobs('sync'));
  await send(system, -600, {
    jobRuns: {
      runs: [
        {
          exitStatus: 0,
          finished: iso(-599).replace('.000Z', 'Z'),
          job: 'rotate',
          started: iso(-600).replace('.000Z', 'Z'),
        },
      ],
    },
  });
  await send(system, -60, dailyJobs('backup'));
  await addCondition(h.db.sql, { kind: 'job_overdue', raisedAt: -1, subject: 'backup', system });

  const page = await readJobs(h.db.sql, { now: NOW });
  expect(page.jobs.map(({ name, strip }) => [name, strip?.map((cell) => cell.kind)])).toEqual([
    ['backup', ['missed']],
    ['sync', undefined],
  ]);
  await using mcp = await connectTo(h);
  const named = await jobs(mcp.client, { job: 'backup' });
  expect(named.jobs).toMatchObject([
    {
      job: 'backup',
      missed: [iso(-5400)],
      omittedRuns: 0,
      runs: [],
      state: 'overdue',
      wasDueAt: iso(-5400),
    },
  ]);
  expect((await jobs(mcp.client)).jobs).toEqual(named.jobs);
  expect((await jobs(mcp.client, { system: 'server-1' })).jobs).toMatchObject([
    { job: 'sync', missed: null, omittedRuns: null, runs: null },
  ]);
});

test('each omitted run counts once even when the mirrored start is older than the latest 14 stored runs', async () => {
  await using h = await startHub();
  const { sql } = h.db;
  await sql`INSERT INTO systems (name) VALUES (${system})`;
  await sql`INSERT INTO mirrored_records (system,kind,name,record)
    SELECT ${system},'job',name,'{}'::jsonb FROM unnest(ARRAY['older','newer','same']) name`;
  await sql`INSERT INTO job_runs (system,job,started_at,finished_at,exit_status,sent_at,received_at)
    SELECT ${system},name,t,t+interval '1 second',0,${at(0)},${at(0)}
    FROM mirrored_records CROSS JOIN generate_series(${at(-960)}::timestamptz,${at(-60)}::timestamptz,interval '1 minute') t`;
  await sql`INSERT INTO mirrored_runs (system,job,latest_run) VALUES
    (${system},'older',${run(-960)}::text::jsonb),
    (${system},'newer',${run(-30)}::text::jsonb),
    (${system},'same',${run(-60)}::text::jsonb)`;
  await using mcp = await connectTo(h);
  const found = await jobs(mcp.client);
  expect(found.jobs.map(({ job, runs, omittedRuns }) => [job, runs?.length, omittedRuns])).toEqual([
    ['newer', 14, 3],
    ['same', 14, 2],
    ['older', 14, 2],
  ]);
  const page = await readJobs(sql, { now: NOW, selection: { job: 'newer', system } });
  expect(found.jobs[0]?.runs?.map((r) => Date.parse(r.startedAt))).toEqual(
    page.selection?.found ? page.selection.runs?.map((r) => r.started) : [],
  );
  expect((await jobs(mcp.client, { job: 'older' })).jobs).toEqual(found.jobs.slice(2));
});

test.each([
  ['unreadable', null, '["backup"]'],
  ['over budget', 2000000, '[]'],
] as const)(
  'an %s set keeps open job Conditions but marks the evidence unknown',
  async (_label, budget, unreadable) => {
    await using h = await startHub();
    const { sql } = h.db;
    await sql`INSERT INTO systems(name) VALUES (${system})`;
    await sql`INSERT INTO mirrored_records(system,kind,name,record) VALUES (${system},'job','backup','{}')`;
    await sql`INSERT INTO run_sets(system,sent_at,received_at,over_budget_bytes,unreadable) VALUES
    (${system},${at(-30)},${at(-20)},${budget},${unreadable}::text::jsonb)`;
    const failing = await addCondition(sql, {
      kind: 'job_failing',
      raisedAt: -600,
      subject: 'backup',
      system,
    });
    const overdue = await addCondition(sql, {
      kind: 'job_overdue',
      raisedAt: -500,
      subject: 'backup',
      system,
    });
    await using mcp = await connectTo(h);
    const found = await jobs(mcp.client);
    expect(found.jobs[0]).toMatchObject({
      failing: { id: failing },
      omittedRuns: null,
      overdue: { id: overdue },
      runs: null,
      runsKnown: false,
      state: 'failing',
      stateSince: null,
      wasDueAt: null,
    });
  },
);

test('the job cap follows page order and history counts take as many statements for 200 jobs as for one', async () => {
  await using h = await startHub();
  const { sql } = h.db;
  await sql`INSERT INTO systems(name) VALUES (${system})`;
  await sql`INSERT INTO mirrored_records(system,kind,name,record)
    SELECT ${system},'job','job-'||n,'{}'::jsonb FROM generate_series(100,301) n`;
  await sql`INSERT INTO job_runs (system,job,started_at,finished_at,exit_status,sent_at,received_at)
    SELECT ${system},name,${at(-30)},${at(-25)},0,${at(0)},${at(0)} FROM mirrored_records`;
  await addCondition(sql, { kind: 'job_failing', raisedAt: -10, subject: 'job-300', system });
  const counted = countingSql(sql);
  await using mcp = await connect(() => Promise.resolve(counted.sql));
  const all = await jobs(mcp.client);
  const first = counted.statements();
  const one = await jobs(mcp.client, { job: 'job-301' });
  expect(counted.statements() - first).toBe(first);
  expect(all.jobs.map((j) => j.job)).toEqual(
    (await readJobs(sql, { now: NOW })).jobs.slice(0, 200).map((j) => j.name),
  );
  expect(all.omitted.jobs).toBe(2);
  expect(one.jobs.map((j) => j.job)).toEqual(['job-301']);
  expect(one.omitted.jobs).toBe(0);
});

test('a failed mirrored run can be known even when the Collector sends no history', async () => {
  await using h = await startHub();
  const { sql } = h.db;
  await sql`INSERT INTO systems(name) VALUES (${system})`;
  await sql`INSERT INTO mirrored_records(system,kind,name,record) VALUES (${system},'job','backup','{}')`;
  await sql`INSERT INTO run_sets(system,sent_at,received_at) VALUES (${system},${at(-30)},${at(-20)})`;
  await sql`INSERT INTO mirrored_runs(system,job,latest_run) VALUES (${system},'backup',${run(-100, 2)}::text::jsonb)`;
  await using mcp = await connectTo(h);
  const found = await jobs(mcp.client);
  expect(found.jobs[0]).toMatchObject({
    job: 'backup',
    latestRun: { exitStatus: 2, finishedAt: iso(-99), startedAt: iso(-100) },
    missed: null,
    omittedRuns: null,
    runs: null,
    runsKnown: true,
    state: 'failing',
    stateSince: iso(-99),
  });
});

test('missing times stop at the fourteenth cell, even with only one stored run', async () => {
  await using h = await startHub();
  const { sql } = h.db;
  await sql`INSERT INTO systems(name,time_zone) VALUES (${system},'UTC')`;
  await sql`INSERT INTO mirrored_records(system,kind,name,record)
    VALUES (${system},'job','backup','{"schedule":[{"minute":0}]}')`;
  await sql`INSERT INTO job_runs(system,job,started_at,finished_at,exit_status,sent_at,received_at)
    VALUES (${system},'backup',${at(-86400)},${at(-86399)},0,${at(0)},${at(0)})`;
  await using mcp = await connectTo(h);
  const found = await jobs(mcp.client);
  const missed = found.jobs[0]?.missed;
  expect(missed).toHaveLength(14);
  expect(missed?.[0]).toBe(iso(-3600));
  expect(missed?.at(-1)).toBe(iso(-14 * 3600));
  expect(found.jobs[0]?.runs).toHaveLength(1);
});

test('an unpaired System retains its Vitals, Services and jobs and never invents missing runs', async () => {
  await using h = await startHub();
  const { sql } = h.db;
  await sql`INSERT INTO systems(name,last_seen_at) VALUES (${system},${at(-3600)})`;
  await addVitals(sql, system, -3600);
  await sql`INSERT INTO mirrored_records(system,kind,name,record) VALUES
    (${system},'job','backup','{}'),(${system},'service','web','{}')`;
  await unpair(sql, system);
  await using mcp = await connectTo(h);
  expect(await vitals(mcp.client)).toMatchObject({
    latest: { at: iso(-3600) },
    status: 'unpaired',
  });
  expect(await services(mcp.client)).toMatchObject({
    checksAt: null,
    services: [{ service: 'web', status: 'unknown' }],
    status: 'unpaired',
  });
  expect(await jobs(mcp.client)).toMatchObject({
    jobs: [
      {
        job: 'backup',
        latestRun: null,
        missed: null,
        omittedRuns: null,
        runs: null,
        runsKnown: false,
        state: 'due',
        stateSince: null,
      },
    ],
    runsAt: null,
    status: 'unpaired',
    timeZone: null,
  });
});

test.each([
  ['system_vitals', {}, 'system'],
  ['system_services', { range: '2d', system }, 'range'],
  ['system_vitals', { range: '2d', system }, 'range'],
  ['system_vitals', { system, until: '2026-02-30T10:00Z' }, 'until'],
  ['system_vitals', { system, until: '2026-01-01' }, 'until'],
  ['system_vitals', { range: '1y', system, until: iso(-1) }, 'more than 365 days ago'],
  ['system_jobs', { range: '24h', system }, 'range'],
  ['system_jobs', { job: 9, system }, 'job'],
  ['system_services', { service: 'gone', system }, 'Service named "gone" on System "laptop-1"'],
  ['system_jobs', { job: 'missing', system }, 'job named "missing" on System "laptop-1"'],
  ['system_jobs', { system: 'missing' }, 'no System named "missing"'],
] as const)('%s refuses %j without returning an empty answer', async (name, input, reason) => {
  await using h = await startHub();
  await using mcp = await connectTo(h);
  const result = await mcp.client.callTool({ arguments: input, name });
  expect(result.isError).toBe(true);
  expect(textOf(result)).toContain(reason);
  expect(result.structuredContent).toBeUndefined();
  expect(mcp.errors).toEqual([]);
});
