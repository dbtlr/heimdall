import { describe, expect, test } from 'bun:test';

import {
  changesSince,
  draftEdits,
  limitConflicts,
  limitReach,
  limitsView,
  typedNumber,
  withEdits,
  workingValue,
} from './limit-config.ts';
import { limitKindOf } from './limit-kinds.ts';
import { FLEET_ALERT, pageOf, PHONE, SERVER_WARNING } from './limit-testing.ts';

const view = limitsView(pageOf([FLEET_ALERT, SERVER_WARNING]));
const alertAt = (value: number) => ({ field: 'disk.alert', system: null, value });

describe('a draft', () => {
  test('is the text that differs from what is stored; empty clears and other text is unreadable', () => {
    expect(
      draftEdits(view, {
        ' disk.alert': '88',
        ' disk.note': '70',
        ' disk.warning': 'eighty',
        'server-1 disk.note': '70',
        'server-2 disk.alert': '',
        'server-2 disk.warning': '',
      }),
    ).toEqual({
      edits: [
        alertAt(88),
        // A System can hold the value it would inherit.
        { field: 'disk.note', system: 'server-1', value: 70 },
        { field: 'disk.warning', system: 'server-2', value: null },
      ],
      unreadable: [' disk.warning'],
    });
  });

  test.each([
    ['72.5', 72.5],
    [' 88 ', 88],
    ['', null],
    ['-4', undefined],
    ['1e3', undefined],
    ['8 8', undefined],
  ])('reads %p as %p', (text, value) => {
    expect(typedNumber(text)).toBe(value);
  });
});

test('a fleet alert of 88% conflicts with the 84% that server-2 sets, and with nothing at 90%', () => {
  expect(limitConflicts('disk', withEdits(view.stored, [alertAt(88)]))).toMatchObject([
    {
      gap: 4,
      lower: { field: 'disk.warning', value: 84 },
      margin: 5,
      system: 'server-2',
      upper: { field: 'disk.alert', value: 88 },
    },
  ]);
  expect(limitConflicts('disk', withEdits(view.stored, [alertAt(90)]))).toEqual([]);
});

test('a value suggested for either side of a conflict works by itself', () => {
  const config = withEdits(view.stored, [alertAt(88)]);
  expect(workingValue('disk', config, { field: 'disk.warning', system: 'server-2' })).toBe(82);
  expect(workingValue('disk', config, { field: 'disk.alert', system: null })).toBe(90);
  // No alert leaves room above a warning of 95%.
  const full = withEdits(view.stored, [{ field: 'disk.warning', system: 'server-2', value: 95 }]);
  expect(workingValue('disk', full, { field: 'disk.alert', system: null })).toBeUndefined();
});

test.each([
  ['cpu.warningMinutes', 480, { 'cpu.warningMinutes': 240, 'cpu.warningWindowMinutes': 480 }],
  ['clock.warning', 600, { 'clock.alert': 606, 'clock.warning': 294 }],
  // Both gaps above it, and not only the note level, bound the margin.
  ['disk.hysteresis', 80, { 'disk.hysteresis': 9, 'disk.note': undefined }],
])(
  '%s at %p is answered with values from the boundary of the other limit',
  (field, value, works) => {
    const kind = limitKindOf(field.split('.')[0])!.key;
    const config = withEdits(limitsView(pageOf([])).stored, [{ field, system: null, value }]);
    for (const [name, expected] of Object.entries(works)) {
      expect(workingValue(kind, config, { field: name, system: null })).toBe(expected);
    }
  },
);

test('the reach of a fleet draft counts paired Systems that inherit it, whatever else they set', () => {
  const { paired } = view;
  expect(limitReach('disk', view.stored, { fields: ['disk.alert'], paired })).toEqual({
    all: 3,
    more: 1,
  });
  expect(limitReach('disk', view.stored, { fields: ['disk.warning'], paired })).toEqual({
    all: 3,
    more: 0,
  });
});

test('what somebody else set or cleared since a draft began is named, by kind', () => {
  const now = limitsView(
    pageOf(
      [
        FLEET_ALERT,
        { field: 'disk.note', setAt: '2026-12-22T14:31:00.000Z', setBy: PHONE, value: 60 },
        { field: 'cpu.percent', value: 80 },
      ],
      {
        cleared: [
          {
            field: 'disk.warning',
            setAt: '2026-12-22T14:20:00.000Z',
            setBy: PHONE,
            system: 'server-2',
          },
        ],
      },
    ),
  );
  expect(changesSince('disk', now, view.stored.own)).toEqual([
    { at: '2026-12-22T14:31:00.000Z', by: PHONE, field: 'disk.note', system: null, was: undefined },
    {
      at: '2026-12-22T14:20:00.000Z',
      by: PHONE,
      field: 'disk.warning',
      system: 'server-2',
      was: 84,
    },
  ]);
  expect(changesSince('memory', now, view.stored.own)).toEqual([]);
});
