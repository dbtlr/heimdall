import { createHash } from 'node:crypto';
import { mkdir, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { servicePaths } from '@heimdall/service';
import type { SQL, TransactionSQL } from 'bun';

import { describeError } from './errors.ts';
import { evaluateScale } from './scale-levels.ts';
import type { Measurement, PriorLevel, Quality, Statistic } from './scale-levels.ts';
import { REFRESH_BUDGET_MS, refreshSessionInsight, SessionRefreshError } from './stored-insight.ts';

type Outcome = 'success' | 'session_failure' | 'abort';

const gapMarker = (sql: SQL, home: string) => {
  const { hostname, port, database } = sql.options;
  const key = createHash('sha256')
    .update(JSON.stringify([hostname?.toLowerCase(), port, database]))
    .digest('hex');
  return join(dirname(servicePaths('hub', home).log), `refresh-gap-${key}`);
};

const reserveId = async (sql: SQL) => {
  const [slot]: [{ id: string }] = await sql`SELECT nextval('scale_passes_id_seq') AS id`;
  return slot.id;
};

const missingMarker = (error: unknown) =>
  error instanceof Error && 'code' in error && error.code === 'ENOENT';

// A delayed lookup can see a loss that happened after this pass finished.
// Compare at the same millisecond precision as the stored finish.
const gapAtFinish = async (marker: string, finished: Date, warn: (message: string) => void) => {
  try {
    const { mtimeMs } = await stat(marker);
    return Math.floor(mtimeMs) <= finished.getTime();
  } catch (error) {
    if (!missingMarker(error)) {
      warn(`Could not check refresh gap marker: ${describeError(error)}`);
    }
    return false;
  }
};

// A failed reservation leaves no sequence gap and the ordinal resets on
// restart. Keep one marker until PostgreSQL has reserved an ID we can skip.
const observationId = async (
  sql: SQL,
  marker: string,
  finished: Date,
  warn: (message: string) => void,
) => {
  // Start both operations at the finish so neither delays the other.
  const pending = gapAtFinish(marker, finished, warn);
  let id: string;
  try {
    id = await reserveId(sql);
  } catch (error) {
    await pending;
    try {
      await mkdir(dirname(marker), { mode: 0o700, recursive: true });
      await writeFile(marker, '', { flag: 'a', mode: 0o600 });
    } catch (failure) {
      warn(`Could not save refresh gap marker: ${describeError(failure)}`);
    }
    throw error;
  }
  if (!(await pending)) {
    return id;
  }
  try {
    await unlink(marker);
  } catch (error) {
    if (!missingMarker(error)) {
      warn(`Could not clear refresh gap marker: ${describeError(error)}`);
    }
    return id;
  }
  // Even if the next reservation fails, the unused ID already proves loss.
  return reserveId(sql);
};

// Each serve process owns one recorder. Its ordinal catches gaps within a
// run and the database sequence carries gaps across restarts.
export const refreshWithHistory = (sql: SQL, warn: (message: string) => void, home: string) => {
  const marker = gapMarker(sql, home);
  const run = crypto.randomUUID();
  let ordinal = 0;
  return async () => {
    const start = performance.now();
    let outcome: Outcome = 'success';
    try {
      return await refreshSessionInsight(sql, { now: () => performance.now() });
    } catch (error) {
      outcome = error instanceof SessionRefreshError ? 'session_failure' : 'abort';
      throw error;
    } finally {
      const elapsed = performance.now() - start;
      const finished = new Date();
      ordinal += 1;
      try {
        // Reserve the sequence number before reading the queue. Even a failed
        // read followed by a restart must leave a detectable hole.
        const id = await observationId(sql, marker, finished, warn);
        await sql`
          INSERT INTO scale_passes (id, hub_run, ordinal, finished_at, elapsed_ms, budget_ms,
                                   outcome, eligible, set_aside, pending_ranges)
          SELECT ${id}, ${run}, ${ordinal}, ${finished}, ${elapsed}, ${REFRESH_BUDGET_MS},
                 ${outcome}, eligible, set_aside, pending_ranges FROM scale_queue
        `;
      } catch (error) {
        warn(`Could not record refresh observation: ${describeError(error)}`);
      }
    }
  };
};

const DAY_MS = 86_400_000;
const COVERAGE_MS = 70_000;

export type RefreshPass = {
  id: number;
  hub_run: string;
  ordinal: number;
  finished_at: Date;
  elapsed_ms: number;
  budget_ms: number;
  eligible: number;
  outcome: Outcome;
};

// Include a neighboring finish on each side of the UTC day to check
// continuity, without attributing either neighbor's work to this day.
export const summarizePasses = (start: number, passes: readonly RefreshPass[], carry: number) => {
  let previous: RefreshPass | undefined;
  // A clock correction can cross midnight more than once. Only the last
  // finish belonging to yesterday supplies its trailing run.
  const predecessor = passes.findLast((pass) => pass.finished_at.getTime() < start);
  let trailing = 0;
  let longest = 0;
  let covered = true;
  let complete = true;
  let closed = false;
  const counts = { abort: 0, session_failure: 0, success: 0 };
  let peak_ms = 0;
  let peak_eligible = 0;
  for (const pass of passes) {
    const time = pass.finished_at.getTime();
    if (time < start) {
      if (previous && previous.finished_at.getTime() >= start) {
        covered = false;
      }
      trailing = pass === predecessor ? carry : 0;
      previous = pass;
      continue;
    }
    // Only the first following finish establishes coverage at the end.
    // Keep looking for in-day rows, even after seeing that neighbor.
    if (closed && time >= start + DAY_MS) {
      continue;
    }
    const sameRun = previous?.hub_run === pass.hub_run;
    const gap =
      !previous ||
      pass.id !== previous.id + 1 ||
      time < previous.finished_at.getTime() ||
      time - previous.finished_at.getTime() > COVERAGE_MS ||
      pass.ordinal !== (sameRun ? previous.ordinal + 1 : 1);
    if (gap) {
      covered = false;
    }
    if (time >= start + DAY_MS) {
      closed = true;
      previous = pass;
      continue;
    }
    closed = false;
    if (gap || !sameRun) {
      trailing = 0;
    }
    counts[pass.outcome] += 1;
    if (pass.outcome === 'abort') {
      complete = false;
    }
    peak_ms = Math.max(peak_ms, pass.elapsed_ms);
    peak_eligible = Math.max(peak_eligible, pass.eligible);
    trailing = pass.elapsed_ms >= pass.budget_ms && pass.eligible > 0 ? trailing + 1 : 0;
    longest = Math.max(longest, trailing);
    previous = pass;
  }
  const observed = counts.success + counts.session_failure + counts.abort > 0;
  covered &&= closed && observed;
  return {
    ...counts,
    complete: complete && covered,
    covered,
    longest,
    peak_eligible,
    peak_ms,
    trailing: observed ? trailing : 0,
  };
};

const dayOf = (time: number) => Math.floor(time / DAY_MS) * DAY_MS;
const dateOf = (time: number) => new Date(time).toISOString().slice(0, 10);

const summarizeDay = async (sql: SQL, start: number, carry: number) => {
  const passes: RefreshPass[] = await sql`
    SELECT id::float8,hub_run,ordinal,finished_at,elapsed_ms,budget_ms,eligible,outcome
    FROM scale_passes
    WHERE finished_at >= ${new Date(start - COVERAGE_MS)}
      AND finished_at < ${new Date(start + DAY_MS + COVERAGE_MS)}
    ORDER BY id`;
  const { complete, covered, longest, trailing, ...peaks } = summarizePasses(start, passes, carry);
  const observed = peaks.success + peaks.session_failure + peaks.abort > 0;
  const measurements: Measurement[] = [];
  const partial = observed ? 'lower_bound' : 'unknown';
  const record = (statistic: Statistic, value: number, full: boolean) => {
    measurements.push({
      quality: full ? 'complete' : partial,
      statistic,
      value: observed ? value : null,
    });
  };
  for (const name of ['success', 'session_failure', 'abort', 'peak_ms', 'peak_eligible'] as const) {
    record(name, peaks[name], covered);
  }
  record('longest_pressure_run', longest, complete);
  record('trailing', trailing, complete);
  return { measurements, trailing };
};

type Queue = {
  eligible: number;
  set_aside: number;
  pending_ranges: number;
  oldest: Date | null;
  unknown_start: boolean;
};

// A failed read must roll back only its own statement. Keep the other
// samples on the same snapshot, with an explicit gap for the failed one.
const sampleNow = async (tx: TransactionSQL, now: number, warn: (message: string) => void) => {
  const measurements: Measurement[] = [];
  const record = (statistic: Statistic, value: number | null, quality: Quality = 'complete') => {
    measurements.push({ quality, statistic, value });
  };
  const sample = async (names: Statistic[], read: (sql: SQL) => Promise<void>) => {
    try {
      await tx.savepoint(read);
    } catch (error) {
      warn(`Could not sample ${names.join(', ')}: ${describeError(error)}`);
      for (const name of names) {
        record(name, null, 'unknown');
      }
    }
  };
  await sample(['sessions'], async (sql) => {
    const [row]: { sessions: number }[] =
      await sql`SELECT count(*)::float8 AS sessions FROM insight.sessions`;
    if (!row) {
      throw new Error('Missing Session count');
    }
    record('sessions', row.sessions);
  });
  await sample(['requests', 'max_requests'], async (sql) => {
    const [row]: { requests: number; max_requests: number }[] =
      await sql`SELECT * FROM scale_request_volume`;
    if (!row) {
      throw new Error('Missing request counts');
    }
    record('requests', row.requests);
    record('max_requests', row.max_requests);
  });
  await sample(['eligible', 'pending_ranges', 'set_aside', 'oldest_wait_ms'], async (sql) => {
    const [queue]: Queue[] = await sql`SELECT * FROM scale_queue`;
    if (!queue) {
      throw new Error('Missing queue measurements');
    }
    record('eligible', queue.eligible);
    record('pending_ranges', queue.pending_ranges);
    record('set_aside', queue.set_aside);
    if (queue.set_aside === 0) {
      record('oldest_wait_ms', null, 'inapplicable');
    } else if (queue.oldest === null) {
      record('oldest_wait_ms', null, 'unknown');
    } else {
      record(
        'oldest_wait_ms',
        Math.max(0, now - queue.oldest.getTime()),
        queue.unknown_start ? 'lower_bound' : 'complete',
      );
    }
  });
  return measurements;
};

// Each retry takes the next unpublished UTC day. Only yesterday can receive
// point samples. A missing night can still recover work from surviving passes.
export const collectScale = (sql: SQL, now: number, warn: (message: string) => void) =>
  sql.begin(async (tx) => {
    const today = dayOf(now);
    if (now - today < COVERAGE_MS) {
      return;
    }
    await tx`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`;
    const [lock] = await tx`SELECT pg_try_advisory_xact_lock(hashtext('heimdall-scale')) AS held`;
    if (!lock.held) {
      return;
    }
    // Both the publication cursor and evidence timestamps must decode on
    // connections whose default date format differs from ISO.
    await tx`SET LOCAL DateStyle = 'ISO, YMD'`;
    const [last]: { day: string; value: number | null }[] = await tx`
      SELECT day::text, value FROM scale_daily
      WHERE statistic='trailing' ORDER BY day DESC LIMIT 1`;
    const yesterday = today - DAY_MS;
    // Pruning may also have been down. Roll up surviving passes before expiring them.
    const cutoff = today - 365 * DAY_MS;
    let start = yesterday;
    let carry = 0;
    if (last) {
      const next = Date.parse(last.day) + DAY_MS;
      start = Math.max(cutoff, next);
      if (next === start) {
        carry = last.value ?? 0;
      }
    } else {
      const [first]: { at: Date | null }[] =
        await tx`SELECT min(finished_at) AS at FROM scale_passes`;
      if (first?.at) {
        const earliest = dayOf(first.at.getTime());
        start = Math.max(cutoff, Math.min(yesterday, earliest));
      }
    }

    const observedAt = new Date(now);
    const rows = [];
    for (let day = start; day <= yesterday; day += DAY_MS) {
      // oxlint-disable-next-line no-await-in-loop -- each day inherits the previous trailing run.
      const result = await summarizeDay(tx, day, carry);
      carry = result.trailing;
      for (const item of result.measurements) {
        rows.push({
          ...item,
          day: dateOf(day),
          observed_at: observedAt,
          ...evaluateScale(item, observedAt),
        });
      }
    }
    if (rows.length > 0) {
      // Only max_requests has limits. It is sampled once, even on catch-up.
      // Read its last level before pruning, including after a year-long outage.
      const [previous]: PriorLevel[] = await tx`
        SELECT level, level_since, level_observed_at FROM scale_daily
        WHERE statistic = 'max_requests' ORDER BY day DESC LIMIT 1`;
      for (const item of await sampleNow(tx, now, warn)) {
        rows.push({
          ...item,
          day: dateOf(yesterday),
          observed_at: observedAt,
          ...evaluateScale(item, observedAt, previous),
        });
      }
      await tx`INSERT INTO scale_daily ${tx(rows)}`;
    }
    await tx`DELETE FROM scale_passes WHERE finished_at < ${new Date(now - 14 * DAY_MS)}`;
    await tx`DELETE FROM scale_daily WHERE day < ${dateOf(cutoff)}`;
  });
