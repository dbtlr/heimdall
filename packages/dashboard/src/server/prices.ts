import {
  HubAppliedSchema,
  inUseAt,
  PRICES_MAX_HISTORY,
  PRICES_MAX_MODELS,
  PRICES_MAX_OVERRIDES,
  readOverrideField,
  RunningSettingsSchema,
  shownPriceSource,
  StoredOverrideSchema,
  StoredPriceSourceSchema,
  tiersOf,
  UNATTRIBUTED_MODEL,
} from '@heimdall/schema';
import type {
  DatedPrice,
  HubApplied,
  HubSettingsRead,
  PricedModel,
  PricesQuery,
  PricesRead,
  Recalculation,
  RunningSettings,
  StoredOverride,
  StoredPriceSource,
} from '@heimdall/schema';
import type { SQL } from 'bun';

import { judgePass } from '../lib/hub-passes.ts';
import { isLiteLlm, isSourceInUse } from '../lib/price-words.ts';
import { field } from './hub-rows.ts';
import { hubLiveness, readPriceModels, readRuntime } from './hub-status.ts';
import { iso, provenance, versionOf } from './setting-rows.ts';
import type { StoredRow } from './setting-rows.ts';
import { readSnapshot } from './snapshot.ts';

// The prices read: the price source, every stored override with who set it, the
// prices the running Hub has for the models that Sessions used, and how far the
// stored Session totals have followed the latest price change. The prices in use
// come from the tables the insight views read, which the running Hub writes as it
// takes up a change, so a stored one that is still pending is never among them.

type SourceValue = NonNullable<PricesRead['source']['active']>;

// A source as the Hub stores or records it. An address keeps no query.
const sourceValue = (value: unknown): SourceValue | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  return value === 'off' ? { kind: 'off' } : { kind: 'list', url: shownPriceSource(value) };
};

type Running = { running: RunningSettings; source: SourceValue | undefined };

// The price settings that the Hub of the status row recorded it uses. Undefined
// for one that records none, whose row a newer Hub may have left some in.
export const readRunningPrices = async (
  tx: SQL,
  row: { started_at: Date } | undefined,
): Promise<Running | undefined> => {
  if (row === undefined) {
    return undefined;
  }
  const [status]: { prices: unknown }[] =
    await tx`SELECT to_jsonb(h) -> 'settings' -> 'prices' AS prices FROM hub_status h`;
  const running = RunningSettingsSchema.safeParse(status?.prices).data;
  return running?.startedAt === row.started_at.getTime()
    ? { running, source: sourceValue(field(running.inUse, 'source')) }
    : undefined;
};

// What the Hub of the status row applied as it started. Undefined for a row whose
// record another start left.
export const readApplied = async (
  tx: SQL,
  row: { started_at: Date } | undefined,
): Promise<HubApplied | undefined> => {
  if (row === undefined) {
    return undefined;
  }
  // `to_jsonb` reads the row whatever its columns, so a Hub older than this one reads
  // as one that recorded none.
  const [status]: { applied: unknown }[] =
    await tx`SELECT to_jsonb(h) -> 'applied' AS applied FROM hub_status h`;
  return field(status?.applied, 'startedAt') === row.started_at.getTime()
    ? HubAppliedSchema.safeParse(status?.applied).data
    : undefined;
};

type StoredPrices = {
  // When a fetched list was last applied.
  appliedAt: Date | null;
  latest: PricesRead['latest'];
  overrides: StoredOverride[];
  source: StoredPriceSource | null;
  version: number;
};

