import { describe, expect, test } from 'bun:test';

import { limitConflicts, limitsView, withEdits } from './limit-config.ts';
import type { LimitEdit } from './limit-config.ts';
import { limitKindOf } from './limit-kinds.ts';
import { FLEET_ALERT, pageOf, SERVER_WARNING } from './limit-testing.ts';
import {
  appliedText,
  applyLabel,
  conflictText,
  reachText,
  refusalExplanation,
  refusalHeadline,
  refusalMarks,
} from './limit-words.ts';

const DISK = limitKindOf('disk')!;
const view = limitsView(pageOf([FLEET_ALERT, SERVER_WARNING]));
const fleet = (field: string, value: number | null): LimitEdit => ({ field, system: null, value });
const refused = (kind: 'clock' | 'cpu' | 'disk', edits: LimitEdit[], from = view) => {
  const config = withEdits(from.stored, edits);
  return { config, problems: limitConflicts(kind, config), view: from };
};
// What is said of server-2 once it sets one CPU time of its own.
const ownTimeHeadline = (field: string, value: number) => {
  const { config, problems } = refused('cpu', [{ field, system: 'server-2', value }]);
  return refusalHeadline(problems, config);
};

describe('a refusal', () => {
  test('names the System and both limits, and suggests a value for each that works', () => {
    const { config, problems } = refused('disk', [fleet('disk.alert', 88)]);
    expect(refusalHeadline(problems, config)).toBe(
      'On server-2, alert 88% is only 4 points above its own warning of 84%.',
    );
    expect(refusalExplanation('disk', problems, { config, view })).toBe(
      'Levels must be more than the 5-point recovery margin apart. Nothing in this change took effect, and your draft is kept. Set server-2’s warning to 82%, or set the fleet alert to 90%.',
    );
  });

  test('marks both sides where each is held, or where the System inherits one that is not shown', () => {
    const { config, problems } = refused('disk', [fleet('disk.alert', 88)]);
    expect([...refusalMarks(problems, config, () => true)]).toEqual([
      [' disk.alert', '4 points above server-2’s warning'],
      ['server-2 disk.warning', '4 points below the alert'],
    ]);
    expect([...refusalMarks(problems, config, (scope) => scope !== null).keys()]).toEqual([
      'server-2 disk.alert',
      'server-2 disk.warning',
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
    const { config, problems } = refused('disk', [fleet('disk.alert', 88)], many);
    expect(refusalHeadline(problems, config)).toBe(
      'On a-1, b-1 and 2 more Systems, alert is too close to warning.',
    );
    expect(refusalExplanation('disk', problems, { config, view: many })).not.toContain('fleet');
  });

  test('of clock levels names the recovery margin with its unit', () => {
    const { config, problems } = refused('clock', [fleet('clock.warning', 298)]);
    expect(refusalExplanation('clock', problems, { config, view })).toContain(
      'Levels must be more than the 5-second recovery margin apart.',
    );
  });

  test('of times says which does not fit', () => {
    const { config, problems } = refused('cpu', [fleet('cpu.warningMinutes', 300)]);
    expect(refusalHeadline(problems, config)).toBe(
      'The fleet warning time 300 min is longer than its warning window of 240 min.',
    );
    expect(conflictText(problems[0]!)).toBe(
      'The warning time, 300 min, is longer than the warning window, 240 min.',
    );
  });

  test('of times calls a window its own only where the System sets the window', () => {
    expect(ownTimeHeadline('cpu.warningMinutes', 300)).toBe(
      'On server-2, warning time 300 min is longer than the warning window of 240 min.',
    );
    expect(ownTimeHeadline('cpu.warningWindowMinutes', 100)).toBe(
      'On server-2, warning time 120 min is longer than its own warning window of 100 min.',
    );
  });

  test('of a window that outlasts raw Vitals says how long they must stay, and marks the window', () => {
    const { config } = refused('cpu', [fleet('cpu.warningWindowMinutes', 18_720)]);
    const problems = [
      {
        kind: 'window' as const,
        leastDays: 14,
        limit: 'cpu.warningWindowMinutes',
        minutes: 18_720,
        system: null,
      },
    ];
    expect(refusalHeadline(problems, config)).toBe(
      'The fleet CPU warning window of 18,720 min needs raw Vitals kept for 14 days or more.',
    );
    expect(refusalExplanation('cpu', problems, { config, view })).toBe(
      'The Hub judges a window from raw Vitals, which must stay a day longer. Nothing in this change took effect, and your draft is kept. Shorten the window, or first keep raw Vitals for longer under Retention and storage.',
    );
    expect([...refusalMarks(problems, config, () => true)]).toEqual([
      [' cpu.warningWindowMinutes', 'Needs raw Vitals kept for 14 days'],
    ]);
  });
});

test('a fleet draft says how many Systems it reaches, by value', () => {
  const edits = [fleet('disk.alert', 88), fleet('disk.warning', 75)];
  expect(
    reachText('disk', { config: withEdits(view.stored, edits), edits, paired: view.paired }),
  ).toBe('3 Systems inherit every limit, 1 more would inherit alert 88%');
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
    'Fleet disk alert is 88% and server-2’s disk warning is 82%.',
  );
  expect(appliedText(DISK, view, reset)).toBe('server-2 inherits every disk limit.');
});
