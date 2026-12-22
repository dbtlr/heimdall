import type {
  ChangeRecord,
  LimitProblem,
  LockedSetting,
  RunningSettings,
  SettingOrigin,
} from '@heimdall/schema';
import type { SQL } from 'bun';

import { recordChange, recordRefusal } from './change-records.ts';
import type { Actor, OperationName } from './change-records.ts';
import { keyOf, planDocument } from './document-plan.ts';
import type { DocumentParts, PlannedSetting } from './document-plan.ts';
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
  // Who set it; null for an imported value. The name is the manager's for a value
  // that a configuration document set, through either route.
  setBy: SettingSetter | null;
};

export type SettingSetter = { id: string | null; kind: Actor['kind']; name: string | null };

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

const setterOf = ({
  actor_id: id,
  actor_kind: kind,
  actor_name: name,
}: SettingRow): SettingSetter | null => (kind === null ? null : { id, kind, name });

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
    setBy: setterOf(row),
    system: row.system === '' ? null : row.system,
    value: row.value,
  }));
};

const writeStored = async (
  tx: SQL,
  area: string,
  {
    edits,
    now,
    origin,
    setBy,
  }: {
    edits: readonly SettingEdit[];
    now: number;
    origin: SettingOrigin;
    setBy: SettingSetter | null;
  },
) => {
  const rows = edits.map(({ field, system, value }) => ({ field, system: system ?? '', value }));
  await tx`
    INSERT INTO hub_settings (area, system, field, value, origin, actor_kind, actor_id,
      actor_name, set_at)
    SELECT ${area}, system, field, nullif(value, 'null'), ${origin}, ${setBy?.kind ?? null},
      ${setBy?.id ?? null}, ${setBy?.name ?? null}, ${new Date(now)}
    FROM jsonb_to_recordset(${JSON.stringify(rows)}::text::jsonb)
      AS edited (system text, field text, value jsonb)
    ON CONFLICT (area, system, field) DO UPDATE SET value = excluded.value,
      origin = excluded.origin, actor_kind = excluded.actor_kind, actor_id = excluded.actor_id,
      actor_name = excluded.actor_name, set_at = excluded.set_at
  `;
};

// Locks stored `settings` under the name `manager`, or releases them for null.
const writeLocks = async (
  tx: SQL,
  area: string,
  { manager, settings }: { manager: string | null; settings: readonly SettingEdit[] },
) => {
  const rows = settings.map(({ field, system }) => ({ field, system: system ?? '' }));
  await tx`
    UPDATE hub_settings s SET manager = ${manager}
    FROM jsonb_to_recordset(${JSON.stringify(rows)}::text::jsonb) AS held (system text, field text)
    WHERE s.area = ${area} AND s.system = held.system AND s.field = held.field
  `;
};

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
  await writeStored(tx, area.name, { edits: values, now, origin: 'imported', setBy: null });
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

type StoredChange = { change: ChangeRecord | null; kind: 'stored'; version: number };
type InvalidChange = { kind: 'invalid'; problems: readonly LimitProblem[]; reason: string };
type LockedChange = { kind: 'locked'; locked: readonly LockedSetting[]; reason: string };
type StaleChange = { kind: 'stale'; version: number };

export type SettingsChange = InvalidChange | LockedChange | StaleChange | StoredChange;

// Who makes a change, and what a change record says of it.
type Change = {
  actor: Actor;
  detail: Record<string, unknown>;
  now: number;
  operation: OperationName;
  target: { id: null; kind: string; name: string };
};

// The area's stored settings and version, held until `tx` ends. An area that
// never imported its startup inputs, which `section` holds, does so first.
const openArea = async <Value>(
  tx: SQL,
  area: SettingsArea<Value>,
  { now, section }: { now: number; section: unknown },
) => {
  const held = await holdArea(tx, area.name);
  const imported = await importHeld(tx, area, { now, section, version: held.version });
  return {
    stored: await readStored(tx, area.name),
    version: imported ? 1 : held.version,
  };
};