// The newest stored price settings, or undefined for a Hub that predates them.
export const readStoredPrices = async (tx: SQL): Promise<StoredPrices | undefined> => {
  const [held]: { present: boolean }[] =
    await tx`SELECT to_regclass('hub_settings') IS NOT NULL AS present`;
  const [area]: { version: number }[] =
    held?.present === true
      ? await tx`SELECT version FROM hub_settings_areas WHERE area = 'prices'`
      : [];
  if (area === undefined) {
    return undefined;
  }
  const rows: StoredRow[] = await tx`
    SELECT s.system, s.field, s.value, s.origin, s.set_at, s.manager, s.actor_kind, s.actor_id,
      coalesce(d.name, s.actor_name) AS actor_name
    FROM hub_settings s
    LEFT JOIN approved_devices d ON s.actor_kind = 'device' AND d.id::text = s.actor_id
    WHERE s.area = 'prices' ORDER BY s.field`;
  const overrides: StoredOverride[] = [];
  let source: StoredPriceSource | null = null;
  for (const row of rows) {
    const from = provenance(row);
    const identity = readOverrideField(row.field);
    // A newer Hub can store a setting this version does not know.
    if (row.field === 'source') {
      source =
        StoredPriceSourceSchema.safeParse({ ...from, value: sourceValue(row.value) }).data ?? null;
    } else if (identity !== undefined && row.value !== null && typeof row.value === 'object') {
      const { data } = StoredOverrideSchema.safeParse({
        ...row.value,
        ...from,
        field: row.field,
        model: identity.model,
        promptOver: identity.promptOver ?? null,
        validFrom: identity.validFrom,
      });
      overrides.push(...(data === undefined ? [] : [data]));
    }
  }
  const [applies]: { applied_at: Date | null }[] =
    await tx`SELECT applied_at FROM fetched_price_applies`;
  return {
    appliedAt: applies?.applied_at ?? null,
    latest: latestOf(rows),
    overrides: overrides.toSorted(byStart),
    source,
    version: area.version,
  };
};

const byStart = (a: StoredOverride, b: StoredOverride) =>
  a.model.localeCompare(b.model) ||
  a.validFrom.localeCompare(b.validFrom) ||
  (a.promptOver ?? 0) - (b.promptOver ?? 0);

// The settings that the newest change stored: one change gives them one time.
const latestOf = (rows: readonly StoredRow[]): PricesRead['latest'] => {
  const at = Math.max(...rows.map((row) => row.set_at.getTime()));
  const changed = rows.filter((row) => row.set_at.getTime() === at && row.origin !== 'imported');
  const [first] = changed;
  return first === undefined
    ? null
    : {
        at: new Date(at).toISOString(),
        fields: changed.filter(({ value }) => value !== null).map((row) => row.field),
        removed: changed.filter(({ value }) => value === null).map((row) => row.field),
        setBy: StoredPriceSourceSchema.shape.setBy.parse(provenance(first).setBy),
      };
};

// What the running Hub fetches from and where that came from: a stored setting,
// the built-in list, or for an older Hub what it applied as it started. While a change
// is pending, that is not where the stored source came from.
export const priceSourceOf = ({
  applied,
  running,
  stored,
}: {
  applied: HubApplied | undefined;
  running: Running | undefined;
  stored: Pick<StoredPrices, 'source'> | undefined;
}): HubSettingsRead['prices']['source'] => {
  if (running?.source === undefined) {
    return applied?.priceSource ?? { source: 'unknown', value: null };
  }
  const { source: value } = running;
  const isStored = isSourceInUse({ active: value, stored: stored?.source ?? null });
  return { source: isLiteLlm(value) && !isStored ? 'builtin' : 'stored', value };
};

