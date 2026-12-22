import { expect, test } from 'bun:test';

import { planDocument } from './document-plan.ts';
import type { SettingEdit, StoredSetting } from './stored-settings.ts';

const FLEET_1 = { id: '1', kind: 'client' as const, name: 'fleet-1' };
const OTHER = { id: '2', kind: 'client' as const, name: 'other' };
const DESK = { id: '1', kind: 'device' as const, name: 'Desk Firefox' };

const value = (field: string, set: number, system: string | null = null): SettingEdit => ({
  field,
  system,
  value: set,
});

const ALERT_90 = value('disk.alert', 90);

// What is stored for the fleet's disk alert unless `change` says otherwise: an
// operator's edit.
const stored = (change: Partial<StoredSetting> = {}): StoredSetting => ({
  ...value('disk.alert', 92),
  manager: null,
  origin: 'set',
  setAt: new Date(0),
  setBy: DESK,
  ...change,
});

const initialOf = (setBy: StoredSetting['setBy'], set = 90) =>
  stored({ origin: 'initial', setBy, value: set });

const plan = (
  parts: { initial?: SettingEdit[]; managed?: SettingEdit[] },
  held: StoredSetting[] = [],
) => planDocument({ initial: [], managed: [], ...parts }, { manager: 'fleet-1', stored: held });

test('an initial value applies where nothing was ever stored, and locks nothing', () => {
  expect(plan({ initial: [ALERT_90] })).toEqual({
    conflicts: [],
    locks: [],
    releases: [],
    settings: [{ ...ALERT_90, changed: true, left: null, manager: null, origin: 'initial' }],
    writes: [{ ...ALERT_90, origin: 'initial' }],
  });
});

test("an initial value follows the same manager's next document until somebody edits it", () => {
  const next = value('disk.alert', 91);
  expect(plan({ initial: [next] }, [initialOf(FLEET_1)]).writes).toEqual([
    { ...next, origin: 'initial' },
  ]);
  // The local CLI under the same name is the same manager, and a client's name
  // is compared without case.
  const byCli = { id: null, kind: 'cli' as const, name: 'Fleet-1' };
  expect(plan({ initial: [next] }, [initialOf(byCli)]).writes).toHaveLength(1);
});

test.each([
  ['edited', stored(), 92],
  ['cleared', stored({ value: null }), null],
  ['imported', stored({ origin: 'imported', setBy: null }), 92],
  ['other_manager', initialOf(OTHER, 92), 92],
  ['locked', stored({ manager: 'other' }), 92],
  // Locked at the value it already had, so its origin is still this manager's.
  ['locked', { ...initialOf(FLEET_1, 92), manager: 'other' }, 92],
  ['equal', stored({ value: 90 }), 90],
] as const)('an initial value leaves a stored one that is %s', (left, held, kept) => {
  const { settings, writes } = plan({ initial: [ALERT_90] }, [held]);
  expect(writes).toEqual([]);
  expect(settings).toMatchObject([{ changed: false, left, manager: held.manager, value: kept }]);
});

test.each([
  ['an edit', stored()],
  ['a cleared value', stored({ value: null })],
  ["another manager's initial value", initialOf(OTHER, 92)],
  ['nothing', undefined],
])('a managed value replaces %s and locks it', (_, held) => {
  const { locks, settings, writes } = plan(
    { managed: [ALERT_90] },
    held === undefined ? [] : [held],
  );
  expect(writes).toEqual([{ ...ALERT_90, origin: 'set' }]);
  expect(locks).toMatchObject([ALERT_90]);
  expect(settings).toMatchObject([
    { changed: true, left: null, manager: 'fleet-1', origin: 'set', value: 90 },
  ]);
});

test('managing the value already stored locks it and keeps its origin', () => {
  const { locks, settings, writes } = plan({ managed: [ALERT_90] }, [
    stored({ origin: 'imported', setBy: null, value: 90 }),
  ]);
  expect(writes).toEqual([]);
  expect(locks).toHaveLength(1);
  expect(settings).toMatchObject([{ changed: true, left: null, origin: 'imported' }]);
});

test('a setting the manager holds and lists again unchanged is left as it is', () => {
  const held = stored({ manager: 'fleet-1', value: 90 });
  expect(plan({ managed: [ALERT_90] }, [held])).toMatchObject({
    locks: [],
    releases: [],
    settings: [{ changed: false, left: 'equal', manager: 'fleet-1' }],
    writes: [],
  });
});

test('a setting the manager held and leaves out is released, and a lock of another manager is not', () => {
  const held = stored({ manager: 'fleet-1' });
  const others = stored({ field: 'disk.note', manager: 'other' });
  const { releases, writes } = plan({ managed: [] }, [held, others]);
  expect(releases).toEqual([held]);
  expect(writes).toEqual([]);
});

test('a setting moved from the managed part to the initial part is released and keeps its value', () => {
  const held = stored({ manager: 'fleet-1', setBy: FLEET_1 });
  const { releases, settings, writes } = plan({ initial: [ALERT_90] }, [held]);
  expect(releases).toEqual([held]);
  expect(writes).toEqual([]);
  expect(settings).toMatchObject([{ changed: false, left: 'edited', manager: null, value: 92 }]);
});

test('managing a setting that another manager holds is a conflict that names the holder', () => {
  const held = stored({ manager: 'other', value: 90 });
  expect(plan({ managed: [ALERT_90] }, [held]).conflicts).toEqual([
    { field: 'disk.alert', manager: 'other', system: null },
  ]);
});

test('a lock covers one scope, so a System’s own value is another setting', () => {
  const own = value('disk.alert', 95, 'server-1');
  const { conflicts, writes } = plan({ managed: [own] }, [stored({ manager: 'other' })]);
  expect(conflicts).toEqual([]);
  expect(writes).toEqual([{ ...own, origin: 'set' }]);
});

const unitOf = (field: string) => field.split('.')[0] ?? field;

test('settings under one lock start together, or an edit to any of them leaves them all', () => {
  const parts = { initial: [value('disk.alert', 90), value('disk.note', 60)], managed: [] };
  const planned = (held: StoredSetting[]) =>
    planDocument(parts, { manager: 'fleet-1', stored: held, unitOf });

  expect(planned([]).writes).toHaveLength(2);
  const edited = planned([stored()]);
  expect(edited.writes).toEqual([]);
  expect(edited.settings.map(({ left }) => left)).toEqual(['edited', 'edited']);
});