// Stores what `write` does as the version after `version`, and records it.
const storeNext = async (
  tx: SQL,
  area: string,
  { change, version, write }: { change: Change; version: number; write: () => Promise<void> },
): Promise<StoredChange> => {
  await write();
  await setVersion(tx, area, version + 1);
  return {
    change: await recordChange(tx, {
      ...change,
      detail: { ...change.detail, version: version + 1 },
    }),
    kind: 'stored',
    version: version + 1,
  };
};

// The whole configuration that `edits` would leave must hold together, or the
// refusal is recorded and answered, and nothing else is stored.
const refuseInvalid = async <Value>(
  tx: SQL,
  area: SettingsArea<Value>,
  {
    change: { actor, detail, now, operation },
    edits,
    stored,
  }: { change: Change; edits: readonly SettingEdit[]; stored: readonly SettingEdit[] },
): Promise<InvalidChange | undefined> => {
  const result = new Map([...stored, ...edits].map((setting) => [keyOf(setting), setting]));
  try {
    area.read([...result.values()]);
    return undefined;
  } catch (error) {
    if (!(error instanceof InvalidSettingsError)) {
      throw error;
    }
    const { problems } = error;
    const reason = area.explain(problems);
    await recordRefusal(tx, { actor, detail: { ...detail, problems }, now, operation, reason });
    return { kind: 'invalid', problems, reason };
  }
};

export const describeLock = ({ field, manager, system }: LockedSetting): string =>
  `${field} for ${system ?? 'the fleet default'} is managed by ${manager}.`;

// Refuses a change to what a manager has locked, and records that. The reason
// names the first setting in the way and who holds it.
const refuseLocked = async (
  tx: SQL,
  { actor, detail, now, operation }: Change,
  locked: readonly LockedSetting[],
): Promise<LockedChange | undefined> => {
  const [first] = locked;
  if (first === undefined) {
    return undefined;
  }
  const reason = describeLock(first);
  await recordRefusal(tx, { actor, detail: { ...detail, locked }, now, operation, reason });
  return { kind: 'locked', locked, reason };
};

const editsDetail = (edits: readonly SettingEdit[], stored: readonly SettingEdit[]) => {
  const values = new Map(stored.map((setting) => [keyOf(setting), setting.value]));
  return edits.map((edit) => ({
    field: edit.field,
    previous: values.get(keyOf(edit)) ?? null,
    system: edit.system,
    value: edit.value,
  }));
};

// Stores `edits` as the area's next version, all of them or none, in the
// change's transaction `tx`. A setting that a manager has locked refuses them,
// whoever `actor` is, and so does a whole configuration that would not hold
// together. `readVersion` is the version the edits were drafted from; a newer one
// refuses them. A change that drafts from nothing leaves it out. Edits that change
// no value store nothing, so `change` is null. An area that never imported its
// startup inputs, which `section` holds, does so first.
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
  const { stored, version } = await openArea(tx, area, { now, section });
  if (readVersion !== undefined && readVersion !== version) {
    return { kind: 'stale', version };
  }
  const held = new Map(stored.map((setting) => [keyOf(setting), setting]));
  const changed = edits.filter(
    (edit) => !Bun.deepEquals(held.get(keyOf(edit))?.value ?? null, edit.value),
  );
  if (changed.length === 0) {
    return { change: null, kind: 'stored', version };
  }
  const change = {
    actor,
    detail: { edits: editsDetail(changed, stored) },
    now,
    operation,
    target: { id: null, kind: 'hub_settings', name: area.title },
  };
  const locked = changed.flatMap(({ field, system }) => {
    const manager = held.get(keyOf({ field, system }))?.manager ?? null;
    return manager === null ? [] : [{ field, manager, system }];
  });
  return (
    (await refuseLocked(tx, change, locked)) ??
    (await refuseInvalid(tx, area, { change, edits: changed, stored })) ??
    storeNext(tx, area.name, {
      change,
      version,
      write: () => writeStored(tx, area.name, { edits: changed, now, origin: 'set', setBy: actor }),
    })
  );
};

