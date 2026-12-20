import {
  ConditionLimitSetSchema,
  HUB_SETTINGS_MAX_SYSTEMS,
  HubAppliedSchema,
  LimitFieldSchema,
} from '@heimdall/schema';
import type {
  HubApplied,
  HubSettingsPass,
  HubSettingsQuery,
  HubSettingsRead,
  HubSettingsSystemLimits,
  SettingSourceRead,
} from '@heimdall/schema';
import type { SQL } from 'bun';

import { isRunning, judgePass } from '../lib/hub-passes.ts';
import type { PassRecord } from '../lib/hub-passes.ts';
import {
  deliveryFailingSince,
  hubLiveness,
  readDelivery,
  readOldestKept,
  readPriceModels,
  readRuntime,
} from './hub-status.ts';
import { readSnapshot } from './snapshot.ts';

// What the running Hub applied when it started, where each value came from,
// and the state each setting governs, read for the Hub settings page and the
// `hub_settings` MCP tool alike. Values come only from what the Hub recorded
// in its database, never from a configuration file the dashboard can see, and
// a Hub that recorded none reads as unknown. The Hub records no database URL,
// ntfy topic or token, or file path, so none can reach this answer.

// The timer passes in the order the page lists them; any other a newer Hub
// records follows in name order.
const PASS_ORDER = [
  'listening',
  'conditions',
  'delivery',
  'parse',
  'refresh',
  'prune',
  'scale',
  'upstreams',
  'prices',
];

const passRank = (name: string) =>
  PASS_ORDER.includes(name) ? PASS_ORDER.indexOf(name) : PASS_ORDER.length;

// A stored limit set, or null when it does not parse, as one an older Hub
// stored with fewer fields would not.
const limitsOf = (value: unknown) => {
  const limits = ConditionLimitSetSchema.safeParse(value);
  return limits.success ? limits.data : null;
};

const iso = (at: number | Date | null | undefined) =>
  at == null ? null : new Date(at).toISOString();

// The fields one Condition limits row's own table set, such as `disk.alert`,
// or null when an older Hub stored the row without saying.
export const fieldsSet = (overrides: unknown): string[] | null => {
  if (typeof overrides !== 'object' || overrides === null) {
    return null;
  }
  return Object.entries(overrides)
    .flatMap(([group, fields]) =>
      typeof fields === 'object' && fields !== null
        ? Object.keys(fields).map((field) => `${group}.${field}`)
        : [],
    )
    .filter((field) => LimitFieldSchema.safeParse(field).success)
    .toSorted();
};

// A recorded value with its source, or unknown when the Hub recorded none.
const setting = <T>(
  applied: HubApplied | undefined,
  pick: (a: HubApplied) => { source: SettingSourceRead; value: T },
) => (applied === undefined ? { source: 'unknown' as const, value: null } : pick(applied));

// A built-in value, which only the Hub that applied it can say.
const builtin = <T>(applied: HubApplied | undefined, pick: (a: HubApplied) => T) =>
  applied === undefined
    ? { source: 'unknown' as const, value: null }
    : { source: 'builtin' as const, value: pick(applied) };

type LimitsRow = { system: string; limits: unknown; overrides: unknown; paired: boolean };

// Every timer pass the status row holds, judged as Hub status judges it.
const passesOf = (
  runs: Record<string, PassRecord>,
  judge: (name: string, run: PassRecord) => HubSettingsPass['state'],
): HubSettingsPass[] =>
  Object.entries(runs)
    .toSorted(([a], [b]) => passRank(a) - passRank(b) || a.localeCompare(b))
    .map(([pass, run]) => ({
      budgetMs: run.budget_ms ?? null,
      failingSince: iso(run.failing_since),
      intervalMs: run.interval_ms ?? null,
      lastFinishedAt: iso(run.finished_at),
      lastSucceededAt: iso(run.succeeded_at),
      off: run.off === true,
      pass,
      running: isRunning(run),
      state: run.off === true ? 'ok' : judge(pass, run),
    }));

