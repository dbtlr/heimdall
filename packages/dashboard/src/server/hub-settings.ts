import {
  ConditionLimitSetSchema,
  HUB_SETTINGS_MAX_SYSTEMS,
  HubAppliedSchema,
  LimitFieldSchema,
  RunningSettingsSchema,
  shownAddress,
  StoredDeliverySchema,
  StoredLimitSchema,
} from '@heimdall/schema';
import type {
  HubApplied,
  HubSettingsPass,
  HubSettingsQuery,
  HubSettingsRead,
  HubSettingsSystemLimits,
  RunningSettings,
  SettingSourceRead,
  StoredDelivery,
  StoredLimit,
} from '@heimdall/schema';
import type { SQL } from 'bun';

import { isRunning, judgePass } from '../lib/hub-passes.ts';
import type { PassRecord } from '../lib/hub-passes.ts';
import { field } from './hub-rows.ts';
import {
  deliveryFailingSince,
  hubLiveness,
  readDelivery,
  readOldestKept,
  readPriceModels,
  readRunningDelivery,
  readRuntime,
} from './hub-status.ts';
import { readSnapshot } from './snapshot.ts';

// What the running Hub applied when it started, where each value came from,
// and the state each setting governs, read for the Hub settings page and the
// `hub_settings` MCP tool alike. Values come only from what the Hub recorded
// in its database, never from a configuration file the dashboard can see, and
// a Hub that recorded none reads as unknown. The Hub records no database URL,
// ntfy topic or token, or file path, and a stored secret is read only as set or
// not, so none can reach this answer.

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
        ? Object.keys(fields).map((name) => `${group}.${name}`)
        : [],
    )
    .filter((name) => LimitFieldSchema.safeParse(name).success)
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

type StoredRow = {
  actor_id: string | null;
  actor_kind: string | null;
  actor_name: string | null;
  field: string;
  manager: string | null;
  origin: string;
  set_at: Date;
  system: string;
  value: unknown;
};

// Who set a stored setting, when, and who has locked it.
const provenance = (row: Omit<StoredRow, 'field' | 'system' | 'value'>) => ({
  manager: row.manager,
  origin: row.origin,
  setAt: row.set_at.toISOString(),
  setBy:
    row.actor_kind === null
      ? null
      : { id: row.actor_id, kind: row.actor_kind, name: row.actor_name },
});

// The newest stored version of the Condition limits and every value it holds,
// by System, with the fleet default under ''. A cleared value is none. The same for
// delivery, whose removed token stays in the list. Undefined for a Hub that
// predates stored settings.
const readStored = async (tx: SQL) => {
  const [held]: { present: boolean }[] =
    await tx`SELECT to_regclass('hub_settings') IS NOT NULL AS present`;
  if (held?.present !== true) {
    return undefined;
  }
  const areas: { area: string; version: number }[] =
    await tx`SELECT area, version FROM hub_settings_areas`;
  const versionIn = (name: string) => areas.find(({ area }) => area === name)?.version ?? 0;
  // A sealed secret never leaves the database, even as it is stored.
  const rows: (StoredRow & { area: string })[] = await tx`
    SELECT s.area, s.system, s.field, s.origin, s.set_at, s.manager, s.actor_kind, s.actor_id,
      coalesce(d.name, s.actor_name) AS actor_name,
      CASE
        WHEN s.area = 'conditions' OR s.field IN ('channel.server', 'dashboard', 'on') THEN s.value
        WHEN s.value IS NULL THEN '"not_set"'::jsonb
        WHEN s.value ? 'localFile' THEN '"local_file"'::jsonb
        ELSE '"set"'::jsonb
      END AS value
    FROM hub_settings s
    LEFT JOIN approved_devices d ON s.actor_kind = 'device' AND d.id::text = s.actor_id
    WHERE s.area IN ('conditions', 'delivery') ORDER BY s.area, s.system, s.field`;
  const limits = new Map<string, StoredLimit[]>();
  const delivery: StoredDelivery[] = [];
  for (const row of rows) {
    const { field: name, value } = row;
    // A newer Hub can store a setting this version does not know.
    if (row.area === 'delivery') {
      const shown =
        (name === 'channel.server' || name === 'dashboard') && typeof value === 'string'
          ? shownAddress(name, value)
          : value;
      const { data } = StoredDeliverySchema.safeParse({
        ...provenance(row),
        field: name,
        value: shown,
      });
      delivery.push(...(data === undefined ? [] : [data]));
    } else if (value !== null) {
      const { data } = StoredLimitSchema.safeParse({ ...provenance(row), field: name, value });
      if (data !== undefined) {
        limits.set(row.system, [...(limits.get(row.system) ?? []), data]);
      }
    }
  }
  return {
    delivery: { stored: delivery, version: versionIn('delivery') },
    limits: { stored: limits, version: versionIn('conditions') },
  };
};

