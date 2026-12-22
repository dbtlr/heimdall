import { promisify } from 'node:util';
import { gzip as gzipCallback } from 'node:zlib';

import { REPORT_SCHEMA_VERSION, TRANSCRIPT_OFFSET_HEADER } from '@heimdall/schema';
import type { Report } from '@heimdall/schema';
import { sample } from '@heimdall/schema/testing';
import type { SQL } from 'bun';
import { z } from 'zod';

import { issueApprovalCode, lockApprovals, redeemApprovalCode } from '../approvals.ts';
import { CLI_ACTOR } from '../change-records.ts';
import { createClient as storeClient } from '../clients.ts';
import type { DeliveryChannel } from '../delivery-config.ts';
import { createHub } from '../hub.ts';
import { LIMITS_AREA } from '../limit-settings.ts';
import { issueCode as storeCode, unpairSystem } from '../pairing.ts';
import { lockDelivery } from '../silences.ts';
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

// Seeds Sessions, Harness processes, Vitals, and Conditions at times on a timeline.
export { CWD, timeline } from './timeline.ts';
export type { RequestFixture, SubagentFixture, ToolCallFixture } from './timeline.ts';

// What the dashboard's dev seed uses to fill a scratch database the way a Hub
// would: migrate it, pair Systems, store Reports, and load the price table.
export { appliedSettings, conditionOverrides } from '../applied-settings.ts';
export { parseConditionLimits, storeConditionLimits } from '../condition-limits.ts';
export { documentLimits, LIMITS_AREA } from '../limit-settings.ts';
export { applyDocument, changeSettings, runningSettings } from '../stored-settings.ts';
export { migrate } from '../migrations.ts';
export { BUNDLED_PRICES } from '../prices.ts';
export { syncPrices } from '../price-table.ts';
export { storeReport } from '../store.ts';
export { refreshSessionInsight } from '../stored-insight.ts';
export { storeToken } from '../tokens.ts';

// What the Collectors page is checked against and seeded with: issuing and
// redeeming Pairing codes, a rejected Report, and the Hub's stale judgment.
export const issueCode = (sql: SQL, input: { now: number; system: string }) =>
  sql.begin((tx: SQL) => storeCode(tx, { ...input, actor: CLI_ACTOR }));
export { redeemCode } from '../pairing.ts';
export { recordRejection } from '../store.ts';
export { evaluateSystemConditions, SYSTEM_CONDITION_THRESHOLDS } from '../system-conditions.ts';

// Reads back what the Hub derived about each System.
export { listSystems } from './systems.ts';

// A stand-in ntfy server and a channel to it.
export { channelTo, stubNtfy, TOPIC } from './ntfy.ts';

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

// A Hub on a migrated database, holding nothing a test before it stored, where two Systems are paired, with
// tokens a test can name. The wall clock reads `clock.now` and the monotonic
// clock `clock.elapsed`, so a test can move either between requests. It delivers
// through `delivery`, and has no channel without it.
export const startHub = async ({
  delivery,
  ...options
}: { delivery?: DeliveryChannel; fresh?: boolean } = {}) => {
  const db = await migratedDatabase(options);
  await storeToken(db.sql, { pairedAt: NOW, system: 'server-1', token: 'server-token' });
  await storeToken(db.sql, { pairedAt: NOW, system: 'laptop-1', token: 'laptop-token' });
  const clock = { elapsed: 0, now: NOW };
  const errors: unknown[] = [];
  const warnings: string[] = [];
  const limits = testLimits(db.sql, {
    now: () => clock.now,
    warn: (message) => warnings.push(message),
  });
  const hub = createHub({
    delivery,
    elapsed: () => clock.elapsed,
    limits,
    now: () => clock.now,
    onError: (error) => errors.push(error),
    onWarn: (message) => warnings.push(message),
    sql: db.sql,
  });
  return {
    clock,
    db,
    errors,
    hub,
    limits,
    warnings,
    [Symbol.asyncDispose]: () => db[Symbol.asyncDispose](),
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
