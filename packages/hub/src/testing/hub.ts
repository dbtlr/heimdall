import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gzip as gzipCallback } from 'node:zlib';

import { PURGE_SCOPES, REPORT_SCHEMA_VERSION, TRANSCRIPT_OFFSET_HEADER } from '@heimdall/schema';
import type { Report } from '@heimdall/schema';
import { sample } from '@heimdall/schema/testing';
import type { SQL } from 'bun';
import { z } from 'zod';

import { issueApprovalCode, lockApprovals, redeemApprovalCode } from '../approvals.ts';
import { CLI_ACTOR } from '../change-records.ts';
import { createClient as storeClient } from '../clients.ts';
import type { LocalSecrets } from '../delivery-config.ts';
import { deliveryPass } from '../delivery-pass.ts';
import { deliveryArea, openDelivery } from '../delivery-settings.ts';
import { createHub } from '../hub.ts';
import { LIMITS_AREA } from '../limit-settings.ts';
import { issueCode as storeCode, unpairSystem } from '../pairing.ts';
import { PRICES_AREA } from '../price-settings.ts';
import type { PriceInputs } from '../price-settings.ts';
import { purgeSystem as purge } from '../purge-run.ts';
import { RETENTION_AREA } from '../retention-settings.ts';
import { secretBox, secretKeyPath } from '../secret-box.ts';
import { lockDelivery } from '../silences.ts';
import { recordRejection as storeRejection, storeReport as storeReportIn } from '../store.ts';
import { runningSettings } from '../stored-settings.ts';
import { storeToken } from '../tokens.ts';
import { migratedDatabase } from './postgres.ts';

export { startTestServer, stopTestServer } from './postgres.ts';

// Ends a System's pairing or withdraws its waiting code, as `heimdall-hub unpair` does.
export const unpair = (sql: SQL, system: string, now = NOW) =>
  sql.begin(async (tx: SQL) => {
    await lockDelivery(tx, 10_000);
    return unpairSystem(tx, { actor: CLI_ACTOR, now, system });
  });

// Stores a Report as the Hub does, whether or not its token stands.
export const storeReport = async (
  sql: SQL,
  { onWarn, ...input }: Parameters<typeof storeReportIn>[1] & { onWarn: (message: string) => void },
) => {
  const { warnings, ...result } = await sql.begin((tx: SQL) => storeReportIn(tx, input));
  for (const warning of warnings) {
    onWarn(warning);
  }
  return result;
};

// Records a rejected Report as the Hub does.
export const recordRejection = (sql: SQL, input: Parameters<typeof storeRejection>[1]) =>
  sql.begin((tx: SQL) => storeRejection(tx, input));

// Purges a System as `heimdall-hub purge system` does. With `review`, which the CLI never
// sends, it purges only while that still describes what the System holds.
export const purgeSystem = (
  sql: SQL,
  {
    now = NOW,
    review,
    system,
    transcripts,
  }: { now?: number; review?: string; system: string; transcripts: boolean },
) =>
  purge(sql, {
    actor: CLI_ACTOR,
    now,
    review,
    scope: transcripts ? PURGE_SCOPES : ['monitoring'],
    system,
  });
export { settleLostPurges } from '../purge-run.ts';
export { previewPurge } from '../purge-preview.ts';

// Seeds Sessions, Harness processes, Vitals, and Conditions at times on a timeline. seedParsers
// makes this Hub's parser versions current first, for a database that a Hub will run on.
export { CWD, seedParsers, timeline } from './timeline.ts';
export type { RequestFixture, SubagentFixture, ToolCallFixture } from './timeline.ts';

// What the dashboard's dev seed uses to fill a scratch database the way a Hub
// would: migrate it, pair Systems, store Reports, and load the price table.
export { appliedSettings, conditionOverrides } from '../applied-settings.ts';
export { parseConditionLimits, storeConditionLimits } from '../condition-limits.ts';
export { deliveryArea, deliveryEdits, documentDelivery } from '../delivery-settings.ts';
export { documentLimits, LIMITS_AREA } from '../limit-settings.ts';
export { secretBox, secretKeyPath } from '../secret-box.ts';
export { applyDocument, changeSettings, runningSettings } from '../stored-settings.ts';
export { migrate } from '../migrations.ts';
export { BUNDLED_PRICES } from '../prices.ts';
export { documentPrices, priceEdits, PRICES_AREA } from '../price-settings.ts';
export type { PriceInputs } from '../price-settings.ts';
export { syncPrices } from '../price-table.ts';
export { previewRetention } from '../retention-preview.ts';
export { documentRetention, RETENTION_AREA } from '../retention-settings.ts';
export { pruneVitals } from '../retention.ts';
export { refreshSessionInsight } from '../stored-insight.ts';
export { storeToken } from '../tokens.ts';