// What the answer says of delivery: from what the running Hub recorded it uses, or
// from the `[delivery]` section that an older one applied when it started.
const deliveryUsed = (
  used: Awaited<ReturnType<typeof readRunningDelivery>>,
  applied: HubApplied | undefined,
): Pick<
  HubSettingsRead['delivery'],
  'dashboard' | 'on' | 'server' | 'source' | 'token' | 'topic' | 'unreadable'
> => {
  if (used?.inUse !== undefined) {
    return { ...used.inUse, source: 'stored' };
  }
  const older = applied?.delivery;
  if (older === undefined) {
    return {
      dashboard: null,
      on: null,
      server: null,
      source: 'unknown',
      token: null,
      topic: null,
      unreadable: [],
    };
  }
  const isSet = older.server !== null;
  return {
    dashboard: null,
    on: isSet,
    server: older.server,
    source: older.source,
    token: older.tokenSet ? 'set' : 'not_set',
    topic: isSet ? 'set' : 'not_set',
    unreadable: [],
  };
};

// What the answer says of the stored version beside the one in use. `running`
// is what the Hub of the status row recorded, or undefined when it recorded none.
const versionOf = (
  stored: number,
  running: RunningSettings | undefined,
): HubSettingsRead['conditionLimits']['version'] => {
  const isActive = running?.version === stored;
  let state: HubSettingsRead['conditionLimits']['version']['state'] = 'unknown';
  if (stored > 0) {
    state = isActive ? 'active' : 'pending';
  }
  const failure = running?.failure ?? undefined;
  return {
    activeSince: running?.version == null ? null : iso(running.loadedAt),
    activeVersion: running?.version ?? null,
    problem:
      failure === undefined
        ? null
        : {
            at: new Date(failure.at).toISOString(),
            reason: failure.reason,
            version: failure.version,
          },
    startupIgnored: running?.startupIgnored ?? false,
    state,
    storedVersion: stored > 0 ? stored : null,
  };
};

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
// nor given limits of its own. `maxSystems` lists more Systems than an agent's
// answer holds, for a page that has to judge a draft against every one.
export const readHubSettings = async (
  sql: SQL,
  {
    maxSystems = HUB_SETTINGS_MAX_SYSTEMS,
    now,
    query,
  }: { maxSystems?: number; now: number; query: HubSettingsQuery },
): Promise<HubSettingsRead | undefined> =>
  readSnapshot(sql, async (tx) => {
    const runtime = await readRuntime(tx);
    // `to_jsonb` reads the row whatever its columns, so a Hub older than the
    // applied and overrides columns reads as one that recorded none. So does
    // an older Hub started after a newer one, whose start left the newer
    // Hub's record in place: only a record of this start counts.
    const [status]: { applied: unknown; settings: unknown }[] =
      runtime.kind === 'recorded'
        ? await tx`SELECT to_jsonb(h) -> 'applied' AS applied,
              to_jsonb(h) -> 'settings' -> 'conditions' AS settings
            FROM hub_status h`
        : [];
    const startedAt = runtime.row?.started_at.getTime();
    const ofThisStart = <T>(record: T | undefined, at: unknown) =>
      at === startedAt ? record : undefined;
    const applied = ofThisStart(
      HubAppliedSchema.safeParse(status?.applied).data,
      field(status?.applied, 'startedAt'),
    );
    const settings = RunningSettingsSchema.safeParse(status?.settings).data;
    const running = ofThisStart(settings, settings?.startedAt);
    const kept = await readStored(tx);
    const storedOf = (system: string) => kept?.limits.stored.get(system) ?? [];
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
    const oldest = await readOldestKept(tx);
    const [sizes]: { database: string; transcripts: string }[] = await tx`
      SELECT pg_database_size(current_database())::text AS database,
        coalesce(pg_total_relation_size(to_regclass('transcript_chunks')), 0)::text AS transcripts`;

    const named = query.system;
    if (
      named !== undefined &&
      paired?.named !== true &&
      !rows.some((r) => r.system === named) &&
      storedOf(named).length === 0
    ) {
      return undefined;
    }

    const row = runtime.row;
    const runs = row?.last_runs ?? {};
    const hubStartedAt = row?.started_at.getTime();
    const { asOf, isDown, lastHeard } = hubLiveness(listening?.heard_at?.getTime(), row, now);
    const judge = (name: string, run: PassRecord) =>
      judgePass({ asOf, down: isDown, hubStartedAt, label: name, now, run }).state;

    // A Hub that recorded which stored version it uses takes its limits from
    // there. An older one takes them from hub.toml.
    const ownSource = running === undefined ? 'file' : 'stored';
    const sourceOf = (set: string[] | null): SettingSourceRead =>
      set === null ? 'unknown' : ownSource;
    const fleetRow = rows.find((r) => r.system === '');
    const fleetSet = fleetRow === undefined ? null : fieldsSet(fleetRow.overrides);
    const fleetLimits = fleetRow === undefined ? null : limitsOf(fleetRow.limits);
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
          source: sourceOf(set),
          stored: storedOf(r.system),
          system: r.system,
        },
      ];
    });
    // A System whose first own limits the Hub does not use yet is still judged
    // by the fleet's.
    const waiting = [...(kept?.limits.stored.keys() ?? [])].filter(
      (system) => system !== '' && !rows.some((r) => r.system === system),
    );
    if (fleetLimits !== null && waiting.length > 0) {
      const isPaired: { system: string }[] =
        await tx`SELECT system FROM paired_systems WHERE system IN ${tx(waiting)}`;
      own.push(
        ...waiting.map((system) => ({
          limits: fleetLimits,
          paired: isPaired.some((each) => each.system === system),
          set: [],
          source: 'stored' as const,
          stored: storedOf(system),
          system,
        })),
      );
      own.sort((x, y) => (x.system < y.system ? -1 : 1));
    }
    const settingOwn = own.filter((s) => s.set === null || s.set.length > 0 || s.stored.length > 0);
    const shown = named === undefined ? settingOwn : settingOwn.filter((s) => s.system === named);

    const failingSince = deliveryFailingSince(delivery?.failing_since, runs.delivery, now);
    const runningDelivery = await readRunningDelivery(tx, row);
    const inUse = deliveryUsed(runningDelivery, applied);
    let deliveryState: HubSettingsRead['delivery']['state'] = 'unknown';
    if (row !== undefined && !isDown) {
      if (!row.delivery_configured) {
        deliveryState = inUse.server === null ? 'not_set_up' : 'off';
      } else if (inUse.unreadable.length > 0) {
        deliveryState = 'cannot_send';
      } else {
        deliveryState = failingSince === undefined ? 'current' : 'failing';
      }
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
          limits: fleetLimits,
          set: fleetSet,
          source: fleetSet?.length === 0 ? 'builtin' : sourceOf(fleetSet),
          stored: storedOf(''),
        },
        omitted: { systems: Math.max(0, shown.length - maxSystems) },
        pairedSystems: paired?.systems ?? 0,
        systems: shown.slice(0, maxSystems),
        systemsSettingOwn: settingOwn.length,
        version: versionOf(kept?.limits.version ?? 0, running),
      },
      delivery: {
        ...inUse,
        failingSince: deliveryState === 'failing' ? iso(failingSince) : null,
        lastPushAt: iso(delivery?.last_push),
        notPushed: delivery?.unpushed ?? 0,
        openDeliveries: delivery?.open ?? 0,
        state: deliveryState,
        stored: kept?.delivery.stored ?? [],
        version: versionOf(kept?.delivery.version ?? 0, runningDelivery?.running),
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
      // The pass always runs, and does nothing while delivery is off.
      passes: passesOf(
        row?.delivery_configured === false && runs.delivery !== undefined
          ? { ...runs, delivery: { ...runs.delivery, off: true } }
          : runs,
        judge,
      ),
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
        oldestRollupAt: iso(oldest.rollup),
        oldestSampleAt: iso(oldest.raw),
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
