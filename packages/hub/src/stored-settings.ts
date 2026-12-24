import type {
  ChangeRecord,
  LimitProblem,
  LockedSetting,
  RunningSettings,
  SettingOrigin,
} from '@heimdall/schema';
import type { SQL } from 'bun';

import { isTied, problemsTogether, withTied } from './areas-together.ts';
import { recordChange, recordRefusal } from './change-records.ts';
import type { Actor, OperationName } from './change-records.ts';
import { keyOf, planDocument } from './document-plan.ts';
import type { DocumentParts, DocumentPlan, PlannedSetting, UnitOf } from './document-plan.ts';
import { describeError } from './errors.ts';
import { InvalidSettingsError } from './invalid-settings.ts';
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

export type AreaName = 'conditions' | 'delivery' | 'prices' | 'retention';

// What a change to an area goes by, whatever it makes of its settings.
export type SettingsRules = {
  // Why settings do not hold together, as sentences that name no value.
  explain: (problems: readonly LimitProblem[]) => string;
  // What a refusal calls a setting that a manager holds.
  lockName: (setting: Pick<SettingEdit, 'field' | 'system'>) => string;
  name: AreaName;
  // What `settings` come to as a whole. Throws an `InvalidSettingsError` for
  // ones that do not hold together.
  read: (settings: readonly SettingEdit[]) => unknown;
  // Only for an area that holds secrets.
  secrets?: AreaSecrets;
  // The fields whose edits make the Hub delete history it would have kept. Only for
  // an area where a change can. It is a kind of change of its own, so a caller must
  // say that it may (`Shortening`).
  shortened?: (edits: readonly SettingEdit[], stored: readonly SettingEdit[]) => string[];
  // A value as a record, an answer, or a command may show it. Only for an area
  // whose values are not all shown as they are.
  shown?: (setting: SettingEdit) => unknown;
  // The values its section of startup configuration sets, or none without one.
  // Throws for a section that is not valid.
  startup: (section: unknown) => SettingEdit[];
  // What a log line and a change record call it.
  title: string;
  // Only for an area where one lock covers several fields.
  unitOf?: UnitOf;
};

export type AreaSecrets = {
  // Refuses, as `settle` does, `edits` that would leave a secret in what `settings`
  // show. `settings` are the whole configuration with the edits in it, ready to store.
  check: (settings: readonly SettingEdit[], edits: readonly SettingEdit[]) => Promise<void>;
  // The digest of a section of startup configuration, kept so that the database
  // cannot be searched for what the section held, and whether `kept` is of
  // `values`: undefined when that cannot be told any more.
  digest: {
    isOf: (values: readonly SettingEdit[], kept: string) => Promise<boolean | undefined>;
    keep: (values: readonly SettingEdit[]) => Promise<string>;
  };
  // `edits` ready to store: no secret as it was entered is left in them. Throws
  // an `InvalidSettingsError` for a change that must enter one again. A secret
  // that `manager` gave before and gives again keeps its stored form, so that its
  // document can be applied again and change nothing. Nobody else is told that a
  // secret is the stored one.
  settle: (
    edits: readonly SettingEdit[],
    context: { isImport?: true; manager?: string; stored: readonly StoredSetting[] },
  ) => Promise<SettingEdit[]>;
  // A value as a change record keeps it, also for a change that was refused.
  recorded: (setting: SettingEdit) => unknown;
};

export type SettingsArea<Value> = Omit<SettingsRules, 'read'> & {
  // Rewrites the copies other readers take from the settings the Hub uses.
  derive?: (tx: SQL, value: Value, settings: readonly SettingEdit[]) => Promise<void>;
  // For an area that readers take from the Hub's status row: what the row says is
  // in use, and why the Hub cannot act on it, or null. The Hub looks again each
  // time it checks for a newer version, and warns when the reason changes.
  inspect?: (value: Value) => Promise<{ inUse: unknown; warning: string | null }>;
  // What the Hub used last, for one that starts and cannot load its settings.
  // Undefined when nothing says.
  lastUsed: (sql: SQL) => Promise<Value | undefined>;
  read: (settings: readonly SettingEdit[]) => Value;
  // Rewrites what else the status row says of it, as the version in use is
  // recorded.
  record?: (tx: SQL, value: Value | undefined, startedAt: Date) => Promise<void>;
};