// A price change marks models from a day until the refresh pass reads the mark, and
// each Session it affects after that. Until then the Sessions are found here, much as
// expand_stale_ranges finds them. The count can then include Sessions that wait for
// their totals and were last active before that day, which the pass does not mark. A
// mark that names no models is for every Session.
// A Hub older than the marks has none, and one older than migration 76 no models.
const readRecalculation = async (tx: SQL): Promise<Recalculation> => {
  const [row]: { all: boolean; failed: number; sessions: number; waiting: number }[] = await tx`
    WITH marks AS MATERIALIZED (
      SELECT nullif(to_jsonb(r) -> 'models', 'null') AS models, r.since
      FROM stale_ranges r WHERE to_jsonb(r) -> 'repriced' = 'true'
    ), marked AS (
      SELECT s.harness, s.system, s.source, s.session_id, s.attempts < 3 AS waits
      FROM stale_sessions s WHERE to_jsonb(s) -> 'repriced' = 'true'
      UNION ALL
      SELECT s.harness, s.system, s.source, s.session_id, true
      FROM stale_sessions s WHERE s.totals AND EXISTS (SELECT 1 FROM marks)
      UNION ALL
      SELECT t.harness, t.system, t.source, t.session_id, true
      FROM marks k
      JOIN stored_session_model_totals t
        ON k.models @> to_jsonb(regexp_replace(t.model, '-[0-9]{8}$', ''))
      JOIN projected_sessions p
        ON (p.harness, p.system, p.source, p.session_id)
         = (t.harness, t.system, t.source, t.session_id)
       AND (k.since IS NULL OR p.last_request_at >= k.since - interval '10 minutes')
    ), sessions AS (
      SELECT bool_or(waits) AS waits FROM marked GROUP BY harness, system, source, session_id
    )
    SELECT (SELECT count(*)::int FROM projected_sessions) AS sessions,
      EXISTS (SELECT 1 FROM marks WHERE models IS NULL) AS all,
      count(*) FILTER (WHERE waits)::int AS waiting,
      count(*) FILTER (WHERE NOT waits)::int AS failed
    FROM sessions`;
  if (row === undefined) {
    return { failed: 0, sessions: 0, waiting: 0 };
  }
  const { all, failed, sessions, waiting } = row;
  return all ? { failed: 0, sessions, waiting: sessions } : { failed, sessions, waiting };
};

type PriceRow = {
  cache_read: number | null;
  cache_write_1h: number | null;
  cache_write_5m: number | null;
  context_window: number;
  input: number;
  min_prompt_tokens: number;
  model: string;
  output: number;
  source: DatedPrice['source'];
  valid_from: string;
};

const datedPrice = (row: PriceRow): DatedPrice => ({
  ...(row.cache_read === null ? {} : { cacheRead: row.cache_read }),
  ...(row.cache_write_1h === null ? {} : { cacheWrite1h: row.cache_write_1h }),
  ...(row.cache_write_5m === null ? {} : { cacheWrite5m: row.cache_write_5m }),
  contextWindow: row.context_window,
  from: row.valid_from,
  input: row.input,
  output: row.output,
  // Prompts of at least one token over N are prompts over N.
  promptOver: row.min_prompt_tokens === 0 ? null : row.min_prompt_tokens - 1,
  source: row.source,
});

// Every dated price the views have for `models`, oldest first.
const readDatedPrices = async (tx: SQL, models: readonly string[]) => {
  const rows: PriceRow[] = await tx`
    WITH named AS (
      SELECT jsonb_array_elements_text(${JSON.stringify(models)}::text::jsonb) AS model
    )
    SELECT p.model, p.source, p.valid_from, p.min_prompt_tokens, p.context_window, p.input,
      p.output, p.cache_read, p.cache_write_5m, p.cache_write_1h
    FROM named JOIN LATERAL (
      SELECT m.model, CASE m.source WHEN 'configured' THEN 'override' ELSE m.source END AS source,
        to_char(m.valid_from AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS valid_from,
        m.min_prompt_tokens::float8 AS min_prompt_tokens, m.context_window::float8 AS context_window,
        m.input_per_mtok::float8 AS input, m.output_per_mtok::float8 AS output,
        m.cache_read_per_mtok::float8 AS cache_read,
        m.cache_write_5m_per_mtok::float8 AS cache_write_5m,
        m.cache_write_1h_per_mtok::float8 AS cache_write_1h
      FROM model_prices m WHERE m.model = named.model
      UNION ALL
      SELECT f.model, 'fetched', to_char(f.valid_from AT TIME ZONE 'UTC', 'YYYY-MM-DD'),
        f.min_prompt_tokens::float8, f.context_window::float8, f.input_per_mtok::float8,
        f.output_per_mtok::float8, f.cache_read_per_mtok::float8,
        f.cache_write_5m_per_mtok::float8, f.cache_write_1h_per_mtok::float8
      FROM fetched_model_prices f WHERE f.model = named.model
    ) p ON true
    ORDER BY p.model, p.min_prompt_tokens, p.valid_from`;
  return Map.groupBy(rows, ({ model }) => model);
};

type UsedRow = { model: string; requests: number; unpriced: number };

