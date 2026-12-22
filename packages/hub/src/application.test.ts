import { expect, spyOn, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { REPORT_SCHEMA_VERSION } from '@heimdall/schema';
import { sample } from '@heimdall/schema/testing';
import { tempHome } from '@heimdall/service/testing';
import { assertAssembles } from '@loomcli/testing';
import type { SQL } from 'bun';

import packageJson from '../package.json' with { type: 'json' };
import { app } from './application.ts';
import { CLI_ACTOR } from './change-records.ts';
import { raise } from './conditions.ts';
import { startDeliveryTest } from './delivery-test.ts';
import { DELIVERY_LOCK } from './delivery.ts';
import { storeReport } from './store.ts';
import { configArgs, configFile, hubConfig, invoke } from './testing/cli.ts';
import {
  approveDevice,
  createClient,
  gzip,
  lockWaits,
  NOW,
  operate,
  startHub,
} from './testing/hub.ts';
import { migratedDatabase, testDatabase } from './testing/postgres.ts';
import { storeToken } from './tokens.ts';
import { appendChunk, openGeneration } from './transcripts.ts';

const SHOWN_CODE =
  /Pairing code for (?<system>\S+): (?<code>[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4})\n/u;
const TIMESTAMPED = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z \S/u;
const timestampedFatal = (message: string) =>
  new RegExp(`^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z [^\\n]*${message}`, 'u');
const serveArgs = (config: { path: string }) => ['serve', '--config', config.path];
const UNREACHED_DATABASE = new URL('postgres://heimdall@127.0.0.1:1/heimdall');
const FAILING_SINCE = '2026-10-06T12:00:00Z';

const OVERRIDE = JSON.stringify({
  prices: [
    { contextWindow: 100_000, input: 1, model: 'my-model', output: 2, validFrom: '2026-07-01' },
  ],
});

const priceFile = async (contents: string) => {
  const dir = await mkdtemp(join(tmpdir(), 'heimdall-prices-'));
  const path = join(dir, 'prices.json');
  await writeFile(path, contents);
  return { path, [Symbol.asyncDispose]: () => rm(dir, { force: true, recursive: true }) };
};

const withTranscript = async (now = Date.UTC(2026, 9, 1)) => {
  const db = await migratedDatabase();
  const opened = await openGeneration(db.sql, {
    now,
    path: 'project/a.jsonl',
    source: 'claude-code',
    system: 'laptop-1',
  });
  const generation = opened.kind === 'opened' ? opened.generation : 0;
  const content = await gzip('{"type":"user"}\n');
  await appendChunk(db.sql, {
    content,
    generation,
    length: 16,
    now,
    offset: 0,
    system: 'laptop-1',
  });
  const live = async () =>
    (await db.sql`SELECT count(*)::int AS n FROM transcript_chunks`)[0] as { n: number };
  return { db, gzipped: content.byteLength, live };
};

const databaseWithSilentSystem = async (heardAgoMs: number) => {
  const db = await migratedDatabase();
  await storeToken(db.sql, {
    pairedAt: Date.now() - 3_600_000,
    system: 'server-1',
    token: 'server-token',
  });
  await db.sql`
    UPDATE hub_listening SET
      heard_at = ${new Date(Date.now() - heardAgoMs)},
      listening_since = ${new Date(Date.now() - 7_200_000)}
  `;
  return db;
};

type Published = { authorization: string | null; body: Record<string, unknown> };

const stubNtfy = (status = 200) => {
  const received: Published[] = [];
  const server = Bun.serve({
    fetch: async (request) => {
      received.push({
        authorization: request.headers.get('authorization'),
        body: (await request.json()) as Record<string, unknown>,
      });
      return Response.json({ id: 'x' }, { status });
    },
    hostname: '127.0.0.1',
    port: 0,
  });
  return { received, server, [Symbol.dispose]: () => void server.stop(true) };
};

const deliveryConfig = (url: URL, database = UNREACHED_DATABASE) =>
  configFile([
    '[database]',
    `url = "${database.href}"`,
    '[delivery]',
    `url = "${url.href}"`,
    'topic = "heimdall-x7Qp"',
    'token = "tk_s3cret"',
    'dashboard = "https://dashboard.example/"',
  ]);

const failingRun = async (db: { sql: SQL }) => {
  const rows: { failing_since: Date | null }[] =
    await db.sql`SELECT failing_since FROM delivery_status`;
  return rows.map((row) => row.failing_since?.toISOString() ?? null);
};

const testRecords = (db: { sql: SQL }): Promise<Record<string, unknown>[]> => db.sql`
  SELECT actor_kind, outcome, reason FROM change_records
  WHERE operation = 'test_delivery' ORDER BY id
`;

const homeWithHubConfig = async (lines: string[]) => {
  const home = await tempHome();
  const dir = join(home.path, '.config', 'heimdall');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'hub.toml'), lines.join('\n'));
  return home;
};

test('the application assembles and --version prints Hub and Report schema versions', async () => {
  assertAssembles(app);
  const { code, stderr, stdout } = await invoke(['--version']);
  expect(stdout).toMatch(/^heimdall-hub v\d+\.\d+\.\d+(-[0-9A-Za-z.]+)? \(Report schema v\d+\)\n$/);
  expect(stdout).toBe(
    `heimdall-hub v${packageJson.version} (Report schema v${REPORT_SCHEMA_VERSION})\n`,
  );
  expect(stderr).toBe('');
  expect(code).toBe(0);
});

