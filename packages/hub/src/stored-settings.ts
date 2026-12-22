import type { ChangeRecord, LimitProblem, RunningSettings, SettingOrigin } from '@heimdall/schema';
import type { SQL } from 'bun';

import { recordChange, recordRefusal } from './change-records.ts';
import type { Actor, OperationName } from './change-records.ts';
import { describeError } from './errors.ts';
import { MIGRATION_LOCK } from './migrations.ts';
import { digest } from './tokens.ts';

// Hub settings in the database, by area (docs/architecture.md, "Who sets a Hub
// setting"). An area is one kind of setting with one version. Every caller
// changes one through `changeSettings`, and the running Hub takes the version
// it uses from `runningSettings`.

// One value for the fleet default, whose system is null, or for one System. A
// null value is a cleared one.
export type SettingEdit = { field: string; system: string | null; value: unknown };

export type StoredSetting = SettingEdit & {
  // Who has locked it, whatever its origin.
  manager: string | null;
  origin: SettingOrigin;
  setAt: Date;
  // Who set it; null for an imported value.
  setBy: Actor | null;
};

export type SettingsArea<Value> = {
  // Rewrites the copies other readers take from the settings the Hub uses.
  derive: (tx: SQL, value: Value, settings: readonly SettingEdit[]) => Promise<void>;
  // Why settings do not hold together, as one sentence that names no value.
  explain: (problems: readonly LimitProblem[]) => string;
  // What the Hub used last, for one that starts and cannot load its settings.
  lastUsed: (sql: SQL) => Promise<Value>;
  name: 'conditions';
  // What `settings` come to as a whole. Throws an `InvalidSettingsError` for
  // ones that do not hold together.
  read: (settings: readonly SettingEdit[]) => Value;
  // The values its section of startup configuration sets, or none without one.
  // Throws for a section that is not valid.
  startup: (section: unknown) => SettingEdit[];
  // What a log line and a change record call it.
  title: string;
};

// Settings that do not hold together, and every reason why.
export class InvalidSettingsError extends Error {
  override name = 'InvalidSettingsError';
  readonly problems: readonly LimitProblem[];

  constructor(message: string, problems: readonly LimitProblem[]) {
    super(message);
    this.problems = problems;
  }
}

// The area's newest stored version, held until `tx` ends so that one change at a
// time builds on it. It comes after the caller's row in the lock order that
// silences.ts gives. Version 0 has not imported its startup inputs.
const holdArea = async (tx: SQL, area: string) => {
  const [row]: { startup_digest: string | null; version: number }[] = await tx`
    SELECT version, startup_digest FROM hub_settings_areas WHERE area = ${area} FOR UPDATE
  `;
  if (row === undefined) {
    throw new Error(`The database has no ${area} settings.`);
  }
  return row;
};

const setVersion = async (tx: SQL, area: string, version: number) => {
  await tx`UPDATE hub_settings_areas SET version = ${version} WHERE area = ${area}`;
};

type SettingRow = {
  actor_id: string | null;
  actor_kind: Actor['kind'] | null;
  actor_name: string | null;
  field: string;
  manager: string | null;
  origin: SettingOrigin;
  set_at: Date;
  system: string;
  value: unknown;
};

const actorOf = ({
  actor_id: id,
  actor_kind: kind,
  actor_name: name,
}: SettingRow): Actor | null => {
  if (kind === null) {
    return null;
  }
  return kind === 'cli' ? { id: null, kind, name: null } : { id: id ?? '', kind, name: name ?? '' };
};

const readStored = async (sql: SQL, area: string): Promise<StoredSetting[]> => {
  const rows: SettingRow[] = await sql`
    SELECT s.system, s.field, s.value, s.origin, s.set_at, s.manager, s.actor_kind, s.actor_id,
      coalesce(d.name, s.actor_name) AS actor_name
    FROM hub_settings s
    LEFT JOIN approved_devices d ON s.actor_kind = 'device' AND d.id::text = s.actor_id
    WHERE s.area = ${area} ORDER BY s.system, s.field
  `;
  return rows.map((row) => ({
    field: row.field,
    manager: row.manager,
    origin: row.origin,
    setAt: row.set_at,
    setBy: actorOf(row),
    system: row.system === '' ? null : row.system,
    value: row.value,
  }));
};

