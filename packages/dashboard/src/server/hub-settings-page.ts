import { StoredLimitSchema } from '@heimdall/schema';
import type { HubSettingsRead, PricesRead, StoredLimit } from '@heimdall/schema';
import type { SQL } from 'bun';

import { readHubSettingsSnapshot } from './hub-settings.ts';
import { readPricesSnapshot } from './prices.ts';
import { readRetentionReach } from './retention.ts';
import type { RetentionReach } from './retention.ts';
import { readSnapshot } from './snapshot.ts';

// A limit somebody cleared: who and when. The settings answer leaves it out, since
// a cleared limit holds nothing.
export type ClearedLimit = Pick<StoredLimit, 'field' | 'setAt' | 'setBy'> & {
  system: string | null;
};

export type HubSettingsPage = {
  cleared: ClearedLimit[];
  paired: string[];
  // Every model that Sessions used, with each price it has.
  prices: PricesRead;
  // Every System that sets limits of its own is in it, past the cap of an agent's
  // answer: a draft of the fleet default is judged against each. `system` only
  // narrows what the page shows.
  read: HubSettingsRead;
  // What the Hub holds of the two windows' history, for the section that draws it.
  reach: RetentionReach | undefined;
  // Every System the limits picker offers: each paired System and each that
  // has limits of its own.
  systems: string[];
};

const SettersSchema = StoredLimitSchema.pick({ field: true, setAt: true, setBy: true });

const readCleared = async (sql: SQL): Promise<ClearedLimit[]> => {
  const [held]: { present: boolean }[] =
    await sql`SELECT to_regclass('hub_settings') IS NOT NULL AS present`;
  if (held?.present !== true) {
    return [];
  }
  const rows: {
    actor_id: string | null;
    actor_kind: string | null;
    actor_name: string | null;
    field: string;
    set_at: Date;
    system: string;
  }[] = await sql`
    SELECT s.system, s.field, s.set_at, s.actor_kind, s.actor_id,
      coalesce(d.name, s.actor_name) AS actor_name
    FROM hub_settings s
    LEFT JOIN approved_devices d ON s.actor_kind = 'device' AND d.id::text = s.actor_id
    WHERE s.area = 'conditions' AND s.value IS NULL ORDER BY s.system, s.field`;
  return rows.flatMap((row) => {
    const { data } = SettersSchema.safeParse({
      field: row.field,
      setAt: row.set_at.toISOString(),
      setBy:
        row.actor_kind === null
          ? null
          : { id: row.actor_id, kind: row.actor_kind, name: row.actor_name },
    });
    return data === undefined ? [] : [{ ...data, system: row.system === '' ? null : row.system }];
  });
};

type PageInput = {
  hasReach?: boolean;
  model?: string | undefined;
  now: number;
  system: string | undefined;
};

// What the Hub settings page shows at `now`, from one snapshot. Undefined when `system`
// names one that is neither paired nor given limits of its own. `model` is one to read
// the prices of although no Session used it, and `hasReach` whether it draws how far back
// the kept history goes.
export const readHubSettingsPage = async (
  sql: SQL,
  input: PageInput,
): Promise<HubSettingsPage | undefined> => readSnapshot(sql, (tx) => readPageSnapshot(tx, input));

const readPageSnapshot = async (
  tx: SQL,
  { hasReach = false, model, now, system }: PageInput,
): Promise<HubSettingsPage | undefined> => {
  const read = await readHubSettingsSnapshot(tx, {
    maxSystems: Number.POSITIVE_INFINITY,
    now,
    query: {},
  });
  if (read === undefined) {
    return undefined;
  }
  const rows: { system: string }[] = await tx`SELECT system FROM paired_systems ORDER BY system`;
  const paired = rows.map((row) => row.system);
  const own = read.conditionLimits.systems.map((each) => each.system);
  const systems = [...new Set([...paired, ...own])].toSorted();
  return system !== undefined && !systems.includes(system)
    ? undefined
    : {
        cleared: await readCleared(tx),
        paired,
        prices: await readPricesSnapshot(tx, {
          isWhole: true,
          now,
          query: model === undefined ? {} : { model },
        }),
        reach: hasReach ? await readRetentionReach(tx, { now }) : undefined,
        read: { ...read, system: system ?? null },
        systems,
      };
};
