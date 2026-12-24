import { once } from 'node:events';

import { BUILTIN_RETENTION } from '@heimdall/schema';
import { every, keepLogRotated, listenOrFail, runtimeLog, servicePaths } from '@heimdall/service';
import type { RuntimeLog } from '@heimdall/service';
import { escapeControlCharacters } from '@loomcli/core';
import type { ActionHandler } from '@loomcli/core';

import type { serve } from './application.ts';
import { appliedSettings } from './applied-settings.ts';
import type { StartInputs } from './applied-settings.ts';
import { openDatabase, STATEMENT_TIMEOUT_MS } from './database.ts';
import { parseLocalSecrets } from './delivery-config.ts';
import type { LocalSecrets } from './delivery-config.ts';
import { deliveryPass } from './delivery-pass.ts';
import { deliveryArea, importNotice, openDelivery } from './delivery-settings.ts';
import { describeError } from './errors.ts';
import { evaluateConditions } from './evaluate-conditions.ts';
import { describeAdded, describeSuspect } from './fetched-prices.ts';
import { hubStatusRecorder } from './hub-status.ts';
import type { HubPass, PassSchedule } from './hub-status.ts';
import { createHub } from './hub.ts';
import { keepInsightReaderGranted } from './insight-reader.ts';
import { LIMITS_AREA } from './limit-settings.ts';
import { recordListening } from './listening.ts';
import { describeLockWait, lockTimeoutOption, migrateWhenFree } from './migration-wait.ts';
import { FETCH_TIMEOUT_MS } from './price-list.ts';
import { pricePass } from './price-pass.ts';
import { PRICES_AREA, readPriceInputs } from './price-settings.ts';
import type { PriceInputs } from './price-settings.ts';
import { projectionNotes, projectTranscripts } from './projection.ts';
import { prunePass } from './prune-pass.ts';
import { settleLostPurges } from './purge-run.ts';
import { RETENTION_AREA, storedWindows } from './retention-settings.ts';
import { PRUNE_BUDGET_MS } from './retention.ts';
import { collectScale, refreshWithHistory } from './scale-history.ts';
import { secretBox, secretKeyPath } from './secret-box.ts';
import { REFRESH_BUDGET_MS } from './stored-insight.ts';
import { checkStartupSection, runningSettings } from './stored-settings.ts';
import { SYSTEM_CONDITION_THRESHOLDS } from './system-conditions.ts';
import { pairedSystemCount } from './tokens.ts';
import { checkUpstreams } from './upstream-checks.ts';
import { listReleases } from './upstream-releases.ts';
import { HUB_VERSION } from './version.ts';

// How long the server lets a connection sit silent, in seconds. A change can
// wait on a database lock, and the dashboard waits 30 seconds for its answer.
const IDLE_TIMEOUT_S = 60;
const PRUNE_INTERVAL_MS = 3_600_000;
const CONDITIONS_INTERVAL_MS = 60_000;
// How often serve records that it is listening, well inside the gap that
// counts as an outage (LISTENING_GAP_MS).
const LISTENING_INTERVAL_MS = 30_000;
// How often serve compares stored Conditions with its deliveries. A failed send
// is tried again this much later.
const DELIVERY_INTERVAL_MS = 30_000;
// How often serve parses transcripts. When it keeps up, Session insight trails
// an upload by about this; a backlog or a rebuild parses at most a budget each
// time, so it trails further until it catches up.
const PROJECT_INTERVAL_MS = 15_000;
// How often serve looks for upstreams due a check. Each upstream waits
// UPSTREAM_CHECK_INTERVAL_MS between its checks; this only bounds how soon a
// newly recorded one is first checked.
const UPSTREAM_PASS_INTERVAL_MS = 300_000;
// How often serve checks whether the price list is due a fetch. It fetches when
// the process has had no successful fetch in the last day, so a failed fetch
// is tried again this much later.
const PRICES_INTERVAL_MS = 3_600_000;

// How often serve looks for a newer stored version of the Hub settings, which
// the local CLI or another Hub can store. One look reads one row.
const SETTINGS_INTERVAL_MS = 2000;

// How often serve looks for a purge that stopped before it recorded how it ended. One
// that a stopped Hub left can outlast the start by the statement it was running.
const LOST_PURGES_INTERVAL_MS = 30_000;