const writeStored = async (
  tx: SQL,
  area: string,
  {
    actor,
    edits,
    now,
    origin,
  }: { actor: Actor | null; edits: readonly SettingEdit[]; now: number; origin: SettingOrigin },
) => {
  const rows = edits.map(({ field, system, value }) => ({ field, system: system ?? '', value }));
  await tx`
    INSERT INTO hub_settings (area, system, field, value, origin, actor_kind, actor_id,
      actor_name, set_at)
    SELECT ${area}, system, field, nullif(value, 'null'), ${origin}, ${actor?.kind ?? null},
      ${actor?.id ?? null}, ${actor?.name ?? null}, ${new Date(now)}
    FROM jsonb_to_recordset(${JSON.stringify(rows)}::text::jsonb)
      AS edited (system text, field text, value jsonb)
    ON CONFLICT (area, system, field) DO UPDATE SET value = excluded.value,
      origin = excluded.origin, actor_kind = excluded.actor_kind, actor_id = excluded.actor_id,
      actor_name = excluded.actor_name, set_at = excluded.set_at
  `;
};

const keyOf = ({ field, system }: Pick<SettingEdit, 'field' | 'system'>) =>
  `${system ?? ''} ${field}`;

// What tells one section of startup configuration from another, whatever the
// order of its keys. It holds none of the values.
const digestOf = (values: readonly SettingEdit[]) =>
  digest(
    JSON.stringify(
      values
        .map((each) => [keyOf(each), each.value] as const)
        .toSorted(([a], [b]) => (a < b ? -1 : 1)),
    ),
  ).toString('hex');

// Copies `section` of startup configuration into an area that never imported
// one, as its version 1, and answers whether it did. The area is held.
const importHeld = async <Value>(
  tx: SQL,
  area: SettingsArea<Value>,
  { now, section, version }: { now: number; section: unknown; version: number },
): Promise<boolean> => {
  if (version > 0) {
    return false;
  }
  const values = area.startup(section);
  area.read(values);
  await writeStored(tx, area.name, { actor: null, edits: values, now, origin: 'imported' });
  await tx`
    UPDATE hub_settings_areas SET version = 1, startup_digest = ${digestOf(values)}
    WHERE area = ${area.name}
  `;
  return true;
};

// The newest stored settings of an area, for a command that can run while the
// Hub is stopped. An area that never imported its startup inputs does so first,
// unless the command found no section: the Hub can have one in a file that the
// command did not read. The version is 0 while nothing is imported.
export const readNewestSettings = <Value>(
  sql: SQL,
  area: SettingsArea<Value>,
  { now, section }: { now: number; section: unknown },
): Promise<{ imported: boolean; settings: StoredSetting[]; version: number }> =>
  sql.begin(async (tx) => {
    const { version } = await holdArea(tx, area.name);
    const imported =
      section !== undefined && (await importHeld(tx, area, { now, section, version }));
    return {
      imported,
      settings: await readStored(tx, area.name),
      version: imported ? 1 : version,
    };
  });

export type SettingsChange =
  | { change: ChangeRecord | null; kind: 'stored'; version: number }
  | { kind: 'invalid'; problems: readonly LimitProblem[]; reason: string }
  | { kind: 'stale'; version: number };

// Stores `edits` as the area's next version, all of them or none, in the
// change's transaction `tx`. The whole configuration they would leave must hold
// together, or the refusal is recorded and nothing else is. `readVersion` is the
// version the edits were drafted from; a newer one refuses them. A change that
// drafts from nothing leaves it out. Edits that change no value store nothing,
// so `change` is null. An area that never imported its startup inputs, which
// `section` holds, does so first.
export const changeSettings = async <Value>(
  tx: SQL,
  area: SettingsArea<Value>,
  {
    actor,
    edits,
    now,
    operation,
    readVersion,
    section,
  }: {
    actor: Actor;
    edits: readonly SettingEdit[];
    now: number;
    operation: OperationName;
    readVersion?: number | undefined;
    section: unknown;
  },
): Promise<SettingsChange> => {
  const held = await holdArea(tx, area.name);
  const imported = await importHeld(tx, area, { now, section, version: held.version });
  const version = imported ? 1 : held.version;
  if (readVersion !== undefined && readVersion !== version) {
    return { kind: 'stale', version };
  }
  const stored = new Map<string, SettingEdit>(
    (await readStored(tx, area.name)).map((setting) => [keyOf(setting), setting]),
  );
  const changed = edits.filter(
    (edit) => !Bun.deepEquals(stored.get(keyOf(edit))?.value ?? null, edit.value),
  );
  if (changed.length === 0) {
    return { change: null, kind: 'stored', version };
  }
  const detail = {
    edits: changed.map((edit) => ({
      field: edit.field,
      previous: stored.get(keyOf(edit))?.value ?? null,
      system: edit.system,
      value: edit.value,
    })),
  };
  for (const edit of changed) {
    stored.set(keyOf(edit), edit);
  }
  try {
    area.read([...stored.values()]);
  } catch (error) {
    if (!(error instanceof InvalidSettingsError)) {
      throw error;
    }
    const { problems } = error;
    const reason = area.explain(problems);
    await recordRefusal(tx, { actor, detail: { ...detail, problems }, now, operation, reason });
    return { kind: 'invalid', problems, reason };
  }
  await writeStored(tx, area.name, { actor, edits: changed, now, origin: 'set' });
  await setVersion(tx, area.name, version + 1);
  const change = await recordChange(tx, {
    actor,
    detail: { ...detail, version: version + 1 },
    now,
    operation,
    target: { id: null, kind: 'hub_settings', name: area.title },
  });
  return { change, kind: 'stored', version: version + 1 };
};