// What the Collectors page is checked against and seeded with: issuing and
// redeeming Pairing codes, a rejected Report, and the Hub's stale judgment.
export const issueCode = (sql: SQL, input: { now: number; system: string }) =>
  sql.begin((tx: SQL) => storeCode(tx, { ...input, actor: CLI_ACTOR }));
export { redeemCode } from '../pairing.ts';
export { evaluateSystemConditions, SYSTEM_CONDITION_THRESHOLDS } from '../system-conditions.ts';

// Reads back what the Hub derived about each System.
export { listSystems } from './systems.ts';

// A stand-in ntfy server and a channel to it.
export { channelTo, deliverySectionTo, stubNtfy, TOPIC } from './ntfy.ts';

// What the dashboard's Hub status page is checked against: the Hub's own
// status recorder, listening heartbeat, and delivery pass, and which
// upstreams the Hub checks.
export { deliverAlerts } from '../delivery.ts';
export { hubStatusRecorder } from '../hub-status.ts';
export { PASS_SCHEDULES } from '../serve.ts';
export { LITELLM_PRICE_LIST } from '../price-list.ts';
export { recordListening } from '../listening.ts';
export { checkedUpstream } from '../upstream-releases.ts';

// gzip, as the Collector packs a chunk.
export const gzip = promisify(gzipCallback);

export const NOW = Date.UTC(2026, 9, 6, 12, 0, 0);

// The Condition limits a Hub that started at `startedAt` uses, with `section` as
// its `[conditions]`. They are not loaded until `start`.
export const testLimits = (
  sql: SQL,
  {
    now = () => NOW,
    section,
    startedAt = NOW,
    warn = () => {},
  }: {
    now?: () => number;
    section?: unknown;
    startedAt?: number;
    warn?: (message: string) => void;
  } = {},
) => runningSettings({ area: LIMITS_AREA, now, section, sql, startedAt, warn });

// The price settings a Hub uses, with `section` as what startup configuration says
// of prices. They are not loaded until `start`.
export const testPrices = (
  sql: SQL,
  {
    now = () => NOW,
    section,
    startedAt = NOW,
    warn = () => {},
  }: {
    now?: () => number;
    section?: PriceInputs;
    startedAt?: number;
    warn?: (message: string) => void;
  } = {},
) => runningSettings({ area: PRICES_AREA, now, section, sql, startedAt, warn });

// The retention windows a Hub uses. They are not loaded until `start`.
export const testRetention = (
  sql: SQL,
  {
    now = () => NOW,
    startedAt = NOW,
    warn = () => {},
  }: { now?: () => number; startedAt?: number; warn?: (message: string) => void } = {},
) => runningSettings({ area: RETENTION_AREA, now, section: undefined, sql, startedAt, warn });

// The delivery settings a Hub whose account's home is `home` uses, with `section`
// as its `[delivery]` and `local` as its files. They are not loaded until `start`.
export const testDelivery = (
  sql: SQL,
  {
    home,
    local,
    now = () => NOW,
    section,
    startedAt = NOW,
    warn = () => {},
  }: {
    home: string;
    local?: LocalSecrets | undefined;
    now?: () => number;
    section?: unknown;
    startedAt?: number;
    warn?: (message: string) => void;
  },
) => {
  const box = secretBox(secretKeyPath(home));
  const running = runningSettings({
    area: deliveryArea({ box, local }),
    now,
    section,
    sql,
    startedAt,
    warn,
  });
  return {
    box,
    open: (settings: Parameters<typeof openDelivery>[0]) => openDelivery(settings, { box, local }),
    running,
  };
};

