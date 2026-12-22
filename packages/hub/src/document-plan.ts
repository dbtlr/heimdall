import type { DocumentSetting, LockedSetting } from '@heimdall/schema';

import type { SettingEdit, StoredSetting } from './stored-settings.ts';

// What a configuration document changes, given what is stored
// (docs/architecture.md, "What a provisioner can set"). Nothing here reads or
// writes: `applyDocument` in stored-settings.ts does.

// The settings each part of a document names.
export type DocumentParts = {
  initial: readonly SettingEdit[];
  managed: readonly SettingEdit[];
};

export const keyOf = ({ field, system }: Pick<SettingEdit, 'field' | 'system'>) =>
  `${system ?? ''} ${field}`;

// Two names of one manager. Clients hold their names without regard to case, so
// a manager does too.
export const isSameManager = (name: string | null | undefined, manager: string) =>
  name?.toLowerCase() === manager.toLowerCase();

// What becomes of a setting, whose value is of its area's kind.
export type PlannedSetting = Omit<DocumentSetting, 'value'> & { value: unknown };

// The setting that a lock on `field` covers. Most fields are their own, and one
// lock can cover several.
export type UnitOf = (field: string) => string;

export type DocumentPlan = {
  // What another manager holds, which refuses the whole document.
  conflicts: LockedSetting[];
  // What the manager locks now and did not before.
  locks: SettingEdit[];
  // What the manager held and the document leaves out.
  releases: StoredSetting[];
  // What becomes of each setting the document names, in its order.
  settings: PlannedSetting[];
  writes: (SettingEdit & { origin: 'initial' | 'set' })[];
};

export const planDocument = (
  { initial, managed }: DocumentParts,
  {
    manager,
    stored,
    unitOf = (field) => field,
  }: { manager: string; stored: readonly StoredSetting[]; unitOf?: UnitOf | undefined },
): DocumentPlan => {
  const held = new Map(stored.map((setting) => [keyOf(setting), setting]));
  const wanted = new Set(managed.map(keyOf));

  // Why an initial value of `edit` leaves `now` as it is, or null when it applies.
  const reasonToLeave = (edit: SettingEdit, now: StoredSetting | undefined) => {
    if (now === undefined) {
      return null;
    }
    if (Bun.deepEquals(now.value, edit.value)) {
      return 'equal';
    }
    if (now.manager !== null && !isSameManager(now.manager, manager)) {
      return 'locked';
    }
    if (now.origin === 'initial') {
      return isSameManager(now.setBy?.name, manager) ? null : 'other_manager';
    }
    if (now.origin === 'imported') {
      return 'imported';
    }
    return now.value === null ? 'cleared' : 'edited';
  };

  // Settings under one lock start together or not at all: a document never fills
  // in beside what somebody chose for the others.
  const leftOfUnit = new Map<string, NonNullable<PlannedSetting['left']>>();
  for (const edit of initial) {
    const left = reasonToLeave(edit, held.get(keyOf(edit)));
    if (left !== null && left !== 'equal') {
      leftOfUnit.set(keyOf({ field: unitOf(edit.field), system: edit.system }), left);
    }
  }

  const startAt = (edit: SettingEdit): PlannedSetting => {
    const now = held.get(keyOf(edit));
    const left =
      reasonToLeave(edit, now) ??
      leftOfUnit.get(keyOf({ field: unitOf(edit.field), system: edit.system })) ??
      null;
    return {
      changed: left === null,
      field: edit.field,
      left,
      // One that this manager held is released, since its managed part omits it.
      manager: isSameManager(now?.manager, manager) ? null : (now?.manager ?? null),
      origin: left === null ? 'initial' : (now?.origin ?? 'initial'),
      system: edit.system,
      value: left === null ? edit.value : (now?.value ?? null),
    };
  };

  const manage = (edit: SettingEdit): PlannedSetting => {
    const now = held.get(keyOf(edit));
    const isEqual = now !== undefined && Bun.deepEquals(now.value, edit.value);
    const isLocked = isSameManager(now?.manager, manager);
    return {
      changed: !isEqual || !isLocked,
      field: edit.field,
      left: isEqual && isLocked ? 'equal' : null,
      manager: now?.manager ?? manager,
      origin: isEqual ? now.origin : 'set',
      system: edit.system,
      value: edit.value,
    };
  };

  const isStored = ({ value, ...edit }: SettingEdit) => {
    const now = held.get(keyOf(edit));
    return now !== undefined && Bun.deepEquals(now.value, value);
  };
  const started = initial.map(startAt);
  return {
    conflicts: managed.flatMap(({ field, system }) => {
      const holder = held.get(keyOf({ field, system }))?.manager ?? null;
      return holder === null || isSameManager(holder, manager)
        ? []
        : [{ field, manager: holder, system }];
    }),
    locks: managed.filter((edit) => !isSameManager(held.get(keyOf(edit))?.manager, manager)),
    releases: stored.filter(
      (setting) => isSameManager(setting.manager, manager) && !wanted.has(keyOf(setting)),
    ),
    settings: [...started, ...managed.map(manage)],
    writes: [
      ...initial
        .filter((_, index) => started[index]?.changed === true)
        .map(({ field, system, value }) => ({ field, origin: 'initial' as const, system, value })),
      ...managed
        .filter((edit) => !isStored(edit))
        .map(({ field, system, value }) => ({ field, origin: 'set' as const, system, value })),
    ],
  };
};