// Each timer pass's interval and budget, which the Hub status row records so
// the dashboard can tell a late pass from a slow one. A refresh stops taking
// Sessions after REFRESH_BUDGET_MS and overshoots by at most one statement.
// A prices run's budget covers its FETCH_TIMEOUT_MS fetch and one
// STATEMENT_TIMEOUT_MS for each of the five statements applying it runs: the
// lock, the clock, the two reads, and the write. A prune stops taking batches after
// PRUNE_BUDGET_MS and overshoots by at most one statement, as a refresh does. The other passes have no
// time cap of their own, so their budget is one statement's timeout; the
// dashboard never calls a pass that is still running overdue, and waits two
// intervals after a run finishes.
export const PASS_SCHEDULES = {
  conditions: { budgetMs: STATEMENT_TIMEOUT_MS, intervalMs: CONDITIONS_INTERVAL_MS },
  delivery: { budgetMs: STATEMENT_TIMEOUT_MS, intervalMs: DELIVERY_INTERVAL_MS },
  listening: { budgetMs: STATEMENT_TIMEOUT_MS, intervalMs: LISTENING_INTERVAL_MS },
  parse: { budgetMs: STATEMENT_TIMEOUT_MS, intervalMs: PROJECT_INTERVAL_MS },
  prices: { budgetMs: FETCH_TIMEOUT_MS + 5 * STATEMENT_TIMEOUT_MS, intervalMs: PRICES_INTERVAL_MS },
  prune: { budgetMs: PRUNE_BUDGET_MS + STATEMENT_TIMEOUT_MS, intervalMs: PRUNE_INTERVAL_MS },
  refresh: { budgetMs: REFRESH_BUDGET_MS + STATEMENT_TIMEOUT_MS, intervalMs: PROJECT_INTERVAL_MS },
  scale: { budgetMs: STATEMENT_TIMEOUT_MS, intervalMs: 3_600_000 },
  upstreams: { budgetMs: STATEMENT_TIMEOUT_MS, intervalMs: UPSTREAM_PASS_INTERVAL_MS },
} as const satisfies Record<HubPass, PassSchedule>;

const systemCount = (n: number) => `${String(n)} ${n === 1 ? 'System' : 'Systems'}`;

// `heimdall-hub serve`: brings the database to the latest schema, then accepts
// Reports and transcripts until systemd or a terminal stops it. Its runtime
// lines, fatal ones included, start with their time. It rotates its supervised
// log before writing its first line, then about once a day.
export const serveAction: ActionHandler<typeof serve> = async ({
  host,
  options,
  out,
  provided,
  signal,
  style,
}) => {
  const clean = (message: string) => style.escape(escapeControlCharacters(message));
  const log = runtimeLog({ fatal: (line) => out.fatal(line), print: (line) => out.print(line) });
  // Rotation is routine, so only a failure is logged, and the next day tries again.
  const stopRotating = await keepLogRotated({
    onError: (error) => {
      void log.warn(clean(`Could not rotate the log: ${describeError(error)}`));
    },
    path: servicePaths('hub', host.home).log,
  });
  try {
    // A section that does not parse is fatal; Loom does not look inside it.
    const local = await Promise.resolve(provided.config.delivery_secrets)
      .then(parseLocalSecrets)
      .catch((error: unknown) =>
        log.fatal(clean(`Invalid Hub delivery secrets: ${describeError(error)}`)),
      );
    const start = { argv: host.argv, config: provided.config, env: host.env };
    await serveUntilStopped({
      clean,
      conditions: provided.config.conditions,
      deliverySection: provided.config.delivery,
      home: host.home,
      local,
      lockTimeout: lockTimeoutOption(host.env),
      log,
      options,
      prices: await readPriceInputs(start),
      signal,
      start,
    });
  } finally {
    await stopRotating();
  }
};