test('bare invocation, unknown options, invalid System names, and missing --database exit with usage error 2', async () => {
  const cases: [string[], string][] = [
    [[], 'serve'],
    [['--bogus'], '--bogus'],
    [['pair', 'LAPTOP_1', '--database', 'postgres://db/heimdall'], 'Fleet System name'],
    [['serve'], '--database'],
  ];
  for (const [args, expected] of cases) {
    // oxlint-disable-next-line no-await-in-loop -- sequential CLI invocations.
    const { code, stderr, stdout } = await invoke(args);
    expect(stdout).toBe('');
    expect(stderr).toContain(expected);
    expect(code).toBe(2);
  }
});

test('pair issues a 10-minute code, redeems via serve to ingest Reports, counts paired Systems, and warns on re-pair', async () => {
  await using db = await testDatabase();
  await using config = await hubConfig(db);
  const before = Date.now();

  const issued = await invoke(['pair', 'laptop-1', ...configArgs(config)]);
  expect(issued.stderr).toBe('');
  expect(issued.code).toBe(0);
  const shown = SHOWN_CODE.exec(issued.stdout)?.groups;
  expect(shown?.system).toBe('laptop-1');
  const expiry = /expires at (?<at>\S+Z)\./u.exec(issued.stdout)?.groups?.at ?? '';
  expect(Date.parse(expiry) - before).toBeGreaterThanOrEqual(10 * 60_000);
  expect(Date.parse(expiry) - Date.now()).toBeLessThanOrEqual(10 * 60_000);
  expect(issued.stdout).toContain(`On laptop-1, run: heimdall-collector pair ${shown?.code ?? ''}`);

  let paired: { system?: string; token?: string } = {};
  let ingested = 0;
  const served = await invoke(['serve', ...configArgs(config)], {
    whileServing: async (hub) => {
      const redeemed = await fetch(new URL('api/v1/pair', hub), {
        body: JSON.stringify({ code: (shown?.code ?? '').toLowerCase() }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      });
      paired = (await redeemed.json()) as typeof paired;
      const response = await fetch(new URL('api/v1/reports', hub), {
        body: JSON.stringify({
          collector: { arch: 'arm64', platform: 'darwin', version: '0.1.0' },
          samples: [sample(Date.now())],
          schemaVersion: REPORT_SCHEMA_VERSION,
          sentAt: Date.now(),
          system: 'laptop-1',
        }),
        headers: {
          authorization: `Bearer ${paired.token ?? ''}`,
          'content-type': 'application/json',
        },
        method: 'POST',
      });
      ingested = response.status;
    },
  });

  expect(paired.system).toBe('laptop-1');
  expect(ingested).toBe(200);
  expect(await db.sql`SELECT system FROM vitals_samples`).toEqual([{ system: 'laptop-1' }]);
  expect(served.stdout).toContain('for 0 Systems.');
  expect(served.stdout).not.toContain(paired.token ?? 'no token');
  expect(served.stderr).toBe('');
  expect(served.code).toBe(130);

  // Re-pairing an already paired System notes its token stays valid until redeemed; serve counts it.
  const repaired = await invoke(['pair', 'laptop-1', ...configArgs(config)]);
  expect(repaired.stdout).toContain(
    'laptop-1 is paired already. Its token works until this code is redeemed.',
  );
  expect(repaired.code).toBe(0);
  expect((await invoke(['serve', ...configArgs(config)])).stdout).toMatch(
    /Listening on http:\/\/127\.0\.0\.1:\d+\/ for 1 System\.\n/u,
  );
});

test('pair and unpair read HEIMDALL_DATABASE_URL, and unreachable DB errors redact credentials', async () => {
  await using db = await migratedDatabase();
  const paired = await invoke(['pair', 'laptop-1'], {
    env: { HEIMDALL_DATABASE_URL: db.url.href },
  });
  const unpaired = await invoke(['unpair', 'laptop-1'], {
    env: { HEIMDALL_DATABASE_URL: db.url.href },
  });
  expect(paired.code).toBe(0);
  expect(unpaired.code).toBe(0);

  const secretUrl = 'postgres://heimdall:db-s3cret@127.0.0.1:1/heimdall';
  const pairFail = await invoke(['pair', 'laptop-1', '--database', secretUrl]);
  expect(pairFail.stderr).toContain('Could not reach the database');
  expect(pairFail.stderr).not.toContain('db-s3cret');
  expect(pairFail.code).toBe(1);

  const serveFail = await invoke(['serve', '--database', secretUrl]);
  expect(serveFail.stderr).toMatch(timestampedFatal('Could not prepare the database'));
  expect(serveFail.stderr).not.toContain('db-s3cret');
  expect(serveFail.code).toBe(1);
});

test('unpair revokes paired tokens, withdraws pending codes, and exits 1 for unpaired Systems', async () => {
  await using db = await migratedDatabase();
  await storeToken(db.sql, { pairedAt: Date.now(), system: 'laptop-1', token: 'laptop-token' });
  await using config = await hubConfig(db);

  const revoked = await invoke(['unpair', 'laptop-1', ...configArgs(config)]);
  expect(revoked.stdout).toBe(
    'Unpaired laptop-1. Its token no longer authenticates Reports; its history stays.\n',
  );
  expect(revoked.code).toBe(0);
  expect((await invoke(['serve', ...configArgs(config)])).stdout).toContain('for 0 Systems.');

  // Withdrawing a pending code.
  await invoke(['pair', 'server-1', ...configArgs(config)]);
  const withdrawn = await invoke(['unpair', 'server-1', ...configArgs(config)]);
  expect(withdrawn.stdout).toBe('server-1 was not paired. Withdrew its pending Pairing code.\n');
  expect(withdrawn.code).toBe(0);

  // Unpaired System exits 1.
  const missing = await invoke(['unpair', 'server-1', ...configArgs(config)]);
  expect(missing.stderr).toContain('server-1 is not paired.');
  expect(missing.code).toBe(1);
  expect(
    await db.sql`SELECT actor_kind, operation, target_name FROM change_records ORDER BY id`,
  ).toEqual([
    { actor_kind: 'cli', operation: 'unpair_system', target_name: 'laptop-1' },
    { actor_kind: 'cli', operation: 'issue_pairing_code', target_name: 'server-1' },
    { actor_kind: 'cli', operation: 'withdraw_pairing_code', target_name: 'server-1' },
  ]);
});

test('pair --withdraw ends only the waiting code, records both changes, and exits 1 when none waits', async () => {
  await using db = await migratedDatabase();
  await storeToken(db.sql, { pairedAt: Date.now(), system: 'laptop-1', token: 'laptop-token' });
  await using config = await hubConfig(db);
  const withdraw = (system: string) =>
    invoke(['pair', system, '--withdraw', ...configArgs(config)]);

  for (const [system, said] of [
    ['laptop-1', '\nlaptop-1 stays paired. Its token still works.\n'],
    ['server-1', '\n'],
  ] as const) {
    // oxlint-disable no-await-in-loop -- one System at a time.
    await invoke(['pair', system, ...configArgs(config)]);
    const withdrawn = await withdraw(system);
    expect(withdrawn.stdout).toBe(`Withdrew the Pairing code for ${system}.${said}`);
    expect(withdrawn.code).toBe(0);
    const missing = await withdraw(system);
    expect(missing.stderr).toContain(`${system} has no Pairing code waiting.`);
    expect(missing.code).toBe(1);
    // oxlint-enable no-await-in-loop
  }

  expect(await db.sql`SELECT system FROM pairing_codes`).toHaveLength(0);
  expect(await db.sql`SELECT system FROM paired_systems`).toEqual([{ system: 'laptop-1' }]);
  expect(
    await db.sql`SELECT actor_kind, operation, target_name FROM change_records ORDER BY id`,
  ).toEqual(
    ['laptop-1', 'server-1'].flatMap((system) =>
      ['issue_pairing_code', 'withdraw_pairing_code'].map((operation) => ({
        actor_kind: 'cli',
        operation,
        target_name: system,
      })),
    ),
  );
});

const APPROVAL_CODE = /^Approval code: (?<code>[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4})\n/u;

test('access approve, devices and revoke work with no Hub running, and a lost device can be replaced', async () => {
  await using db = await testDatabase();
  await using config = await hubConfig(db);
  const access = (...argv: string[]) => invoke(['access', ...argv, ...configArgs(config)]);
  // Issues a code while no Hub runs, then starts one to redeem it.
  const approve = async (name: string) => {
    const issued = await access('approve');
    expect(issued.stderr).toBe('');
    expect(issued.code).toBe(0);
    const code = APPROVAL_CODE.exec(issued.stdout.replace(/^Applied.*\n/u, ''))?.groups?.code;
    let redeemed: { device?: { id: string }; token?: string } = {};
    const served = await invoke(['serve', ...configArgs(config)], {
      whileServing: async (hub) => {
        const response = await fetch(new URL('api/v1/operator/devices', hub), {
          body: JSON.stringify({ code, name }),
          headers: { 'content-type': 'application/json' },
          method: 'POST',
        });
        expect(response.status).toBe(200);
        redeemed = (await response.json()) as typeof redeemed;
      },
    });
    expect(served.stdout).not.toContain(redeemed.token ?? 'no token');
    return redeemed.device?.id ?? '';
  };

  expect((await access('devices')).stdout).toContain('No approved devices.\n');
  const lost = await approve('iPhone');
  expect((await access('devices')).stdout).toMatch(
    new RegExp(`^${lost}  iPhone, approved \\S+Z by the local CLI, never used\\n$`, 'u'),
  );

  const revoked = await access('revoke', lost);
  expect(revoked.stdout).toBe('Revoked iPhone. The Hub refuses its next request.\n');
  expect(revoked.code).toBe(0);
  const again = await access('revoke', lost);
  expect(again.stderr).toContain(`No approved device has the id ${lost}.`);
  expect(again.code).toBe(1);
  expect((await access('revoke', 'iPhone')).code).toBe(2);

  expect(await approve('iPhone')).not.toBe(lost);
  const made: { actor_kind: string; operation: string }[] =
    await db.sql`SELECT actor_kind, operation FROM change_records ORDER BY id`;
  expect(made.map((row) => `${row.actor_kind} ${row.operation}`)).toEqual([
    'cli issue_approval_code',
    'device approve_device',
    'cli revoke_device',
    'cli issue_approval_code',
    'device approve_device',
  ]);
});

test('access clients and revoke-client work with no Hub running, and never take a device for a client', async () => {
  await using h = await startHub();
  await using config = await hubConfig(h.db);
  const access = (...argv: string[]) => invoke(['access', ...argv, ...configArgs(config)]);
  expect((await access('clients')).stdout).toBe('No clients.\n');
  const desk = await approveDevice(h, 'Desk Firefox');
  const agent = await createClient(h, desk, 'agent');
  await createClient(h, desk, 'provisioner');
  await operate(h.hub, ['PUT', `/clients/${agent.id}/grants`], {
    body: { grants: ['unpair', 'silence'] },
    token: desk.token,
  });
  expect(agent.id).toBe(desk.id);

  const at = new Date(NOW).toISOString();
  expect((await access('clients')).stdout).toBe(
    [
      `1  agent, granted silence unpair, created ${at} by Desk Firefox, never used\n`,
      `2  provisioner, read-only, created ${at} by Desk Firefox, never used\n`,
    ].join(''),
  );
  const revoked = await access('revoke-client', agent.id);
  expect(revoked.stdout).toBe('Revoked agent. The Hub refuses its next request.\n');
  const again = await access('revoke-client', agent.id);
  expect(again.stderr).toContain(`No client has the id ${agent.id}.`);
  expect(again.code).toBe(1);

  expect((await operate(h.hub, ['GET', '/self'], { token: agent.token })).status).toBe(401);
  expect((await operate(h.hub, ['GET', '/self'], { token: desk.token })).status).toBe(200);
  const [last]: Record<string, unknown>[] = await h.db.sql`
    SELECT actor_kind, operation, target_kind, target_name FROM change_records ORDER BY id DESC`;
  expect(last).toEqual({
    actor_kind: 'cli',
    operation: 'revoke_client',
    target_kind: 'client',
    target_name: 'agent',
  });
});

test('serve lets a connection sit silent longer than the 30 seconds the dashboard waits', async () => {
  await using db = await migratedDatabase();
  await using config = await hubConfig(db);
  const serve = spyOn(Bun, 'serve');
  try {
    await invoke(serveArgs(config), { whileServing: () => Promise.resolve() });
    expect(serve).toHaveBeenCalledWith(expect.objectContaining({ idleTimeout: 60 }));
  } finally {
    serve.mockRestore();
  }
});

test('transcripts delete supports --dry-run, deletes matching generations, and evaluates --before in UTC', async () => {
  const { db, gzipped, live } = await withTranscript(Date.UTC(2026, 9, 1, 20));
  await using _db = db;
  await using config = await hubConfig(db);

  const dry = await invoke([
    'transcripts',
    'delete',
    '--source',
    'claude-code',
    '--dry-run',
    ...configArgs(config),
  ]);
  expect(dry.stdout).toBe(
    `Would delete 1 generation of transcripts, ${String(gzipped)} gzipped bytes.\n`,
  );
  expect(dry.code).toBe(0);
  expect(await live()).toEqual({ n: 1 });

  // Same-day --before keeps it.
  const kept = await invoke([
    'transcripts',
    'delete',
    '--before',
    '2026-10-01',
    ...configArgs(config),
  ]);
  expect(kept.stdout).toBe('Deleted 0 generations of transcripts, 0 gzipped bytes.\n');
  expect(await live()).toEqual({ n: 1 });

  // Next-day --before deletes in UTC even under Asia/Tokyo TZ.
  const zone = process.env.TZ;
  process.env.TZ = 'Asia/Tokyo';
  try {
    const deleted = await invoke([
      'transcripts',
      'delete',
      '--system',
      'laptop-1',
      '--before',
      '2026-10-02',
      ...configArgs(config),
    ]);
    expect(deleted.stdout).toBe(
      `Deleted 1 generation of transcripts, ${String(gzipped)} gzipped bytes.\n`,
    );
    expect(deleted.code).toBe(0);
  } finally {
    if (zone === undefined) {
      delete process.env.TZ;
    } else {
      process.env.TZ = zone;
    }
  }
  expect(await live()).toEqual({ n: 0 });
});

test('transcripts delete refuses missing filters and invalid --before dates', async () => {
  const { db, live } = await withTranscript();
  await using _db = db;
  await using config = await hubConfig(db);

  const noFilter = await invoke(['transcripts', 'delete', ...configArgs(config)]);
  expect(noFilter.stderr).toContain('--system, --source, or --before');
  expect(noFilter.code).not.toBe(0);
  expect(await live()).toEqual({ n: 1 });

  const badDate = await invoke(['transcripts', 'delete', '--before', 'last week']);
  expect(badDate.code).toBe(2);
});

test('serve discovers ~/.config/heimdall/hub.toml with numeric or string port, serves /api/health, and timestamps logs', async () => {
  await using db = await migratedDatabase();
  for (const port of ['0', '"0"']) {
    // oxlint-disable-next-line no-await-in-loop -- one home dir per port format.
    await using home = await homeWithHubConfig([
      'host = "127.0.0.1"',
      `port = ${port}`,
      '[database]',
      `url = "${db.url.href}"`,
    ]);
    const elsewhere = join(home.path, 'elsewhere');
    // oxlint-disable-next-line no-await-in-loop -- sequential setup.
    await mkdir(elsewhere, { recursive: true });
    let health = 0;

    // oxlint-disable-next-line no-await-in-loop -- sequential invoke.
    const { code, stdout } = await invoke(['serve'], {
      cwd: elsewhere,
      env: { HOME: home.path },
      whileServing: async (hub) => {
        health = (await fetch(new URL('api/health', hub))).status;
      },
    });

    expect(health).toBe(200);
    expect(code).toBe(130);
    const lines = stdout.trimEnd().split('\n');
    expect(lines.some((line) => line.includes('Listening on'))).toBe(true);
    for (const line of lines) {
      expect(line).toMatch(TIMESTAMPED);
    }
  }
});

test('serve on a port already in use says which address it could not listen on, and exits 1', async () => {
  await using db = await migratedDatabase();
  await using config = await hubConfig(db);
  const taken = Bun.serve({ fetch: () => new Response(), hostname: '127.0.0.1', port: 0 });
  try {
    const { code, stderr } = await invoke([
      'serve',
      ...configArgs(config),
      '--port',
      String(taken.port),
    ]);

    expect(stderr).toMatch(
      new RegExp(`\\S+Z Could not listen on 127\\.0\\.0\\.1:${String(taken.port)}: \\S`, 'u'),
    );
    expect(code).toBe(1);
  } finally {
    await taken.stop();
  }
});

test('serve logs dropped job run warnings and preserves prior log history when hub.log has untimestamped lines', async () => {
  await using db = await migratedDatabase();
  await storeToken(db.sql, { pairedAt: Date.now(), system: 'laptop-1', token: 'laptop-token' });
  await using config = await hubConfig(db);
  const home = await mkdtemp(join(tmpdir(), 'heimdall-hub-home-'));
  const logDir = join(home, '.local', 'state', 'heimdall');
  const history = '2026-01-02T03:04:05.000Z Listening.\n';
  const startup =
    '› Ignored host in .config/heimdall/hub.toml: Invalid input: expected string, received number\n';
  let ingested = 0;

  try {
    await mkdir(logDir, { recursive: true });
    await writeFile(join(logDir, 'hub.log.1'), history);
    await writeFile(join(logDir, 'hub.log'), startup);

    const { code, stdout } = await invoke(['serve', ...configArgs(config)], {
      env: { HOME: home },
      whileServing: async (hub) => {
        const now = Date.now();
        const started = new Date(now - 3_600_000).toISOString().replace(/\.\d{3}Z$/u, 'Z');
        const response = await fetch(new URL('api/v1/reports', hub), {
          body: JSON.stringify({
            collector: { arch: 'arm64', platform: 'darwin', version: '0.1.0' },
            jobRuns: { runs: [{ exitStatus: 256, finished: started, job: 'backup', started }] },
            samples: [sample(now)],
            schemaVersion: REPORT_SCHEMA_VERSION,
            sentAt: now,
            system: 'laptop-1',
          }),
          headers: { authorization: 'Bearer laptop-token', 'content-type': 'application/json' },
          method: 'POST',
        });
        ingested = response.status;
      },
    });

    expect(ingested).toBe(200);
    expect(
      stdout.match(/Dropped a job run from laptop-1 \(job backup, .*exitStatus.*/gu),
    ).toHaveLength(1);
    expect(await readFile(join(logDir, 'hub.log.1'), 'utf8')).toBe(history);
    expect(await readFile(join(logDir, 'hub.log'), 'utf8')).toBe(startup);
    expect(code).toBe(130);
  } finally {
    await rm(home, { force: true, recursive: true });
  }
});

test('serve prunes old Vitals and ended Service stops as it starts, and says nothing about it', async () => {
  await using db = await migratedDatabase();
  const now = Date.now();
  await storeReport(db.sql, {
    onWarn: () => undefined,
    receivedAt: now,
    report: {
      collector: { arch: 'arm64', platform: 'darwin', version: '0.1.0' },
      samples: [sample(now - 20 * 86_400_000)],
      schemaVersion: REPORT_SCHEMA_VERSION,
      sentAt: now,
      system: 'laptop-1',
    },
    token: 'laptop-token',
  });
  const old = new Date(now - 91 * 86_400_000);
  const recent = new Date(now);
  await db.sql`
    INSERT INTO service_stops (system, service, stopped_at, ongoing, restarts, sent_at, received_at)
    VALUES ('laptop-1', 'old', ${old}, false, 0, ${recent}, ${recent}),
           ('laptop-1', 'ongoing', ${old}, true, 0, ${recent}, ${recent}),
           ('laptop-1', 'recent', ${recent}, false, 0, ${recent}, ${recent})
  `;
  await using config = await hubConfig(db);

  const { code, stderr, stdout } = await invoke(serveArgs(config));

  expect((await db.sql`SELECT count(*)::int AS n FROM vitals_samples`)[0].n).toBe(0);
  const stops: { service: string }[] =
    await db.sql`SELECT service FROM service_stops ORDER BY service`;
  expect(stops.map((row) => row.service)).toEqual(['ongoing', 'recent']);
  expect(stdout).not.toContain('prune');
  expect(stderr).not.toContain('prune');
  expect(code).toBe(130);
});

test('serve judges Conditions on startup and withholds stale System right after a Hub outage', async () => {
  await using active = await databaseWithSilentSystem(30_000);
  await using activeCfg = await hubConfig(active);
  const res1 = await invoke(serveArgs(activeCfg));
  const open1: { kind: string; system: string }[] =
    await active.sql`SELECT system, kind FROM conditions WHERE cleared_at IS NULL`;
  expect(open1.map((c) => [c.system, c.kind])).toEqual([['server-1', 'system_stale']]);
  expect(res1.stderr).not.toContain('judge');
  expect(res1.code).toBe(130);

  await using outage = await databaseWithSilentSystem(3_600_000);
  await using outageCfg = await hubConfig(outage);
  const res2 = await invoke(serveArgs(outageCfg));
  expect(await outage.sql`SELECT kind FROM conditions WHERE cleared_at IS NULL`).toEqual([]);
  expect(res2.code).toBe(130);
});

test('serve loads bundled and configured/env price overrides, and fails before touching DB on invalid overrides', async () => {
  await using db = await migratedDatabase();
  await using prices = await priceFile(OVERRIDE);
  await using config = await hubConfig(db, ['[prices]', `overrides = "${prices.path}"`]);

  const { code, stderr } = await invoke(serveArgs(config));
  const rows: { n: number; source: string }[] = await db.sql`
    SELECT source, count(*)::int AS n FROM model_prices GROUP BY source ORDER BY source
  `;
  expect(rows.map((row) => row.source)).toEqual(['bundled', 'configured']);
  expect(rows.find((row) => row.source === 'bundled')?.n).toBeGreaterThan(0);
  expect(rows.find((row) => row.source === 'configured')?.n).toBe(1);
  expect(stderr).toBe('');
  expect(code).toBe(130);

  // Also accepted via HEIMDALL_PRICE_OVERRIDES.
  await using envDb = await migratedDatabase();
  await using envCfg = await hubConfig(envDb);
  await invoke(serveArgs(envCfg), { env: { HEIMDALL_PRICE_OVERRIDES: prices.path } });
  const [envRow]: { n: number }[] =
    await envDb.sql`SELECT count(*)::int AS n FROM model_prices WHERE source = 'configured'`;
  expect(envRow?.n).toBe(1);

  // Invalid overrides file stops before touching DB.
  await using fresh = await testDatabase();
  await using bad = await priceFile('{"prices": [{"model": "m"}]}');
  await using freshCfg = await hubConfig(fresh);
  const failed = await invoke(serveArgs(freshCfg), { env: { HEIMDALL_PRICE_OVERRIDES: bad.path } });
  expect(failed.stderr).toContain('Could not read the price overrides in');
  expect(failed.stderr).toContain('prices.json');
  expect(failed.code).not.toBe(0);
  expect((await fresh.sql`SELECT to_regclass('model_prices') AS found`)[0].found).toBeNull();
});

test('service install refuses source execution, service status reports the unit, and -v names the config file', async () => {
  const install = await invoke(['service', 'install', '--port', '9090']);
  expect(install.stderr).toContain('not a compiled binary');
  expect(install.code).toBe(1);

  await using home = await homeWithHubConfig(['port = 9191']);
  const status = await invoke(['service', 'status', '-v'], { env: { HOME: home.path } });
  expect(status.stdout).toStartWith('com.dbtlr.heimdall.hub: ');
  expect(status.stdout).toContain('~/.local/state/heimdall/hub.log');
  expect(status.stderr).toMatch(/› Read configuration from \S*hub\.toml\./u);
  expect(status.code).toBe(0);
});

test('serve stops with code 2 on unknown keys, top-level database, wrong types, and refused option values', async () => {
  const cases: [string[], RegExp | string][] = [
    [
      [`database = "${UNREACHED_DATABASE.href}"`, 'port = 0'],
      /Configuration value database in \S*hub\.toml: /u,
    ],
    [['host = 5'], /Configuration value host in \S*hub\.toml: /u],
    [['port = "eighty"'], /Option "--port" \(from port in \S*hub\.toml\): /u],
    [['hots = "127.0.0.1"', 'port = 0'], 'hots'],
    [['[database]', 'passwrd = "x"'], 'passwrd'],
    [['[prices]', 'sorce = "off"'], 'sorce'],
  ];
  for (const [lines, expected] of cases) {
    // oxlint-disable-next-line no-await-in-loop -- one config file per invalid case.
    await using config = await configFile(lines);
    // oxlint-disable-next-line no-await-in-loop -- sequential CLI invocations.
    const { code, stderr } = await invoke(serveArgs(config));
    expect(code).toBe(2);
    if (typeof expected === 'string') {
      expect(stderr).toContain(expected);
    } else {
      expect(stderr).toMatch(expected);
    }
  }
});

test('service status stops with code 2 on unknown keys, invalid ports, or malformed TOML in home hub.toml', async () => {
  const cases: [string, string][] = [
    ['prot = 8080', 'prot'],
    ['port = "eighty"', 'port'],
    ['port = 70000', 'port'],
    ['port = ', 'line 1'],
  ];
  for (const [line, named] of cases) {
    // oxlint-disable-next-line no-await-in-loop -- one home config per invalid case.
    await using home = await homeWithHubConfig([line]);
    // oxlint-disable-next-line no-await-in-loop -- sequential CLI invocations.
    const { code, stderr, stdout } = await invoke(['service', 'status'], {
      env: { HOME: home.path },
    });
    expect(stderr).toContain(named);
    expect(stdout).toBe('');
    expect(code).toBe(2);
  }
});

test('serve refuses invalid [delivery] in explicit config or home hub.toml before opening DB, and invalid [conditions] it would import', async () => {
  await using config = await configFile([
    'host = "127.0.0.1"',
    'port = 0',
    '[database]',
    `url = "${UNREACHED_DATABASE.href}"`,
    '[delivery]',
    'url = "https://ntfy.example"',
    'topic = "not a topic"',
    'dashboard = "https://dashboard.example/"',
  ]);
  const explicit = await invoke(['serve', ...configArgs(config)]);
  expect(explicit.stderr).toContain('Invalid Hub delivery settings: delivery.topic');
  expect(explicit.stderr).not.toContain('not a topic');
  expect(explicit.stderr).not.toContain('database');
  expect(explicit.code).toBe(1);

  await using homeDelivery = await homeWithHubConfig([
    '[database]',
    `url = "${UNREACHED_DATABASE.href}"`,
    '[delivery]',
    'url = "https://ntfy.example"',
    'topic = "not a topic"',
    'dashboard = "https://dashboard.example/"',
  ]);
  const fromHomeDelivery = await invoke(['serve'], { env: { HOME: homeDelivery.path } });
  expect(fromHomeDelivery.stderr).toContain('Invalid Hub delivery settings: delivery.topic');
  expect(fromHomeDelivery.code).toBe(1);

  await using db = await migratedDatabase();
  await using homeCond = await homeWithHubConfig([
    '[database]',
    `url = "${db.url.href}"`,
    '[conditions.disk]',
    'note = 80',
  ]);
  const fromHomeCond = await invoke(['serve'], { env: { HOME: homeCond.path } });
  expect(fromHomeCond.stderr).toContain('Invalid Hub Condition limits');
  expect(fromHomeCond.code).toBe(1);
});

test('serve with [delivery] pushes open alerts to ntfy without logging secrets and preserves delivery status when idle', async () => {
  using ntfy = stubNtfy();
  await using db = await migratedDatabase();
  await storeToken(db.sql, { pairedAt: Date.now(), system: 'server-1', token: 'server-token' });
  await db.sql`INSERT INTO systems (name, last_seen_at) VALUES ('server-1', now())`;
  await db.sql.begin((tx) =>
    raise(tx, {
      kind: 'service_down',
      now: new Date(),
      reason: 'nginx: inactive (dead).',
      subject: 'nginx',
      system: 'server-1',
    }),
  );
  await using config = await hubConfig(db, [
    '[delivery]',
    `url = "${ntfy.server.url.href}"`,
    'topic = "heimdall-x7Qp"',
    'token = "tk_s3cret"',
    'dashboard = "https://dashboard.example/"',
  ]);

  const { code, stderr, stdout } = await invoke(['serve', ...configArgs(config)], {
    whileServing: async () => {
      for (let tries = 0; ntfy.received.length === 0 && tries < 100; tries += 1) {
        // oxlint-disable-next-line no-await-in-loop -- polls until the push arrives.
        await Bun.sleep(20);
      }
    },
  });

  expect(ntfy.received.map((r) => r.body)).toEqual([
    expect.objectContaining({ title: 'Service down on server-1: nginx', topic: 'heimdall-x7Qp' }),
  ]);
  expect(stdout).toContain(`Delivering alerts through ${ntfy.server.url.host}.`);
  expect(`${stdout}${stderr}`).not.toContain('heimdall-x7Qp');
  expect(`${stdout}${stderr}`).not.toContain('tk_s3cret');
  expect(code).toBe(130);

  // With nothing due, starting serve with [delivery] leaves failing_since intact.
  await db.sql`UPDATE delivery_status SET failing_since = ${FAILING_SINCE}`;
  await invoke(['serve', ...configArgs(config)]);
  expect(await failingRun(db)).toEqual([new Date(FAILING_SINCE).toISOString()]);
});

test('serve without a [delivery] section clears a stored failing delivery status', async () => {
  await using db = await migratedDatabase();
  await db.sql`UPDATE delivery_status SET failing_since = now()`;
  await using config = await hubConfig(db);

  const { code } = await invoke(['serve', ...configArgs(config)]);

  expect(await failingRun(db)).toEqual([null]);
  expect(code).toBe(130);
});

test('delivery test publishes to ntfy without leaking secrets, clears stored failing runs, and supports home hub.toml', async () => {
  using ntfy = stubNtfy();
  await using db = await migratedDatabase();
  await db.sql`UPDATE delivery_status SET failing_since = ${FAILING_SINCE}`;
  await using config = await deliveryConfig(ntfy.server.url, db.url);

  const { code, stderr, stdout } = await invoke(['delivery', 'test', ...configArgs(config)]);
  expect(ntfy.received).toEqual([
    {
      authorization: 'Bearer tk_s3cret',
      body: {
        click: 'https://dashboard.example/',
        message: 'Alert delivery works. This message is only a test.',
        priority: 2,
        tags: ['white_check_mark'],
        title: 'Heimdall test',
        topic: 'heimdall-x7Qp',
      },
    },
  ]);
  expect(stdout).toContain(`Sent a test message through ${ntfy.server.url.host}.\n`);
  expect(`${stdout}${stderr}`).not.toContain('heimdall-x7Qp');
  expect(`${stdout}${stderr}`).not.toContain('tk_s3cret');
  expect(stderr).toBe('');
  expect(await failingRun(db)).toEqual([null]);
  expect(await testRecords(db)).toEqual([{ actor_kind: 'cli', outcome: 'applied', reason: null }]);
  expect(code).toBe(0);

  // Home lookup also works.
  await using home = await homeWithHubConfig([
    '[database]',
    `url = "${db.url.href}"`,
    '[delivery]',
    `url = "${ntfy.server.url.href}"`,
    'topic = "heimdall-x7Qp"',
    'dashboard = "https://dashboard.example/"',
  ]);
  const fromHome = await invoke(['delivery', 'test'], { env: { HOME: home.path } });
  expect(fromHome.stdout).toContain(`Sent a test message through ${ntfy.server.url.host}.`);
  expect(fromHome.code).toBe(0);
});

test('an unpair interrupted while it waits for a delivery pass leaves the System paired', async () => {
  await using db = await migratedDatabase();
  await storeToken(db.sql, { pairedAt: Date.now(), system: 'laptop-1', token: 'laptop-token' });
  await using config = await hubConfig(db);
  const pass = await db.sql.reserve();
  const stop = new AbortController();
  await pass`SELECT pg_advisory_lock(hashtext(${DELIVERY_LOCK}))`;

  const unpairing = invoke(['unpair', 'laptop-1', ...configArgs(config)], { stop: stop.signal });
  await lockWaits(db.sql, 1);
  stop.abort();
  await pass`SELECT pg_advisory_unlock(hashtext(${DELIVERY_LOCK}))`;
  await pass.release();

  expect((await unpairing).stdout).toBe('');
  expect(await db.sql`SELECT system FROM paired_systems`).toHaveLength(1);
  expect(await db.sql`SELECT id FROM change_records`).toHaveLength(0);
});

test('delivery test reports unreachable DB after sending, and handles 403 or unreachable ntfy without clearing failing runs', async () => {
  // Reachable ntfy + unreachable DB still reports sent and exits 1 naming DB.
  using okNtfy = stubNtfy();
  await using okCfg = await deliveryConfig(okNtfy.server.url);
  const dbFail = await invoke(['delivery', 'test', ...configArgs(okCfg)]);
  expect(okNtfy.received).toHaveLength(1);
  expect(dbFail.stdout).toContain(`Sent a test message through ${okNtfy.server.url.host}.\n`);
  expect(dbFail.stderr).toContain('Could not record the test. Could not reach the database:');
  expect(dbFail.code).toBe(1);

  // 403 from ntfy preserves stored failing_since and redacts secrets.
  using deniedNtfy = stubNtfy(403);
  await using db = await migratedDatabase();
  await db.sql`UPDATE delivery_status SET failing_since = ${FAILING_SINCE}`;
  await using deniedCfg = await deliveryConfig(deniedNtfy.server.url, db.url);
  const denied = await invoke(['delivery', 'test', ...configArgs(deniedCfg)]);
  expect(denied.stderr).toContain('Could not send the test message: The ntfy server answered 403.');
  expect(`${denied.stdout}${denied.stderr}`).not.toContain('heimdall-x7Qp');
  expect(`${denied.stdout}${denied.stderr}`).not.toContain('tk_s3cret');
  expect(await failingRun(db)).toEqual([new Date(FAILING_SINCE).toISOString()]);
  expect(await testRecords(db)).toEqual([
    {
      actor_kind: 'cli',
      outcome: 'failed',
      reason: 'The ntfy server answered 403, so check the topic and the access token in hub.toml.',
    },
  ]);
  expect(denied.code).toBe(1);

  // Unreachable ntfy fails cleanly without leaking secrets.
  const dead = stubNtfy();
  const { url } = dead.server;
  dead[Symbol.dispose]();
  await using deadCfg = await deliveryConfig(url);
  const unreached = await invoke(['delivery', 'test', ...configArgs(deadCfg)]);
  expect(unreached.stderr).toContain('Could not send the test message:');
  // The database was not reached either, so nothing recorded the test.
  expect(unreached.stderr).toContain('Could not record the test. Could not reach the database:');
  expect(`${unreached.stdout}${unreached.stderr}`).not.toContain('heimdall-x7Qp');
  expect(`${unreached.stdout}${unreached.stderr}`).not.toContain('tk_s3cret');
  expect(unreached.code).toBe(1);
});

test('delivery test sends nothing while another test is being sent', async () => {
  using ntfy = stubNtfy();
  await using db = await migratedDatabase();
  await db.sql.begin((tx) => startDeliveryTest(tx, { actor: CLI_ACTOR, now: Date.now() }));
  await using config = await deliveryConfig(ntfy.server.url, db.url);
  const { code, stderr, stdout } = await invoke(['delivery', 'test', ...configArgs(config)]);
  expect(stderr).toContain('Another test message is being sent.');
  expect(stdout).toBe('');
  expect(code).toBe(1);
  expect(ntfy.received).toEqual([]);
  expect(await testRecords(db)).toHaveLength(1);
});

test('delivery test refuses missing or invalid [delivery] sections', async () => {
  await using noneCfg = await configFile(['[database]', `url = "${UNREACHED_DATABASE.href}"`]);
  const none = await invoke(['delivery', 'test', ...configArgs(noneCfg)]);
  expect(none.stderr).toContain('no [delivery] section');
  expect(none.stdout).toBe('');
  expect(none.code).toBe(1);

  await using invalidCfg = await configFile([
    '[database]',
    `url = "${UNREACHED_DATABASE.href}"`,
    '[delivery]',
    'url = "https://ntfy.example"',
    'topic = "not a topic"',
    'dashboard = "https://dashboard.example/"',
  ]);
  const invalid = await invoke(['delivery', 'test', ...configArgs(invalidCfg)]);
  expect(invalid.stderr).toContain('Invalid Hub delivery settings: delivery.topic');
  expect(invalid.stderr).not.toContain('not a topic');
  expect(invalid.code).toBe(1);
});