// Deletes what a purged System set for itself, in the purge's transaction `tx`,
// and answers how many settings that was. It is a new version, so the running
// Hub stops using them and a draft that names them is refused.
export const purgeSystemSettings = async (tx: SQL, system: string): Promise<number> => {
  const areas: { area: string; version: number }[] = await tx`
    SELECT area, version FROM hub_settings_areas ORDER BY area FOR UPDATE
  `;
  const deleted: { area: string }[] = await tx`
    DELETE FROM hub_settings WHERE system = ${system} RETURNING area
  `;
  for (const { area, version } of areas) {
    if (deleted.some((row) => row.area === area)) {
      // oxlint-disable-next-line no-await-in-loop -- a handful of areas.
      await setVersion(tx, area, version + 1);
    }
  }
  return deleted.length;
};

// How long the running Hub waits for each lock as it takes up a version, so a
// change that waits for it answers in time. The next look tries again.
const LOAD_LOCK_WAIT_MS = 2000;

// The settings of one area as this process uses them. `start` imports the
// startup inputs once and loads the stored settings. `refresh` then takes up a
// newer stored version, whoever stored it, and never fails: the Hub keeps the
// last good settings, warns, and records why. The Hub's status row says which
// version it uses, for as long as the row is this start's own.
export const runningSettings = <Value>({
  area,
  now,
  section,
  sql,
  startedAt,
  warn,
}: {
  area: SettingsArea<Value>;
  now: () => number;
  // The area's section of startup configuration.
  section: unknown;
  sql: SQL;
  // When this Hub started, as its status row has it, in epoch milliseconds.
  startedAt: number;
  warn: (message: string) => void;
}) => {
  let used: { value: Value } | undefined;
  let running: RunningSettings = {
    failure: null,
    loadedAt: startedAt,
    startedAt,
    startupIgnored: false,
    version: null,
  };
  let recorded = false;
  // Whether the last look failed, so an outage is logged once.
  let failing = false;
  // One look at a time, in the order they were asked for: one that starts after
  // a change has committed sees it.
  let turn: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const before = turn;
    const next = (async () => {
      await before;
      return work();
    })();
    turn = Promise.allSettled([next]);
    return next;
  };

  type Loaded = { running: RunningSettings; value: Value; warning?: string };

  // Loads the newest stored version, and what it means for the copies, in `tx`.
  // The Hub uses it only once `tx` has committed (`take`).
  const load = async (tx: SQL): Promise<Loaded> => {
    // Before the area, as a migration takes them.
    await tx`SELECT pg_advisory_xact_lock(hashtext(${MIGRATION_LOCK}))`;
    const { version } = await holdArea(tx, area.name);
    const settings = await readStored(tx, area.name);
    let value: Value;
    try {
      value = area.read(settings);
    } catch (error) {
      const reason = describeError(error);
      return {
        running: { ...running, failure: { at: now(), reason, version } },
        value: used === undefined ? await area.lastUsed(tx) : used.value,
        warning: `Could not load version ${String(version)} of the ${area.title}: ${reason} The Hub keeps the ones it used last.`,
      };
    }
    await area.derive(tx, value, settings);
    return { running: { ...running, failure: null, loadedAt: now(), version }, value };
  };

  const take = (loaded: Loaded) => {
    used = { value: loaded.value };
    running = loaded.running;
    recorded = false;
    if (loaded.warning !== undefined) {
      warn(loaded.warning);
    }
  };

  // Says which version this Hub uses, once it does. Another Hub's row stays
  // as it is.
  const record = async () => {
    const result = await sql`
      UPDATE hub_status
      SET settings = coalesce(settings, '{}') || ${sql.json({ [area.name]: running })}::jsonb
      WHERE started_at = ${new Date(startedAt)}
    `;
    recorded = result.count > 0;
  };

  const look = async () => {
    const [stored]: { version: number }[] = await sql`
      SELECT version FROM hub_settings_areas WHERE area = ${area.name}
    `;
    const known = [running.version, running.failure?.version];
    if (stored !== undefined && stored.version > 0 && !known.includes(stored.version)) {
      take(
        await sql.begin(async (tx) => {
          await tx.unsafe(`SET LOCAL lock_timeout = ${String(LOAD_LOCK_WAIT_MS)}`);
          return load(tx);
        }),
      );
    }
    if (!recorded) {
      await record();
    }
  };

  return {
    area,
    // The settings in force. Only a Hub that started has any.
    current: (): Value => {
      if (used === undefined) {
        throw new Error(`The ${area.title} are not loaded yet.`);
      }
      return used.value;
    },
    refresh: (): Promise<void> =>
      inTurn(async () => {
        try {
          await look();
          failing = false;
        } catch (error) {
          if (!failing) {
            warn(`Could not check the stored ${area.title}: ${describeError(error)}`);
          }
          failing = true;
        }
      }),
    section,
    start: (): Promise<{ imported: boolean; startupIgnored: boolean }> =>
      inTurn(async () => {
        const { imported, loaded, startupIgnored } = await sql.begin(async (tx) => {
          await tx`SELECT pg_advisory_xact_lock(hashtext(${MIGRATION_LOCK}))`;
          const { startup_digest: digested, version } = await holdArea(tx, area.name);
          const isFirst = await importHeld(tx, area, { now: now(), section, version });
          return {
            imported: isFirst,
            loaded: await load(tx),
            startupIgnored: !isFirst && !isWithoutChange(area, section, digested),
          };
        });
        take({ ...loaded, running: { ...loaded.running, startupIgnored } });
        // Only the record of it can wait for the next look.
        await record().catch((error: unknown) => {
          warn(`Could not record the ${area.title} in use: ${describeError(error)}`);
        });
        return { imported, startupIgnored };
      }),
    // Whether the Hub uses `version` or a later one and has said so, and if
    // not, why.
    stateOf: (version: number): { active: boolean; problem: string | null } => {
      const isUsed = running.version !== null && running.version >= version;
      if (isUsed && recorded) {
        return { active: true, problem: null };
      }
      return {
        active: false,
        problem:
          running.failure?.reason ??
          'The change is stored, and the Hub has not recorded yet that it uses it.',
      };
    },
  };
};