const serveUntilStopped = async ({
  clean,
  conditions,
  deliverySection,
  home,
  local,
  lockTimeout,
  log,
  options,
  prices: priceInputs,
  signal,
  start,
}: {
  clean: (message: string) => string;
  // The `[conditions]` and `[delivery]` sections, which only a first start imports.
  conditions: unknown;
  deliverySection: unknown;
  home: string;
  // The price source and overrides it was started with, imported like them.
  prices: PriceInputs | undefined;
  // The files on this System that hold a delivery secret.
  local: LocalSecrets | undefined;
  start: StartInputs;
  lockTimeout: { lockTimeoutMs?: number };
  log: RuntimeLog;
  options: Parameters<ActionHandler<typeof serve>>[0]['options'];
  signal: AbortSignal;
}) => {
  const sql = openDatabase(options.database);
  let stopGranting: (() => Promise<void>) | undefined;
  try {
    // The Hub does not listen until the migrations apply. A lock another session
    // holds, such as a backup's, is waited out and logged, not a failure.
    // PostgreSQL's messages name the host and role, never the password.
    const applied = await migrateWhenFree(sql, {
      ...lockTimeout,
      onBlocked: (holders) => log.warn(clean(describeLockWait(holders))),
      stop: { signal, url: options.database },
    }).catch((error: unknown) =>
      signal.aborted
        ? undefined
        : log.fatal(clean(`Could not prepare the database: ${describeError(error)}`)),
    );
    if (applied === undefined) {
      await log.info(
        'Stopped before the Hub finished preparing the database. The next start tries again.',
      );
      return;
    }
    if (applied.length > 0) {
      await log.info(`Applied database migrations ${applied.join(', ')}.`);
    }
    // A stop that landed as the migrations finished must not start listening.
    if (signal.aborted) {
      return;
    }
    const box = secretBox(secretKeyPath(home));
    const area = deliveryArea({ box, local });
    // Before the Hub listens, so one that cannot import its settings never takes a
    // Report.
    await checkStartupSection(sql, LIMITS_AREA, conditions).catch((error: unknown) =>
      log.fatal(clean(`Invalid Hub Condition limits: ${describeError(error)}`)),
    );
    await checkStartupSection(sql, area, deliverySection).catch((error: unknown) =>
      log.fatal(clean(`Invalid Hub delivery settings: ${describeError(error)}`)),
    );
    await checkStartupSection(sql, PRICES_AREA, priceInputs).catch((error: unknown) =>
      log.fatal(clean(`Invalid Hub prices: ${describeError(error)}`)),
    );
    // The insight reader is granted after the migrations, so it covers every
    // view they made. Neither a reader not created yet nor a failed grant stops
    // the Hub; both are tried again while it runs.
    const reader = options['insight-reader'];
    if (reader !== undefined) {
      stopGranting = await keepInsightReaderGranted({ clean, log, reader, sql });
    }
    const warn = (message: string) => {
      void log.warn(clean(message));
    };
    const startedAt = Date.now();
    const running = { now: Date.now, sql, startedAt, warn };
    const limits = runningSettings({ ...running, area: LIMITS_AREA, section: conditions });
    const delivery = runningSettings({ ...running, area, section: deliverySection });
    const prices = runningSettings({ ...running, area: PRICES_AREA, section: priceInputs });
    const retention = runningSettings({ ...running, area: RETENTION_AREA, section: undefined });
    const open = (settings: Parameters<typeof openDelivery>[0]) =>
      openDelivery(settings, { box, local });
    const hub = createHub({
      delivery,
      limits,
      now: Date.now,
      onError: (error) => {
        void log.warn(clean(`Could not answer a request: ${describeError(error)}`));
      },
      onWarn: warn,
      openDelivery: open,
      prices,
      retention,
      sql,
    });
    const server = listenOrFail({
      fail: (message) => log.fatal(clean(message)),
      fetch: hub.fetch,
      hostname: options.host,
      idleTimeout: IDLE_TIMEOUT_S,
      port: options.port,
    });
    const status = hubStatusRecorder({
      now: Date.now,
      sql,
      warn,
    });
    // Pruning, judging Conditions, delivering alerts, parsing transcripts, and
    // checking upstreams are routine, so only a failure, a parser switch, or a
    // parser left behind is logged, and the next round tries again. A failed
    // upstream check is stored with its upstream, not logged.
    let stopListening: (() => Promise<void>) | undefined;
    let stopRefreshingSettings: (() => Promise<void>) | undefined;
    let stopPruning: (() => Promise<void>) | undefined;
    let stopJudging: (() => Promise<void>) | undefined;
    let stopDelivering: (() => Promise<void>) | undefined;
    let stopProjecting: (() => Promise<void>) | undefined;
    let stopScale: (() => Promise<void>) | undefined;
    let stopRefreshing: (() => Promise<void>) | undefined;
    let stopChecking: (() => Promise<void>) | undefined;
    let stopPricing: (() => Promise<void>) | undefined;
    let stopSettlingPurges: (() => Promise<void>) | undefined;
    const outdatedLogged = new Set<string>();
    try {
      // Only a Hub that listens replaces the status row and the limits the
      // dashboard draws, the row before any pass writes to it, since starting
      // clears the previous process's passes.
      await status.start({
        applied: appliedSettings({
          ...start,
          listening: server.url.host,
          options,
          windows: await storedWindows(sql).catch(() => BUILTIN_RETENTION),
        }),
        // Until the delivery settings are loaded, which says it.
        deliveryConfigured: deliverySection !== undefined,
        passes: PASS_SCHEDULES,
        startedAt,
        version: HUB_VERSION,
      });
      const loaded = await limits
        .start()
        .catch((error: unknown) =>
          log.fatal(clean(`Could not load the Condition limits: ${describeError(error)}`)),
        );
      if (loaded.imported && conditions !== undefined) {
        await log.info(
          'Imported the [conditions] section of hub.toml into the database. The Hub does not read that section again.',
        );
      }
      if (loaded.startupIgnored) {
        await log.warn(
          'The [conditions] section of hub.toml has no effect, and differs from what the Hub imported. Change the stored Condition limits instead, and remove the section.',
        );
      }
      // Delivery that cannot start leaves the rest of the Hub working. Each delivery
      // pass tries again, and fails with the reason until it can.
      const deliveryLoaded = await delivery.start().catch((error: unknown) => {
        warn(`Could not load the delivery settings: ${describeError(error)}`);
      });
      if (deliveryLoaded?.imported === true && deliverySection !== undefined) {
        await log.info(
          'Imported the [delivery] section of hub.toml into the database. The Hub does not read that section again. The topic and token stay in the file until you remove them.',
        );
        const notice = importNotice(deliverySection);
        if (notice !== undefined) {
          await log.warn(notice);
        }
      }
      if (deliveryLoaded?.startupIgnored === true) {
        await log.warn(
          'The [delivery] section of hub.toml has no effect, and differs from what the Hub imported. Change the stored delivery settings instead, and remove the section.',
        );
      }
      const pricesLoaded = await prices
        .start()
        .catch((error: unknown) =>
          log.fatal(clean(`Could not load the prices: ${describeError(error)}`)),
        );
      if (pricesLoaded.imported && priceInputs !== undefined) {
        await log.info(
          'Imported the price source and overrides of startup configuration into the database. The Hub does not read them again.',
        );
      }
      if (pricesLoaded.startupIgnored) {
        await log.warn(
          'The price source and overrides of startup configuration have no effect, and differ from what the Hub imported. Change the stored prices instead, and remove them from hub.toml, the flags, and the variables.',
        );
      }
      // A Hub without windows prunes no Vitals. Each prune tries again, and fails with
      // the reason until it has some.
      await retention.start().catch((error: unknown) => {
        warn(`Could not load the retention windows: ${describeError(error)}`);
      });
      const settlePurges = async () => {
        if ((await settleLostPurges(sql)) > 0) {
          warn('A System purge stopped before it finished, so it deleted nothing.');
        }
      };
      await settlePurges().catch((error: unknown) => {
        warn(`Could not record how a purge ended: ${describeError(error)}`);
      });
      const exposure = await box.exposure();
      if (exposure !== undefined) {
        await log.warn(clean(exposure));
      }
      const paired = await pairedSystemCount(sql);
      await log.info(clean(`Listening on ${server.url.href} for ${systemCount(paired)}.`));
      stopListening = every({
        intervalMs: PASS_SCHEDULES.listening.intervalMs,
        onError: (error) => {
          void log.warn(
            clean(`Could not record that the Hub is listening: ${describeError(error)}`),
          );
        },
        task: () => status.pass('listening', () => recordListening(sql, Date.now())),
      });
      stopRefreshingSettings = every({
        intervalMs: SETTINGS_INTERVAL_MS,
        onError: (error) => {
          warn(`Could not check the stored settings: ${describeError(error)}`);
        },
        task: async () => {
          await limits.refresh();
          await delivery.refresh();
          await prices.refresh();
          await retention.refresh();
        },
      });
      stopPruning = every({
        intervalMs: PASS_SCHEDULES.prune.intervalMs,
        onError: (error) => {
          void log.warn(
            clean(
              `Could not prune old Vitals, Service stops, job runs, and change records: ${describeError(error)}`,
            ),
          );
        },
        task: prunePass({ now: Date.now, retention, signal, sql, status }).run,
      });
      stopJudging = every({
        intervalMs: PASS_SCHEDULES.conditions.intervalMs,
        onError: (error) => {
          void log.warn(clean(`Could not judge Conditions: ${describeError(error)}`));
        },
        // Recording first means no judgment runs unless the Hub could record
        // that it listens, so none misses an outage the record would reveal.
        task: () =>
          status.pass('conditions', async () => {
            await recordListening(sql, Date.now());
            // So no pass starts on limits older than the ones stored.
            await limits.refresh();
            await evaluateConditions(sql, Date.now, {
              ...SYSTEM_CONDITION_THRESHOLDS,
              ...limits.current(),
            });
          }),
      });
      const deliver = deliveryPass({
        // The server's host is no secret; the topic and token never reach the log.
        log: (message) => {
          void log.info(clean(message));
        },
        now: Date.now,
        open,
        running: delivery,
        sql,
      });
      stopDelivering = every({
        intervalMs: PASS_SCHEDULES.delivery.intervalMs,
        onError: (error) => {
          if (deliver.isNews(error)) {
            warn(`Could not deliver alerts: ${describeError(error)}`);
          }
        },
        task: () => status.pass('delivery', deliver.run),
      });
      stopProjecting = every({
        intervalMs: PASS_SCHEDULES.parse.intervalMs,
        onError: (error) => {
          void log.warn(clean(`Could not derive Session insight: ${describeError(error)}`));
        },
        task: () =>
          status.pass('parse', async () => {
            const projected = await projectTranscripts(sql);
            for (const { level, text } of projectionNotes(projected, outdatedLogged)) {
              // oxlint-disable-next-line no-await-in-loop -- one line at a time, in order.
              await (level === 'info' ? log.info(clean(text)) : log.warn(clean(text)));
            }
          }),
      });
      const refresh = refreshWithHistory(sql, warn, home);
      stopRefreshing = every({
        intervalMs: PASS_SCHEDULES.refresh.intervalMs,
        onError: (error) => {
          void log.warn(clean(`Could not store Session insight: ${describeError(error)}`));
        },
        task: () => status.pass('refresh', refresh),
      });
      stopScale = every({
        intervalMs: PASS_SCHEDULES.scale.intervalMs,
        onError: (error) => warn(`Could not collect scale history: ${describeError(error)}`),
        task: () => status.pass('scale', () => collectScale(sql, Date.now(), warn)),
      });
      stopChecking = every({
        intervalMs: PASS_SCHEDULES.upstreams.intervalMs,
        onError: (error) => {
          void log.warn(clean(`Could not check upstreams: ${describeError(error)}`));
        },
        task: () =>
          status.pass('upstreams', () =>
            checkUpstreams(sql, {
              list: (upstream) => listReleases(upstream, { fetch, now: Date.now, signal }),
              now: Date.now,
              signal,
            }),
          ),
      });
      // Each run that fetches logs the models it adds entries for and the ones it
      // skips as possible unit errors; a failed fetch fails the run.
      const { look } = pricePass({
        fetch,
        now: Date.now,
        onApplied: async ({ added, skipped }) => {
          for (const entry of added) {
            // oxlint-disable-next-line no-await-in-loop -- one line at a time, in order.
            await log.info(clean(describeAdded(entry)));
          }
          for (const suspect of skipped.filter(({ kind }) => kind === 'suspect')) {
            // oxlint-disable-next-line no-await-in-loop -- one line at a time, in order.
            await log.warn(clean(describeSuspect(suspect)));
          }
        },
        running: prices,
        schedule: PASS_SCHEDULES.prices,
        signal,
        sql,
        status,
      });
      stopPricing = every({
        intervalMs: SETTINGS_INTERVAL_MS,
        onError: (error) => {
          void log.warn(clean(`Could not update the fetched prices: ${describeError(error)}`));
        },
        task: async () => {
          // So no look acts on prices older than the ones stored.
          await prices.refresh();
          await look();
        },
      });
      stopSettlingPurges = every({
        intervalMs: LOST_PURGES_INTERVAL_MS,
        onError: (error) => {
          warn(`Could not record how a purge ended: ${describeError(error)}`);
        },
        task: settlePurges,
      });
      if (!signal.aborted) {
        await once(signal, 'abort');
      }
    } finally {
      await hub.purges.stop();
      await stopSettlingPurges?.();
      // Let every active timer pass finish before closing the database.
      await stopListening?.();
      await stopRefreshingSettings?.();
      await stopPruning?.();
      await stopJudging?.();
      await stopDelivering?.();
      await stopProjecting?.();
      await stopRefreshing?.();
      await stopScale?.();
      await stopChecking?.();
      await stopPricing?.();
      await server.stop();
    }
  } finally {
    await stopGranting?.();
    await sql.close();
  }
};