// A Hub on a migrated database, holding nothing a test before it stored, where two Systems are paired, with
// tokens a test can name. The wall clock reads `clock.now` and the monotonic
// clock `clock.elapsed`, so a test can move either between requests. `delivery` is
// its `[delivery]` section, which it has imported and uses. `home` holds its key.
export const startHub = async ({
  delivery: section,
  local,
  ...options
}: { delivery?: unknown; fresh?: boolean; local?: LocalSecrets } = {}) => {
  const db = await migratedDatabase(options);
  const home = await mkdtemp(join(tmpdir(), 'heimdall-hub-home-'));
  await storeToken(db.sql, { pairedAt: NOW, system: 'server-1', token: 'server-token' });
  await storeToken(db.sql, { pairedAt: NOW, system: 'laptop-1', token: 'laptop-token' });
  const clock = { elapsed: 0, now: NOW };
  const errors: unknown[] = [];
  const warnings: string[] = [];
  const limits = testLimits(db.sql, {
    now: () => clock.now,
    warn: (message) => warnings.push(message),
  });
  const {
    box,
    open,
    running: delivery,
  } = testDelivery(db.sql, {
    home,
    local,
    now: () => clock.now,
    section,
    warn: (message) => warnings.push(message),
  });
  const prices = testPrices(db.sql, {
    now: () => clock.now,
    warn: (message) => warnings.push(message),
  });
  const retention = testRetention(db.sql, {
    now: () => clock.now,
    warn: (message) => warnings.push(message),
  });
  if (section !== undefined) {
    await delivery.start();
  }
  const hub = createHub({
    delivery,
    elapsed: () => clock.elapsed,
    limits,
    now: () => clock.now,
    onError: (error) => errors.push(error),
    onWarn: (message) => warnings.push(message),
    openDelivery: open,
    prices,
    retention,
    sql: db.sql,
  });
  const logged: string[] = [];
  return {
    box,
    clock,
    db,
    delivery,
    // The delivery pass that `serve` runs on a timer.
    deliveryPass: deliveryPass({
      log: (message) => logged.push(message),
      now: () => clock.now,
      open,
      running: delivery,
      sql: db.sql,
    }),
    errors,
    home,
    hub,
    limits,
    logged,
    openDelivery: open,
    prices,
    retention,
    warnings,
    [Symbol.asyncDispose]: async () => {
      await hub.purges.stop();
      await db[Symbol.asyncDispose]();
      await rm(home, { force: true, recursive: true });
    },
  };
};

export type Hub = Awaited<ReturnType<typeof startHub>>;

// Starts `waiting` while another session holds the advisory lock `lock`, runs
// `work` once it waits for that lock, and answers what it came to after.
export const whileLocked = async <T>(
  h: Hub,
  lock: string,
  waiting: () => Promise<T>,
  work: () => Promise<unknown>,
) => {
  const holder = await h.db.sql.reserve();
  await holder`SELECT pg_advisory_lock(hashtext(${lock}))`;
  const waited = waiting();
  try {
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- polls for the wait to begin.
      const [row]: { n: number }[] = await holder`
        SELECT count(*)::int AS n FROM pg_locks l JOIN pg_database d ON d.oid = l.database
        WHERE l.locktype = 'advisory' AND NOT l.granted AND d.datname = current_database()
      `;
      if (row?.n === 1) {
        break;
      }
      // oxlint-disable-next-line no-await-in-loop -- polls for the wait to begin.
      await Bun.sleep(5);
    }
    await work();
  } finally {
    await holder`SELECT pg_advisory_unlock(hashtext(${lock}))`;
    await holder.release();
  }
  return waited;
};

// Issues a Pairing code for `system` at the Hub's current time, as `heimdall-hub pair` does.
export const issue = async (h: Hub, system: string) =>
  (await issueCode(h.db.sql, { now: h.clock.now, system })).code;

// Issues an approval code as the local CLI does.
export const issueApproval = (h: Hub) =>
  h.db.sql.begin(async (tx) => {
    await lockApprovals(tx);
    return issueApprovalCode(tx, { actor: CLI_ACTOR, now: h.clock.now });
  });

// Approves a device named `name` with a code the local CLI issued.
export const approveDevice = async (h: Hub, name: string) => {
  const { code } = await issueApproval(h);
  const result = await h.db.sql.begin(async (tx) => {
    await lockApprovals(tx);
    return redeemApprovalCode(tx, { code, name, now: h.clock.now });
  });
  if (result.kind !== 'approved') {
    throw new Error(`Could not approve ${name}: ${result.kind}`);
  }
  return { ...result.device, token: result.token };
};

// Creates a client named `name` as the device `by` does.
export const createClient = async (h: Hub, by: { id: string; name: string }, name: string) => {
  const actor = { id: by.id, kind: 'device' as const, name: by.name };
  const result = await h.db.sql.begin(async (tx) => {
    await lockApprovals(tx);
    return storeClient(tx, { actor, name, now: h.clock.now });
  });
  if (result.kind !== 'created') {
    throw new Error(`Could not create ${name}: ${result.kind}`);
  }
  return { id: result.client.id, name: result.client.name, token: result.token };
};