export type RunningSettingsOf<Value> = ReturnType<typeof runningSettings<Value>>;

// Whether `section` sets nothing, or what the area imported. One that is not
// valid is neither.
const isWithoutChange = <Value>(
  area: SettingsArea<Value>,
  section: unknown,
  imported: string | null,
) => {
  try {
    const values = area.startup(section);
    return values.length === 0 || digestOf(values) === imported;
  } catch {
    return false;
  }
};

// Refuses to start on a section that is not valid while the area still has to
// import it. Later it has no effect, so nothing is checked.
export const checkStartupSection = async <Value>(
  sql: SQL,
  area: SettingsArea<Value>,
  section: unknown,
): Promise<void> => {
  const [row]: { version: number }[] = await sql`
    SELECT version FROM hub_settings_areas WHERE area = ${area.name}
  `;
  if (row?.version === 0) {
    area.read(area.startup(section));
  }
};

// Which version an area stores, and what the Hub of the status row recorded of
// the one it uses: nothing for a Hub that predates stored settings.
export const readSettingsVersion = async (
  sql: SQL,
  area: string,
): Promise<{ running: RunningSettings | null; version: number }> => {
  const [row]: { running: RunningSettings | null; version: number }[] = await sql`
    SELECT a.version, (
      SELECT h.settings -> a.area FROM hub_status h
      WHERE (h.settings -> a.area ->> 'startedAt')::bigint
        = (extract(epoch FROM h.started_at) * 1000)::bigint
    ) AS running
    FROM hub_settings_areas a WHERE a.area = ${area}
  `;
  return row ?? { running: null, version: 0 };
};
