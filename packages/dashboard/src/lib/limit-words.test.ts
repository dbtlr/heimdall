import { describe, expect, test } from 'bun:test';

import { limitConflicts, limitKey, limitsView, withEdits } from './limit-config.ts';
import type { LimitEdit } from './limit-config.ts';
import { limitKindOf } from './limit-kinds.ts';
import { FLEET_ALERT, pageOf, SERVER_WARNING } from './limit-testing.ts';
import {
  appliedText,
  applyLabel,
  conflictText,
  reachText,
  refusalMarks,
  refusalText,
} from './limit-words.ts';

const DISK = limitKindOf('disk')!;
const view = limitsView(pageOf([FLEET_ALERT, SERVER_WARNING]));
const fleet = (field: string, value: number | null): LimitEdit => ({ field, system: null, value });
const refused = (kind: 'clock' | 'cpu' | 'disk', edits: LimitEdit[], from = view) => {
  const config = withEdits(from.stored, edits);
  const drafted = new Set(edits.map(({ field, system }) => limitKey(system, field)));
  return { config, drafted, problems: limitConflicts(kind, config), view: from };
};
const said = (...args: Parameters<typeof refused>) => {
  const { problems, ...at } = refused(...args);
  return refusalText(args[0], problems, at);
};
const BUILTIN_ONLY = limitsView(pageOf([]));
const onServer = (field: string, value: number): LimitEdit => ({
  field,
  system: 'server-2',
  value,
});

describe('a refusal', () => {
  test('of the fleet default names it, both values, the drafted one first, and one that works', () => {
    expect(said('disk', [fleet('disk.warning', 87)], BUILTIN_ONLY)).toBe(
      'The fleet default warning of 87% is 3 points below its alert of 90%. The gap must be more than the 5-point recovery margin. Try a warning of 84% or less.',
    );
  });

  test('of a System names it and both limits, and suggests a value for each side', () => {
    expect(said('disk', [fleet('disk.alert', 88)])).toBe(
      'On server-2, the alert of 88% is 4 points above its own warning of 84%. The gap must be more than the 5-point recovery margin. Try a warning of 82% or less on server-2, or a fleet alert of 90% or more.',
    );
  });

  test('marks both sides where each is held, or where the System inherits one that is not shown', () => {
    const { config, problems } = refused('disk', [fleet('disk.alert', 88)]);
    expect([...refusalMarks(problems, config, () => true)]).toEqual([
      [' disk.alert', 'Too close to server-2’s warning'],
      ['server-2 disk.warning', 'Too close to the fleet alert'],
    ]);
    expect([...refusalMarks(problems, config, (scope) => scope !== null)]).toEqual([
      ['server-2 disk.alert', 'Too close to warning'],
      ['server-2 disk.warning', 'Too close to alert'],
    ]);
  });

  test('of several Systems at once names them, and offers no locked limit as the fix', () => {
    const many = limitsView(
      pageOf([
        { ...FLEET_ALERT, manager: 'provisioner' },
        ...['a-1', 'b-1', 'c-1', 'd-1'].map((system) => ({
          field: 'disk.warning',
          system,
          value: 84,
        })),
      ]),
    );
    const text = said('disk', [fleet('disk.alert', 88)], many);
    expect(text).toStartWith('On a-1, b-1 and 2 more Systems, alert is too close to warning.');
    expect(text).not.toContain('fleet');
  });

  test('of clock levels names the recovery margin with its unit', () => {
    expect(said('clock', [fleet('clock.warning', 298)])).toContain(
      'The gap must be more than the 5-second recovery margin.',
    );
  });

  test('of levels in the wrong order says so', () => {
    expect(said('disk', [fleet('disk.warning', 95)], BUILTIN_ONLY)).toStartWith(
      'The fleet default warning of 95% is 5 points above its alert of 90%. A warning must be more than the 5-point recovery margin below an alert.',
    );
  });

  test('of times says which does not fit', () => {
    const { problems } = refused('cpu', [fleet('cpu.warningMinutes', 300)]);
    expect(said('cpu', [fleet('cpu.warningMinutes', 300)])).toStartWith(
      'The fleet default warning time of 300 min is longer than its warning window of 240 min.',
    );
    expect(conflictText(problems[0]!)).toBe(
      'The warning time, 300 min, is longer than the warning window, 240 min.',
    );
  });

  test('of times calls a window its own only where the System sets the window', () => {
    expect(said('cpu', [onServer('cpu.warningMinutes', 300)])).toStartWith(
      'On server-2, the warning time of 300 min is longer than the warning window of 240 min.',
    );
    expect(said('cpu', [onServer('cpu.warningWindowMinutes', 100)])).toStartWith(
      'On server-2, the warning time of 120 min is longer than its own warning window of 100 min.',
    );
  });

  test('of a window that outlasts raw Vitals says how long they must stay, and marks the window', () => {
    const at = refused('cpu', [fleet('cpu.warningWindowMinutes', 18_720)]);
    const problems = [
      {
        kind: 'window' as const,
        leastDays: 14,
        limit: 'cpu.warningWindowMinutes',
        minutes: 18_720,
        system: null,
      },
    ];
    expect(refusalText('cpu', problems, at)).toBe(
      'The fleet CPU warning window of 18,720 min needs raw Vitals kept for 14 days or more. The Hub judges a window from raw Vitals, which must stay a day longer. Shorten the window, or first keep raw Vitals for longer under Retention and storage.',
    );
    expect([...refusalMarks(problems, at.config, () => true)]).toEqual([
      [' cpu.warningWindowMinutes', 'Needs raw Vitals kept for 14 days'],
    ]);
  });
});

const reach = (...edits: LimitEdit[]) =>
  reachText(DISK, { config: withEdits(view.stored, edits), edits, paired: view.paired });
test('a fleet draft says how many Systems it reaches, and which keep a value of their own', () => {
  expect(reach(fleet('disk.warning', 75))).toBe(
    'Reaches three Systems. server-2 keeps its own warning.',
  );
  expect(reach(fleet('disk.alert', 88))).toBe('Reaches every System.');
  expect(reach(fleet('disk.alert', 88), fleet('disk.warning', 75))).toBe(
    'Reaches every System. server-2 keeps its own warning.',
  );
});

test('the button and the outcome name what a draft does', () => {
  const label = (edits: LimitEdit[], shown: string | null = null) =>
    applyLabel(DISK, { edits, noun: 'disk limits', shown, view });
  const both = [fleet('disk.alert', 88), { field: 'disk.warning', system: 'server-2', value: 82 }];
  const reset = [{ field: 'disk.warning', system: 'server-2', value: null }];
  expect(label(both)).toBe('Apply disk limits');
  expect(label(both.slice(1), 'server-2')).toBe('Apply server-2’s disk limits');
  expect(label(both, 'server-2')).toBe('Apply disk limits');
  expect(label(reset)).toBe('Reset server-2 to inherit');
  expect(appliedText(DISK, view, both)).toBe(
    'Fleet disk alert is now 88% and server-2’s disk warning is now 82%.',
  );
  expect(appliedText(DISK, view, reset)).toBe('server-2 inherits every disk limit.');
});