const scopeOf = ({ field, system }: SettingEdit) => ({ field, system });

export type DocumentChange =
  | InvalidChange
  | LockedChange
  | (StoredChange & {
      released: { field: string; system: string | null }[];
      settings: PlannedSetting[];
    });

// Applies the settings of one area that a configuration document of `manager`
// names, all of it or none, as the area's next version and in the change's
// transaction `tx`. It drafts from nothing: `planDocument` decides from what is
// stored now. The local CLI's `actor` has no name, so each value it sets keeps
// the manager's, as a client's does.
export const applyDocument = async <Value>(
  tx: SQL,
  area: SettingsArea<Value>,
  {
    actor,
    document,
    manager,
    now,
    section,
  }: { actor: Actor; document: DocumentParts; manager: string; now: number; section: unknown },
): Promise<DocumentChange> => {
  const { stored, version } = await openArea(tx, area, { now, section });
  const { conflicts, locks, releases, settings, writes } = planDocument(document, {
    manager,
    stored,
  });
  const released = releases.map(scopeOf);
  const change = {
    actor,
    detail: {
      edits: editsDetail(writes, stored),
      locked: locks.map(scopeOf),
      manager,
      released,
    },
    now,
    operation: 'apply_configuration_document' as const,
    target: { id: null, kind: 'configuration_document', name: manager },
  };
  // The detail of a `locked` refusal names the locks in the way, not the ones wanted.
  const conflict = await refuseLocked(tx, change, conflicts);
  if (conflict !== undefined) {
    return conflict;
  }
  if (writes.length + locks.length + releases.length === 0) {
    return { change: null, kind: 'stored', released, settings, version };
  }
  const invalid = await refuseInvalid(tx, area, { change, edits: writes, stored });
  if (invalid !== undefined) {
    return invalid;
  }
  const setBy = { ...actor, name: manager };
  const made = await storeNext(tx, area.name, {
    change,
    version,
    write: async () => {
      for (const origin of ['initial', 'set'] as const) {
        const edits = writes.filter((each) => each.origin === origin);
        // oxlint-disable-next-line no-await-in-loop -- one transaction, two origins.
        await writeStored(tx, area.name, { edits, now, origin, setBy });
      }
      await writeLocks(tx, area.name, { manager, settings: locks });
      await writeLocks(tx, area.name, { manager: null, settings: releases });
    },
  });
  return { ...made, released, settings };
};

// Releases the lock on one setting, which keeps its value and its origin, as the
// area's next version and in the change's transaction `tx`. A version newer than
// `readVersion` refuses it, so it never ends a lock that nobody read. A setting
// that is not locked changes nothing, so `change` is null.
export const releaseSetting = async <Value>(
  tx: SQL,
  area: SettingsArea<Value>,
  {
    actor,
    field,
    now,
    readVersion,
    system,
  }: {
    actor: Actor;
    field: string;
    now: number;
    readVersion: number;
    system: string | null;
  },
): Promise<StaleChange | StoredChange> => {
  const { version } = await holdArea(tx, area.name);
  if (readVersion !== version) {
    return { kind: 'stale', version };
  }
  const held = (await readStored(tx, area.name)).find(
    (setting) => keyOf(setting) === keyOf({ field, system }),
  );
  if (held === undefined || held.manager === null) {
    return { change: null, kind: 'stored', version };
  }
  return storeNext(tx, area.name, {
    change: {
      actor,
      detail: { field, manager: held.manager, system },
      now,
      operation: 'release_setting',
      target: { id: null, kind: 'hub_settings', name: area.title },
    },
    version,
    write: () => writeLocks(tx, area.name, { manager: null, settings: [held] }),
  });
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