// The settings answer at `now`, narrowed to one System's limits when the
// query names one. Undefined when it names a System that is neither paired
// nor given limits of its own.
export const readHubSettings = async (
  sql: SQL,
  { now, query }: { now: number; query: HubSettingsQuery },
): Promise<HubSettingsRead | undefined> =>
  readSnapshot(sql, async (tx) => {
    const runtime = await readRuntime(tx);
    // `to_jsonb` reads the row whatever its columns, so a Hub older than the
    // applied and overrides columns reads as one that recorded none. So does
    // an older Hub started after a newer one, whose start left the newer
    // Hub's record in place: only a record of this start counts.
    const [status]: { applied: unknown }[] =
      runtime.kind === 'recorded'
        ? await tx`SELECT to_jsonb(h) -> 'applied' AS applied FROM hub_status h
            WHERE to_jsonb(h) -> 'applied' ->> 'startedAt'
              = (extract(epoch FROM h.started_at) * 1000)::bigint::text`
        : [];
    const parsed = HubAppliedSchema.safeParse(status?.applied);
    const applied = parsed.success ? parsed.data : undefined;
    const [listening]: { heard_at: Date | null }[] = await tx`SELECT heard_at FROM hub_listening`;
    const rows: LimitsRow[] = await tx`
      SELECT c.system, c.limits, to_jsonb(c) -> 'overrides' AS overrides,
        EXISTS (SELECT 1 FROM paired_systems p WHERE p.system = c.system) AS paired
      FROM condition_limits c ORDER BY c.system`;
    const [paired]: { systems: number; named: boolean }[] = await tx`
      SELECT count(*)::int AS systems, coalesce(bool_or(system = ${query.system ?? ''}), false) AS named
      FROM paired_systems`;
    const delivery = await readDelivery(tx, now);
    const models = await readPriceModels(tx);
    const kept = await readOldestKept(tx);
    const [sizes]: { database: string; transcripts: string }[] = await tx`
      SELECT pg_database_size(current_database())::text AS database,
        coalesce(pg_total_relation_size(to_regclass('transcript_chunks')), 0)::text AS transcripts`;

    const named = query.system;
    if (named !== undefined && paired?.named !== true && !rows.some((r) => r.system === named)) {
      return undefined;
    }

    const row = runtime.row;
    const runs = row?.last_runs ?? {};
    const hubStartedAt = row?.started_at.getTime();
    const { asOf, isDown, lastHeard } = hubLiveness(listening?.heard_at?.getTime(), row, now);
    const judge = (name: string, run: PassRecord) =>
      judgePass({ asOf, down: isDown, hubStartedAt, label: name, now, run }).state;

    const fleetRow = rows.find((r) => r.system === '');
    const fleetSet = fleetRow === undefined ? null : fieldsSet(fleetRow.overrides);
    let fleetSource: SettingSourceRead = 'unknown';
    if (fleetSet !== null) {
      fleetSource = fleetSet.length > 0 ? 'file' : 'builtin';
    }
    const own: HubSettingsSystemLimits[] = rows.flatMap((r) => {
      const limits = limitsOf(r.limits);
      if (r.system === '' || limits === null) {
        return [];
      }
      const set = fieldsSet(r.overrides);
      return [
        {
          limits,
          paired: r.paired,
          set,
          source: set === null ? 'unknown' : 'file',
          system: r.system,
        },
      ];
    });
    const settingOwn = own.filter((s) => s.set === null || s.set.length > 0);
    const shown = named === undefined ? settingOwn : settingOwn.filter((s) => s.system === named);

    const failingSince = deliveryFailingSince(delivery?.failing_since, runs.delivery, now);
    let deliveryState: HubSettingsRead['delivery']['state'] = 'unknown';
    if (row !== undefined && !isDown) {
      if (!row.delivery_configured) {
        deliveryState = 'off';
      } else {
        deliveryState = failingSince === undefined ? 'current' : 'failing';
      }
    }
    let channelKind: 'ntfy' | 'off' | null = null;
    if (applied !== undefined) {
      channelKind = applied.delivery.server === null ? 'off' : 'ntfy';
    } else if (row !== undefined) {
      channelKind = row.delivery_configured ? 'ntfy' : 'off';
    }

    const prices = runs.prices;
    let pricesPass: HubSettingsPass['state'] = 'unknown';
    if (prices?.off === true) {
      pricesPass = 'ok';
    } else if (prices !== undefined) {
      pricesPass = judge('prices', prices);
    }

    return {
      conditionLimits: {
        builtin: applied?.conditions.builtin ?? null,
        fleet: {
          limits: fleetRow === undefined ? null : limitsOf(fleetRow.limits),
          set: fleetSet,
          source: fleetSource,
        },
        omitted: { systems: Math.max(0, shown.length - HUB_SETTINGS_MAX_SYSTEMS) },
        pairedSystems: paired?.systems ?? 0,
        systems: shown.slice(0, HUB_SETTINGS_MAX_SYSTEMS),
        systemsSettingOwn: settingOwn.length,
      },
      delivery: {
        channel: {
          kind: channelKind,
          server: applied?.delivery.server ?? null,
          source: applied?.delivery.source ?? 'unknown',
        },
        failingSince: deliveryState === 'failing' ? iso(failingSince) : null,
        lastPushAt: iso(delivery?.last_push),
        notPushed: delivery?.unpushed ?? 0,
        openDeliveries: delivery?.open ?? 0,
        state: deliveryState,
        tokenSet: applied?.delivery.tokenSet ?? null,
        topicSet: applied === undefined ? null : applied.delivery.server !== null,
      },
      hub: {
        lastHeardAt: iso(lastHeard),
        settingsRecorded: applied !== undefined,
        silent: isDown,
        startedAt: iso(row?.started_at),
        status: runtime.kind,
        version: row?.version ?? null,
      },
      now: new Date(now).toISOString(),
      passes: passesOf(runs, judge),
      prices: {
        lastFetchAt: iso(prices?.succeeded_at),
        models: { configured: models.configured, fetched: models.fetched, total: models.models },
        overrides:
          applied === undefined
            ? { models: null, source: 'unknown' }
            : { models: applied.priceOverrides.models, source: applied.priceOverrides.source },
        pass: pricesPass,
        source: setting(applied, (a) => a.priceSource),
      },
      retention: {
        databaseBytes: Number(sizes?.database ?? 0),
        jobRunDays: builtin(applied, (a) => a.retention.jobRunDays),
        oldestRollupAt: iso(kept.rollup),
        oldestSampleAt: iso(kept.raw),
        rawVitalsDays: builtin(applied, (a) => a.retention.rawVitalsDays),
        rollupDays: builtin(applied, (a) => a.retention.rollupDays),
        serviceStopDays: builtin(applied, (a) => a.retention.serviceStopDays),
        transcriptBytes: Number(sizes?.transcripts ?? 0),
      },
      startup: {
        configFile: { valuesRead: applied?.configFile.valuesRead ?? null },
        database: { source: applied?.database.source ?? 'unknown' },
        host: setting(applied, (a) => a.host),
        insightReader: setting(applied, (a) => a.insightReader),
        listening: applied?.listening ?? null,
        port: setting(applied, (a) => a.port),
      },
      system: named ?? null,
    };
  });
