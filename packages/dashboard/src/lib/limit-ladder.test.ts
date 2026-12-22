import { expect, test } from 'bun:test';

import { limitConflicts, limitsView, withEdits } from './limit-config.ts';
import { labelPlaces, ladderLane, ladderScale } from './limit-ladder.ts';
import { FLEET_ALERT, pageOf, SERVER_WARNING } from './limit-testing.ts';

test('a lane marks a draft beside the active value, and the pair in conflict', () => {
  const { active, stored } = limitsView(pageOf([FLEET_ALERT, SERVER_WARNING]));
  const next = withEdits(stored, [{ field: 'disk.alert', system: null, value: 88 }]);
  const conflicts = limitConflicts('disk', next);
  expect(ladderLane('disk', 'server-2', { active, conflicts, next })).toMatchObject({
    conflict: { from: 84, text: '4 points apart, needs more than 5', to: 88 },
    marks: [
      { active: undefined, isConflicting: false, level: 'note', value: 70 },
      { active: undefined, isConflicting: true, isDraft: false, recovery: 79, value: 84 },
      { active: 92, isConflicting: true, isDraft: true, recovery: 83, value: 88 },
    ],
  });
});

test('a note no higher than the recovery margin is named in its lane, and marked', () => {
  const { active, stored } = limitsView(pageOf([]));
  const next = withEdits(stored, [{ field: 'clock.note', system: null, value: 5 }]);
  const conflicts = limitConflicts('clock', next);
  expect(ladderLane('clock', null, { active, conflicts, next })).toMatchObject({
    conflict: undefined,
    marginConflict: 'The recovery margin must be less than the note level',
    marks: [{ isConflicting: true, value: 5 }, { isConflicting: false }, { isConflicting: false }],
  });
});

test.each([
  [[30, 120, 300], 400, ['0 s', '100', '200', '300', '400 s']],
  [[1, 2, 3], 4, ['0 s', '1', '2', '3', '4 s']],
  [[0.2, 0.5, 0.9], 1, ['0 s', '0.5', '1 s']],
])('seconds up to %p run to %p on round ticks', (values, to, labels) => {
  const scale = ladderScale('clock', values);
  expect(scale.to).toBe(to);
  expect(scale.ticks.map(({ label }) => label)).toEqual(labels);
});

test('figures close together spread until none covers the next, in order and on the track', () => {
  const marks = [88, 90.5, 93].map((at) => ({ at, text: String(at) }));
  const places = labelPlaces(marks, 250);
  const half = marks.map(({ text }) => ((27 + text.length * 7.5) / 2 / 250) * 100);
  expect(places[1]! - places[0]!).toBeGreaterThanOrEqual(half[0]! + half[1]! - 0.001);
  expect(places[2]! - places[1]!).toBeGreaterThanOrEqual(half[1]! + half[2]! - 0.001);
  expect(places[2]! + half[2]!).toBeLessThanOrEqual(102.001);
  expect(labelPlaces([{ at: 40, text: '40' }], 250)).toEqual([40]);
});