// The models in stored Session totals, as the views match them to a price.
const readUsedModels = async (tx: SQL): Promise<UsedRow[]> => tx`
  SELECT regexp_replace(t.model, '-[0-9]{8}$', '') AS model, sum(t.requests)::float8 AS requests,
    sum(t.unpriced_requests)::float8 AS unpriced
  FROM insight.session_model_totals t GROUP BY 1 ORDER BY 2 DESC, 1`;

type PricesInput = { isWhole?: boolean; now: number; query: PricesQuery };

// The prices answer at `now`. `isWhole` is for a page, which shows every model's
// history and has no cap of an agent's answer.
export const readPrices = async (sql: SQL, input: PricesInput): Promise<PricesRead> =>
  readSnapshot(sql, (tx) => readPricesSnapshot(tx, input));

// The same answer inside a snapshot that the caller opened.
export const readPricesSnapshot = async (
  tx: SQL,
  { isWhole = false, now, query }: PricesInput,
): Promise<PricesRead> => {
  const { row } = await readRuntime(tx);
  const running = await readRunningPrices(tx, row);
  const stored = await readStoredPrices(tx);
  const overrides = stored?.overrides ?? [];
  const used = await readUsedModels(tx);
  const inUse = used.filter(({ model }) => model !== UNATTRIBUTED_MODEL);
  const names = new Set([
    ...inUse.map(({ model }) => model),
    ...overrides.map(({ model }) => model),
  ]);
  const { model: named } = query;
  if (named !== undefined) {
    names.add(named);
  }
  const matching = [...names].filter((model) => isWhole || named === undefined || model === named);
  const shown = isWhole ? matching : matching.slice(0, PRICES_MAX_MODELS);
  const dated = await readDatedPrices(tx, shown);
  const today = new Date(now).toISOString().slice(0, 10);
  let omittedHistory = 0;
  const models = shown.map((model): PricedModel => {
    const prices = (dated.get(model) ?? []).map(datedPrice);
    const counts = inUse.find((each) => each.model === model);
    const most = isWhole ? prices.length : PRICES_MAX_HISTORY;
    const hasHistory = isWhole || named !== undefined;
    omittedHistory += hasHistory ? Math.max(0, prices.length - most) : 0;
    return {
      current: tiersOf(prices).flatMap((tier) => inUseAt(prices, tier, today) ?? []),
      // The newest ones are the ones that apply.
      history: hasHistory
        ? prices.toSorted((a, b) => (a.from < b.from ? 1 : -1)).slice(0, most)
        : null,
      model,
      requests: counts?.requests ?? 0,
      unpricedRequests: counts?.unpriced ?? 0,
    };
  });
  const own = overrides.filter(({ model }) => isWhole || named === undefined || model === named);
  const listed = isWhole ? own : own.slice(0, PRICES_MAX_OVERRIDES);

  const run = row?.last_runs.prices;
  const [listening]: { heard_at: Date | null }[] = await tx`SELECT heard_at FROM hub_listening`;
  const { asOf, isDown } = hubLiveness(listening?.heard_at?.getTime(), row, now);
  let pass: PricesRead['source']['pass'] = 'unknown';
  if (run !== undefined) {
    pass =
      run.off === true
        ? 'ok'
        : judgePass({
            asOf,
            down: isDown,
            hubStartedAt: row?.started_at.getTime(),
            label: 'prices',
            now,
            run,
          }).state;
  }
  const { source: origin, value: active } = priceSourceOf({
    applied: await readApplied(tx, row),
    running,
    stored,
  });
  return {
    latest: stored?.latest ?? null,
    models,
    now: new Date(now).toISOString(),
    omitted: {
      history: omittedHistory,
      models: matching.length - shown.length,
      overrides: own.length - listed.length,
    },
    overrides: listed,
    recalculation: await readRecalculation(tx),
    source: {
      active,
      fetchedModels: (await readPriceModels(tx)).fetched,
      lastFetchAt: iso(stored?.appliedAt),
      origin,
      pass,
      stored: stored?.source ?? null,
    },
    unattributedRequests: used.find(({ model }) => model === UNATTRIBUTED_MODEL)?.requests ?? 0,
    version: versionOf(stored?.version ?? 0, running?.running),
  };
};