// An answer of the operator API, read.
export const answerOf = async (sent: Promise<Response>) => {
  const response = await sent;
  const body = z.record(z.string(), z.unknown()).parse(await response.json());
  return { body, response, status: response.status };
};

// The status and code of a refused request, which always gives its reason.
export const refusalOf = async (sent: Promise<Response>) => {
  const { body, status } = await answerOf(sent);
  if (typeof body.error !== 'string') {
    throw new Error(`An answer of ${String(status)} gave no reason.`);
  }
  return [status, body.code];
};

// Sends a request to the operator API with `body` as JSON, the way the
// dashboard forwards a browser's.
export const operate = (
  hub: ReturnType<typeof createHub>,
  [method, path]: readonly [method: string, path: string],
  {
    body,
    headers,
    token,
  }: { body?: unknown; headers?: Record<string, string>; token?: string } = {},
) =>
  hub.fetch(
    new Request(`http://hub.test/api/v1/operator${path}`, {
      ...(body === undefined
        ? {}
        : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...bearer(token),
        ...headers,
      },
      method,
    }),
  );

// The times of a sample every 15 seconds from `from` until before `to` (epoch
// milliseconds): the span a System was awake for.
export const sampleTimes = (from: number, to: number) =>
  Array.from({ length: Math.floor((to - from) / 15_000) }, (_, i) => from + i * 15_000);

export const report = (system: string, times: number[]): Report => ({
  collector: { arch: 'arm64', platform: 'darwin', version: '0.1.0' },
  samples: times.map(sample),
  schemaVersion: REPORT_SCHEMA_VERSION,
  sentAt: NOW,
  system,
});

// Sends a body to the ingest endpoint the way the Collector does.
export const push = (
  hub: ReturnType<typeof createHub>,
  body: unknown,
  { token }: { token?: string } = {},
) =>
  hub.fetch(
    new Request('http://hub.test/api/v1/reports', {
      body: typeof body === 'string' ? body : JSON.stringify(body),
      headers: {
        'content-type': 'application/json',
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      },
      method: 'POST',
    }),
  );

const bearer = (token: string | undefined): Record<string, string> =>
  token === undefined ? {} : { authorization: `Bearer ${token}` };

// Opens a transcript generation the way the Collector does.
export const openGeneration = (
  hub: ReturnType<typeof createHub>,
  body: unknown,
  { token }: { token?: string } = {},
) =>
  hub.fetch(
    new Request('http://hub.test/api/v1/transcripts/generations', {
      body: typeof body === 'string' ? body : JSON.stringify(body),
      headers: { 'content-type': 'application/json', ...bearer(token) },
      method: 'POST',
    }),
  );

// Sends one transcript chunk the way the Collector does: `content` is gzipped
// unless it is bytes already, and `offset` is omitted when undefined.
export const sendChunk = async (
  hub: ReturnType<typeof createHub>,
  generation: number | string,
  {
    content,
    offset,
    token,
  }: { content: string | Uint8Array; offset?: number | string; token?: string },
) => {
  const body = new Uint8Array(typeof content === 'string' ? await gzip(content) : content);
  return hub.fetch(
    new Request(`http://hub.test/api/v1/transcripts/generations/${String(generation)}/chunks`, {
      body,
      headers: {
        'content-type': 'application/gzip',
        ...bearer(token),
        ...(offset === undefined ? {} : { [TRANSCRIPT_OFFSET_HEADER]: String(offset) }),
      },
      method: 'POST',
    }),
  );
};

// Redeems a Pairing code the way the Collector does.
export const redeem = (hub: ReturnType<typeof createHub>, body: unknown) =>
  hub.fetch(
    new Request('http://hub.test/api/v1/pair', {
      body: typeof body === 'string' ? body : JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    }),
  );

// Resolves once `count` sessions wait for a lock.
export const lockWaits = async (sql: SQL, count: number) => {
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

// A TCP server on a free port that accepts connections and never replies.
export const silentServer = () => {
  const server = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {}, open() {} } });
  return { port: server.port, [Symbol.asyncDispose]: async () => server.stop(true) };
};

// What `promise` rejects with, or undefined when it resolves.
export const failure = async (promise: Promise<unknown>): Promise<unknown> => {
  try {
    await promise;
    return undefined;
  } catch (error) {
    return error;
  }
};