const shownValue = ({ shown }: SettingsRules, setting: SettingEdit) =>
  shown === undefined ? setting.value : shown(setting);

// Holds the rows of `names`, and of every area tied to one, until `tx` ends. A change
// that needs more than one area takes them all here, so that the order is the same
// everywhere: by name, as a purge takes them.
const holdAreas = async (tx: SQL, names: readonly AreaName[]) => {
  await tx`
    SELECT 1 FROM hub_settings_areas WHERE area IN ${tx(withTied(names))}
    ORDER BY area FOR UPDATE
  `;
};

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

export const readStored = async (sql: SQL, area: string): Promise<StoredSetting[]> => {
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
export const digestOf = (values: readonly SettingEdit[]) =>
  digest(
    JSON.stringify(
      values
        .map((each) => [keyOf(each), each.value] as const)
        .toSorted(([a], [b]) => (a < b ? -1 : 1)),
    ),
  ).toString('hex');

// `values` of startup configuration, ready to store.
const checkedImport = async (area: SettingsRules, values: readonly SettingEdit[]) => {
  const edits = (await area.secrets?.settle(values, { isImport: true, stored: [] })) ?? values;
  area.read(edits);
  return edits;
};

// What is wrong between the areas that `resulting` holds and the ones tied to them,
// which are read as they are stored.
const problemsBetween = async (
  tx: SQL,
  resulting: ReadonlyMap<AreaName, readonly SettingEdit[]>,
): Promise<readonly LimitProblem[]> => {
  const names = [...resulting.keys()];
  if (!names.some(isTied)) {
    return [];
  }
  const settings = new Map(resulting);
  for (const name of withTied(names).filter((each) => !resulting.has(each))) {
    // oxlint-disable-next-line no-await-in-loop -- one transaction, one other area.
    settings.set(name, await readStored(tx, name));
  }
  return problemsTogether((name) => settings.get(name) ?? []);
};

// Refuses startup values that do not hold together with what a tied area stores.
const checkImportTied = async (
  tx: SQL,
  area: SettingsRules,
  settings: readonly SettingEdit[],
): Promise<void> => {
  const problems = await problemsBetween(tx, new Map([[area.name, settings]]));
  if (problems.length > 0) {
    throw new InvalidSettingsError(area.explain(problems), problems);
  }
};

// Copies `section` of startup configuration into an area that never imported
// one, as its version 1, and answers whether it did. The area is held.
const importHeld = async (
  tx: SQL,
  area: SettingsRules,
  { now, section, version }: { now: number; section: unknown; version: number },
): Promise<boolean> => {
  if (version > 0) {
    return false;
  }
  const values = area.startup(section);
  const edits = await checkedImport(area, values);
  await checkImportTied(tx, area, edits);
  const digested =
    area.secrets === undefined ? digestOf(values) : await area.secrets.digest.keep(values);
  await writeStored(tx, area.name, { edits, now, origin: 'imported', setBy: null });
  await tx`
    UPDATE hub_settings_areas SET version = 1, startup_digest = ${digested}
    WHERE area = ${area.name}
  `;
  return true;
};

// The newest stored settings of an area, for a command that can run while the
// Hub is stopped. An area that never imported its startup inputs does so first,
// unless the command found no section: the Hub can have one in a file that the
// command did not read. The version is 0 while nothing is imported.
export const readNewestSettings = (
  sql: SQL,
  area: SettingsRules,
  from: { now: number; section: unknown },
): Promise<NewestSettings> => sql.begin((tx) => readNewestIn(tx, area, from));

export type NewestSettings = {
  imported: boolean;
  settings: StoredSetting[];
  // Whether `section` has values that differ from the ones imported, and so have
  // no effect.
  startupIgnored: boolean;
  version: number;
};

// The same in a transaction that does more with them.
const readNewestIn = async (
  tx: SQL,
  area: SettingsRules,
  { now, section }: { now: number; section: unknown },
): Promise<NewestSettings> => {
  await holdAreas(tx, [area.name]);
  const { startup_digest: digested, version } = await holdArea(tx, area.name);
  const imported = section !== undefined && (await importHeld(tx, area, { now, section, version }));
  return {
    imported,
    settings: await readStored(tx, area.name),
    startupIgnored: !imported && version > 0 && !(await isWithoutChange(area, section, digested)),
    version: imported ? 1 : version,
  };
};

// The newest stored settings as this version makes of them, with the copies that
// other readers take rewritten from them, as the running Hub does when it takes up
// a version. For a command that needs both while the Hub may be stopped.
export const loadNewest = <Value>(
  sql: SQL,
  area: SettingsArea<Value>,
  from: { now: number; section: unknown },
): Promise<Omit<NewestSettings, 'settings'> & { value: Value }> =>
  sql.begin(async (tx) => {
    // Before the area, as a migration takes them.
    await tx`SELECT pg_advisory_xact_lock(hashtext(${MIGRATION_LOCK}))`;
    const { settings, ...newest } = await readNewestIn(tx, area, from);
    const value = area.read(settings);
    await area.derive?.(tx, value, settings);
    return { ...newest, value };
  });

type StoredChange = { change: ChangeRecord | null; kind: 'stored'; version: number };
type InvalidChange = { kind: 'invalid'; problems: readonly LimitProblem[]; reason: string };
type LockedChange = { kind: 'locked'; locked: readonly LockedSetting[]; reason: string };
type StaleChange = { kind: 'stale'; version: number };
type WithheldChange = Withheld & { kind: 'withheld' };

export type SettingsChange =
  | InvalidChange
  | LockedChange
  | StaleChange
  | StoredChange
  | WithheldChange;

// Why a caller may not make a change: it has no permission for one of that kind, or it
// did not review what a deletion takes.
export type Withheld = { code: 'forbidden' | 'review_required'; reason: string };

// What a caller may do with a change that deletes history. One that does not say may
// not make it.
export type Shortening = 'allowed' | Withheld;

const NOT_PERMITTED: Withheld = {
  code: 'forbidden',
  reason: 'This change shortens a retention window, which needs a permission of its own.',
};

// Why `edits` may not be made. Each one either deletes history, which `shortening` allows,
// or does not, which `otherwise` allows. No field is edited twice.
const withhold = (
  { shortened }: SettingsRules,
  {
    otherwise = 'allowed',
    shortening,
  }: { otherwise?: 'allowed' | Withheld; shortening: Shortening },
  { edits, stored }: { edits: readonly SettingEdit[]; stored: readonly SettingEdit[] },
): WithheldChange | undefined => {
  const deleting = (shortened?.(edits, stored) ?? []).length;
  if (deleting > 0 && shortening !== 'allowed') {
    return { ...shortening, kind: 'withheld' };
  }
  return edits.length > deleting && otherwise !== 'allowed'
    ? { ...otherwise, kind: 'withheld' }
    : undefined;
};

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
const openArea = async (
  tx: SQL,
  area: SettingsRules,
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

// Why the configuration that `work` settles or reads does not hold together, or
// nothing when it does.
const problemsOf = async (work: () => Promise<unknown>): Promise<readonly LimitProblem[]> => {
  try {
    await work();
    return [];
  } catch (error) {
    if (!(error instanceof InvalidSettingsError)) {
      throw error;
    }
    return error.problems;
  }
};

// What is wrong with a change as its caller gave it, against what is stored: what
// the resulting configuration cannot tell, such as a new setting that is there
// already.
type CheckGiven = (stored: readonly StoredSetting[]) => readonly LimitProblem[];

// The settings that `edits` would leave.
const resultOf = (stored: readonly SettingEdit[], edits: readonly SettingEdit[]): SettingEdit[] => [
  ...new Map([...stored, ...edits].map((setting) => [keyOf(setting), setting])).values(),
];

// Whether the whole configuration that `edits` would leave holds together, in the area
// by itself.
const problemsAfter = (
  area: SettingsRules,
  { edits, stored }: { edits: readonly SettingEdit[]; stored: readonly SettingEdit[] },
) =>
  problemsOf(async () => {
    const settings = resultOf(stored, edits);
    area.read(settings);
    await area.secrets?.check(settings, edits);
  });

// Records and answers the refusal of a change that would not hold together, for
// which nothing else is stored.
const refuseInvalid = async (
  tx: SQL,
  { actor, detail, now, operation }: Change,
  { problems, reason }: { problems: readonly LimitProblem[]; reason: string },
): Promise<InvalidChange | undefined> => {
  if (problems.length === 0) {
    return undefined;
  }
  await recordRefusal(tx, { actor, detail: { ...detail, problems }, now, operation, reason });
  return { kind: 'invalid', problems, reason };
};

export const describeLock = (area: SettingsRules, setting: LockedSetting): string =>
  `${area.lockName(setting)} is managed by ${setting.manager}.`;

// Refuses a change to what a manager has locked, and records that. The reason
// names the first setting in the way and who holds it.
const refuseLocked = async (
  tx: SQL,
  { actor, detail, now, operation }: Change,
  { locked, reason }: { locked: readonly LockedSetting[]; reason: string | undefined },
): Promise<LockedChange | undefined> => {
  if (reason === undefined) {
    return undefined;
  }
  await recordRefusal(tx, { actor, detail: { ...detail, locked }, now, operation, reason });
  return { kind: 'locked', locked, reason };
};

const editsDetail = (
  area: SettingsRules,
  edits: readonly SettingEdit[],
  stored: readonly SettingEdit[],
) => {
  const held = new Map(stored.map((setting) => [keyOf(setting), setting]));
  const recorded = area.secrets?.recorded ?? area.shown ?? (({ value }: SettingEdit) => value);
  return edits.map((edit) => {
    const { field, system } = edit;
    const previous = held.get(keyOf(edit)) ?? { field, system, value: null };
    return {
      field,
      previous: recorded(previous),
      system,
      value: recorded(edit),
    };
  });
};

// Stores `edits` as the area's next version, all of them or none, in the
// change's transaction `tx`. A setting that a manager has locked refuses them,
// whoever `actor` is, and so does a whole configuration that would not hold
// together. `readVersion` is the version the edits were drafted from; a newer one
// refuses them. A change that drafts from nothing leaves it out. `check` finds what
// is wrong with the change as given. Edits that change
// no value store nothing, so `change` is null. An area that never imported its
// startup inputs, which `section` holds, does so first. An area tied to this one is
// held and checked too. `shortening` is what the caller may do with edits that delete
// history.
export const changeSettings = async (
  tx: SQL,
  area: SettingsRules,
  {
    actor,
    check = () => [],
    edits,
    now,
    operation,
    otherwise = 'allowed',
    readVersion,
    section,
    shortening = NOT_PERMITTED,
  }: {
    actor: Actor;
    check?: CheckGiven;
    edits: readonly SettingEdit[];
    now: number;
    operation: OperationName;
    otherwise?: 'allowed' | Withheld;
    readVersion?: number | undefined;
    section: unknown;
    shortening?: Shortening;
  },
): Promise<SettingsChange> => {
  await holdAreas(tx, [area.name]);
  const { stored, version } = await openArea(tx, area, { now, section });
  if (readVersion !== undefined && readVersion !== version) {
    return { kind: 'stale', version };
  }
  const held = new Map(stored.map((setting) => [keyOf(setting), setting]));
  const changed = edits.filter(
    (edit) => !Bun.deepEquals(held.get(keyOf(edit))?.value ?? null, edit.value),
  );
  const change = {
    actor,
    detail: {
      edits: editsDetail(area, changed, stored),
      ...(area.shortened !== undefined && { shortened: area.shortened(changed, stored) }),
    },
    now,
    operation,
    target: { id: null, kind: 'hub_settings', name: area.title },
  };
  const given = check(stored);
  const refusedGiven = await refuseInvalid(
    tx,
    { ...change, detail: { edits: editsDetail(area, edits, stored) } },
    { problems: given, reason: area.explain(given) },
  );
  if (refusedGiven !== undefined) {
    return refusedGiven;
  }
  if (changed.length === 0) {
    return { change: null, kind: 'stored', version };
  }
  const withheld = withhold(area, { otherwise, shortening }, { edits: changed, stored });
  if (withheld !== undefined) {
    return withheld;
  }
  const locked = changed.flatMap(({ field, system }) => {
    const manager = held.get(keyOf({ field, system }))?.manager ?? null;
    return manager === null ? [] : [{ field, manager, system }];
  });
  const [first] = locked;
  const refusedLock = await refuseLocked(tx, change, {
    locked,
    reason: first && describeLock(area, first),
  });
  if (refusedLock !== undefined) {
    return refusedLock;
  }
  let ready: readonly SettingEdit[] = changed;
  const unsettled = await problemsOf(async () => {
    ready = (await area.secrets?.settle(changed, { stored })) ?? changed;
  });
  const alone =
    unsettled.length > 0 ? unsettled : await problemsAfter(area, { edits: ready, stored });
  const problems =
    alone.length > 0
      ? alone
      : await problemsBetween(tx, new Map([[area.name, resultOf(stored, ready)]]));
  return (
    (await refuseInvalid(tx, change, { problems, reason: area.explain(problems) })) ??
    storeNext(tx, area.name, {
      change,
      version,
      write: () => writeStored(tx, area.name, { edits: ready, now, origin: 'set', setBy: actor }),
    })
  );
};

const scopeOf = ({ field, system }: Pick<SettingEdit, 'field' | 'system'>) => ({ field, system });

// What a configuration document names of one area, and that area's section of
// startup configuration.
export type AreaDocument = {
  area: SettingsRules;
  // Finds what is wrong with that part of the document as given.
  check?: CheckGiven;
  document: DocumentParts;
  section: unknown;
  // What the caller may do with a document that deletes history through this area.
  shortening?: Shortening;
};

// What became of one area: its version, and what the document did there.
export type AppliedArea = {
  released: { field: string; system: string | null }[];
  settings: PlannedSetting[];
  version: number;
};

export type DocumentChange =
  | InvalidChange
  | LockedChange
  | WithheldChange
  | {
      areas: Record<SettingsRules['name'], AppliedArea>;
      change: ChangeRecord | null;
      kind: 'stored';
    };

type PlannedArea = {
  area: SettingsRules;
  plan: DocumentPlan;
  // Why what the document names cannot be made ready to store.
  problems: readonly LimitProblem[];
  stored: readonly StoredSetting[];
  version: number;
  withheld: WithheldChange | undefined;
};

const isChanged = ({ plan: { locks, releases, writes } }: PlannedArea) =>
  writes.length + locks.length + releases.length > 0;

// Applies a configuration document of `manager`, all of it or none, in the
// change's transaction `tx`. `parts` has every area, since a document releases
// what its manager held and it leaves out. Each area is held, planned, and
// validated before any is written, and one record tells of them all. It drafts
// from nothing: `planDocument` decides from what is stored now. The local CLI's
// `actor` has no name, so each value it sets keeps the manager's, as a client's
// does.
export const applyDocument = async (
  tx: SQL,
  parts: readonly AreaDocument[],
  { actor, manager, now }: { actor: Actor; manager: string; now: number },
): Promise<DocumentChange> => {
  const planned: PlannedArea[] = [];
  await holdAreas(
    tx,
    parts.map(({ area }) => area.name),
  );
  for (const {
    area,
    check = () => [],
    document,
    section,
    shortening = NOT_PERMITTED,
  } of parts.toSorted((a, b) => (a.area.name < b.area.name ? -1 : 1))) {
    // oxlint-disable-next-line no-await-in-loop -- one transaction, a few areas.
    const { stored, version } = await openArea(tx, area, { now, section });
    let ready = document;
    const given = check(stored);
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const unsettled = await problemsOf(async () => {
      if (area.secrets !== undefined) {
        const { settle } = area.secrets;
        ready = {
          initial: await settle(document.initial, { manager, stored }),
          managed: await settle(document.managed, { manager, stored }),
        };
      }
    });
    const plan = planDocument(ready, { manager, stored, unitOf: area.unitOf });
    planned.push({
      area,
      plan,
      problems: [...given, ...unsettled],
      stored,
      version,
      withheld: withhold(area, { shortening }, { edits: plan.writes, stored }),
    });
  }
  const refusedShortening = planned.find(({ withheld }) => withheld !== undefined)?.withheld;
  if (refusedShortening !== undefined) {
    return refusedShortening;
  }
  const changing = planned.filter(isChanged);
  // What the record says of each area the document changes, or would have.
  const detailOf = (advance: 0 | 1) => ({
    areas: Object.fromEntries(
      changing.map(({ area, plan, stored, version }) => [
        area.name,
        {
          edits: editsDetail(area, plan.writes, stored),
          locked: plan.locks.map(scopeOf),
          released: plan.releases.map(scopeOf),
          version: version + advance,
        },
      ]),
    ),
    manager,
  });
  const change = {
    actor,
    detail: detailOf(0),
    now,
    operation: 'apply_configuration_document' as const,
    target: { id: null, kind: 'configuration_document', name: manager },
  };
  const conflicts = planned.flatMap(({ area, plan }) =>
    plan.conflicts.map((conflict) => ({ conflict, reason: describeLock(area, conflict) })),
  );
  // The detail of a `locked` refusal names the locks in the way, not the ones wanted.
  const conflict = await refuseLocked(tx, change, {
    locked: conflicts.map((each) => each.conflict),
    reason: conflicts.length === 0 ? undefined : unique(conflicts).join(' '),
  });
  if (conflict !== undefined) {
    return conflict;
  }
  // Nothing was wrong with what a document that changes nothing leaves in place.
  const checked = planned.filter((each) => isChanged(each) || each.problems.length > 0);
  const invalid = await Promise.all(
    checked.map(async ({ area, plan, problems: unready, stored }) => {
      const problems =
        unready.length > 0 ? unready : await problemsAfter(area, { edits: plan.writes, stored });
      return { problems, reason: problems.length === 0 ? '' : area.explain(problems) };
    }),
  );
  if (invalid.every(({ problems }) => problems.length === 0)) {
    const problems = await problemsBetween(
      tx,
      new Map(changing.map(({ area, plan, stored }) => [area.name, resultOf(stored, plan.writes)])),
    );
    const tied = changing.find(({ area }) => isTied(area.name));
    if (problems.length > 0 && tied !== undefined) {
      invalid.push({ problems, reason: tied.area.explain(problems) });
    }
  }
  const refusedWhole = await refuseInvalid(tx, change, {
    problems: invalid.flatMap(({ problems }) => problems),
    reason: unique(invalid).join(' '),
  });
  if (refusedWhole !== undefined) {
    return refusedWhole;
  }
  const setBy = { ...actor, name: manager };
  for (const { area, plan, version } of changing) {
    for (const origin of ['initial', 'set'] as const) {
      const edits = plan.writes.filter((each) => each.origin === origin);
      // oxlint-disable-next-line no-await-in-loop -- one transaction, two origins.
      await writeStored(tx, area.name, { edits, now, origin, setBy });
    }
    // oxlint-disable-next-line no-await-in-loop -- one transaction, a few areas.
    await writeLocks(tx, area.name, { manager, settings: plan.locks });
    // oxlint-disable-next-line no-await-in-loop -- as above.
    await writeLocks(tx, area.name, { manager: null, settings: plan.releases });
    // oxlint-disable-next-line no-await-in-loop -- as above.
    await setVersion(tx, area.name, version + 1);
  }
  const appliedTo = (name: SettingsRules['name']): AppliedArea => {
    const found = planned.find(({ area }) => area.name === name);
    return found === undefined
      ? { released: [], settings: [], version: 0 }
      : {
          released: found.plan.releases.map(scopeOf),
          settings: found.plan.settings.map((setting) => ({
            ...setting,
            value: shownValue(found.area, setting),
          })),
          version: found.version + (isChanged(found) ? 1 : 0),
        };
  };
  return {
    areas: {
      conditions: appliedTo('conditions'),
      delivery: appliedTo('delivery'),
      prices: appliedTo('prices'),
      retention: appliedTo('retention'),
    },
    change:
      changing.length === 0 ? null : await recordChange(tx, { ...change, detail: detailOf(1) }),
    kind: 'stored',
  };
};

// Each reason once: several settings can be under one lock.
const unique = (each: readonly { reason: string }[]) => [
  ...new Set(each.map(({ reason }) => reason).filter((reason) => reason !== '')),
];

// The settings of `stored` that one manager's lock on `field` holds.
export const lockedUnder = (
  { unitOf = (field) => field }: SettingsRules,
  stored: readonly StoredSetting[],
  { field, system }: { field: string; system: string | null },
): StoredSetting[] =>
  stored.filter(
    (setting) =>
      setting.manager !== null && setting.system === system && unitOf(setting.field) === field,
  );

// Releases the lock on one setting, which keeps its value and its origin, as the
// area's next version and in the change's transaction `tx`. A version newer than
// `readVersion` refuses it, so it never ends a lock that nobody read. A setting
// that is not locked changes nothing, so `change` is null.
export const releaseSetting = async (
  tx: SQL,
  area: SettingsRules,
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
  const held = lockedUnder(area, await readStored(tx, area.name), { field, system });
  const manager = held[0]?.manager ?? null;
  if (manager === null) {
    return { change: null, kind: 'stored', version };
  }
  return storeNext(tx, area.name, {
    change: {
      actor,
      detail: { field, manager, system },
      now,
      operation: 'release_setting',
      target: { id: null, kind: 'hub_settings', name: area.title },
    },
    version,
    write: () => writeLocks(tx, area.name, { manager: null, settings: held }),
  });
};

// Holds every area until `tx` ends, in the order that a change to several takes them.
export const holdEveryArea = async (tx: SQL): Promise<void> => {
  await tx`SELECT 1 FROM hub_settings_areas ORDER BY area FOR UPDATE`;
};

// Deletes what a purged System set for itself, in the purge's transaction `tx`, which
// holds every area. It is a new version, so the running Hub stops using them and a
// draft that names them is refused.
export const purgeSystemSettings = async (tx: SQL, system: string): Promise<void> => {
  const areas: { area: string; version: number }[] =
    await tx`SELECT area, version FROM hub_settings_areas ORDER BY area`;
  const deleted: { area: string }[] = await tx`
    DELETE FROM hub_settings WHERE system = ${system} RETURNING area
  `;
  for (const { area, version } of areas) {
    if (deleted.some((row) => row.area === area)) {
      // oxlint-disable-next-line no-await-in-loop -- a handful of areas.
      await setVersion(tx, area, version + 1);
    }
  }
};

// How long the running Hub waits for each lock as it takes up a version, so a
// change that waits for it answers in time. The next look tries again.
const LOAD_LOCK_WAIT_MS = 2000;

// The settings of one area as this process uses them. `start` imports the
// startup inputs once and loads the stored settings. `refresh` then takes up a
// newer stored version, whoever stored it, and never fails: the Hub keeps the
// last good settings, warns, and records why. It answers whether the settings in
// use are the newest stored ones. The Hub's status row says which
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
  // What the last inspection warned of.
  let warned: string | null = null;
  // Why this Hub could not start on the area, until it does.
  let unstarted: string | undefined;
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

  type Loaded = { running: RunningSettings; value: Value | undefined; warning?: string };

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
    await area.derive?.(tx, value, settings);
    return { running: { ...running, failure: null, loadedAt: now(), version }, value };
  };

  const take = (loaded: Loaded) => {
    used = loaded.value === undefined ? undefined : { value: loaded.value };
    running = loaded.running;
    recorded = false;
    if (loaded.warning !== undefined) {
      warn(loaded.warning);
    }
  };

  // Says which version this Hub uses, once it does. Another Hub's row stays
  // as it is.
  const record = async () => {
    recorded = await sql.begin(async (tx) => {
      const result = await tx`
        UPDATE hub_status
        SET settings = coalesce(settings, '{}') || ${tx.json({ [area.name]: running })}::jsonb
        WHERE started_at = ${new Date(startedAt)}
      `;
      await area.record?.(tx, used?.value, new Date(startedAt));
      return result.count > 0;
    });
  };

  // Notes what the Hub can make of the settings it uses, which can change while
  // they do not.
  const inspect = async () => {
    const found = used === undefined ? undefined : await area.inspect?.(used.value);
    if (found === undefined) {
      return;
    }
    if (!Bun.deepEquals(running.inUse, found.inUse)) {
      running = { ...running, inUse: found.inUse };
      recorded = false;
    }
    if (found.warning !== null && found.warning !== warned) {
      warn(found.warning);
    }
    warned = found.warning;
  };

  const begin = async () => {
    const { imported, loaded, startupIgnored } = await sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext(${MIGRATION_LOCK}))`;
      await holdAreas(tx, [area.name]);
      const { startup_digest: digested, version } = await holdArea(tx, area.name);
      const isFirst = await importHeld(tx, area, { now: now(), section, version });
      return {
        imported: isFirst,
        loaded: await load(tx),
        startupIgnored: !isFirst && !(await isWithoutChange(area, section, digested)),
      };
    });
    take({ ...loaded, running: { ...loaded.running, startupIgnored } });
    await inspect();
    return { imported, startupIgnored };
  };

  const look = async () => {
    if (unstarted !== undefined) {
      await begin();
      unstarted = undefined;
    }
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
    await inspect();
    if (!recorded) {
      await record();
    }
  };

  return {
    area,
    // The settings in force, for an area that always has some once it started.
    current: (): Value => {
      if (used === undefined) {
        throw new Error(`The ${area.title} are not loaded yet.`);
      }
      return used.value;
    },
    // The settings in force, or why there are none.
    inForce: (): { value: Value } | { why: string } =>
      used ?? {
        why: unstarted ?? running.failure?.reason ?? `The ${area.title} are not loaded yet.`,
      },
    refresh: (): Promise<boolean> =>
      inTurn(async () => {
        try {
          await look();
          failing = false;
          return running.failure === null;
        } catch (error) {
          if (!failing) {
            warn(`Could not check the stored ${area.title}: ${describeError(error)}`);
          }
          failing = true;
          return false;
        }
      }),
    section,
    start: (): Promise<{ imported: boolean; startupIgnored: boolean }> =>
      inTurn(async () => {
        let begun: Awaited<ReturnType<typeof begin>>;
        try {
          begun = await begin();
        } catch (error) {
          // For a caller that carries on: the next look tries again.
          unstarted = describeError(error);
          throw error;
        }
        // Only the record of it can wait for the next look.
        await record().catch((error: unknown) => {
          warn(`Could not record the ${area.title} in use: ${describeError(error)}`);
        });
        return begun;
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

// Whether `section` sets nothing, or what the area imported, or can no longer be
// compared. One that is not valid is none of these.
const isWithoutChange = async (
  area: SettingsRules,
  section: unknown,
  imported: string | null,
): Promise<boolean> => {
  let values: SettingEdit[];
  try {
    values = area.startup(section);
  } catch {
    return false;
  }
  if (values.length === 0) {
    return true;
  }
  if (area.secrets === undefined) {
    return digestOf(values) === imported;
  }
  return imported === null ? false : ((await area.secrets.digest.isOf(values, imported)) ?? true);
};

// Refuses to start on a section that is not valid while the area still has to
// import it. Later it has no effect, so nothing is checked.
export const checkStartupSection = async (
  sql: SQL,
  area: SettingsRules,
  section: unknown,
): Promise<void> => {
  const [row]: { version: number }[] = await sql`
    SELECT version FROM hub_settings_areas WHERE area = ${area.name}
  `;
  if (row?.version === 0) {
    const values = area.startup(section);
    if (area.secrets === undefined) {
      area.read(values);
      await checkImportTied(sql, area, values);
    }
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
