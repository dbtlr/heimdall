import { expect, test } from 'bun:test';

import type { ConditionLevel } from '@heimdall/schema';

import type { Attention } from './attention-types.ts';
import { fleetHealthOf } from './fleet-health.ts';
import type { FleetGlance, SystemGlance } from './fleet-overview-types.ts';

const NOW = Date.UTC(2026, 9, 6, 12, 0, 0);
const MINUTE = 60_000;

const iso = (ms: number) => new Date(ms).toISOString();

const lane = (name: string): SystemGlance => ({
  lastSeenAt: NOW,
  latest: undefined,
  name,
  silencedUntil: undefined,
  sleeps: false,
  status: 'up',
});

// An open Condition on `system`, raised `minutesAgo` before NOW.
const condition = (
  system: string,
  id: number,
  level: ConditionLevel,
  minutesAgo: number,
): Attention => ({
  checkedAt: NOW,
  conditionId: String(id),
  evidence: 'current',
  firstDetected: NOW - minutesAgo * MINUTE,
  kind: 'reports_rejected',
  level,
  reason: 'The Report was not valid.',
  subject: '',
  system,
  unpaired: false,
});

const glance = (lanes: SystemGlance[], attention: Attention[] = []): FleetGlance => ({
  attention,
  deliveryFailingSince: undefined,
  lanes,
  now: NOW,
  unpairedCount: 0,
  unpairedLanes: [],
});

const answerOf = (...input: Parameters<typeof fleetHealthOf>) => {
  const answer = fleetHealthOf(...input);
  if (answer === undefined) {
    throw new Error('no answer');
  }
  return answer;
};

test('an answer keeps 100 Systems, the worst first, and counts the one it dropped', () => {
  const names = Array.from({ length: 101 }, (_, i) => `server-${String(i).padStart(3, '0')}`);

  const answer = answerOf(
    glance(names.map(lane), [
      condition('server-100', 1, 'warning', 5),
      condition('server-050', 2, 'alert', 1),
      condition('server-001', 3, 'note', 9),
    ]),
  );

  expect(answer.systems).toHaveLength(100);
  expect(answer.systems.slice(0, 4).map(({ system }) => system)).toEqual([
    'server-050',
    'server-100',
    'server-001',
    'server-000',
  ]);
  expect(answer.systems.map(({ system }) => system)).not.toContain('server-099');
  expect(answer.omitted).toEqual({ conditions: 0, evidenceGaps: 0, systems: 1 });
});

test('an answer keeps 200 Conditions, alerts first then the newest, while each count stays complete', () => {
  const notes = Array.from({ length: 150 }, (_, i) => condition('server-1', i, 'note', i));
  const warnings = Array.from({ length: 60 }, (_, i) =>
    condition('server-2', 200 + i, 'warning', 500 + i),
  );
  const alert = condition('server-2', 999, 'alert', 900);

  const answer = answerOf(
    glance([lane('server-1'), lane('server-2')], [...notes, ...warnings, alert]),
  );

  const [second, first] = answer.systems;
  expect(second?.system).toBe('server-2');
  expect(second?.open).toEqual({ alert: 1, note: 0, warning: 60 });
  expect(second?.conditions.map(({ level }) => level)).toEqual([
    'alert',
    ...Array.from({ length: 60 }, (): ConditionLevel => 'warning'),
  ]);
  expect(first?.open).toEqual({ alert: 0, note: 150, warning: 0 });
  expect(first?.conditions.map(({ id }) => id)).toEqual(
    Array.from({ length: 139 }, (_, i) => String(i)),
  );
  expect(answer.omitted).toEqual({ conditions: 11, evidenceGaps: 0, systems: 0 });
});

test('what the dashboard found missing is listed apart from Conditions, without a level', () => {
  const place = { system: 'server-1', unpaired: false };

  const answer = answerOf(
    glance(
      [lane('server-1')],
      [
        {
          ...place,
          checkedAt: NOW - 3 * 60 * MINUTE,
          evidence: 'old',
          firstDetected: NOW - 60 * MINUTE,
          kind: 'checks_missing',
          set: 'runs',
          subject: '',
        },
        {
          ...place,
          checkedAt: NOW,
          evidence: 'unknown',
          firstDetected: NOW - 5 * MINUTE,
          kind: 'file_unreadable',
          record: 'dotfiles',
          sha256: undefined,
          subject: '/home/someone/.zshrc',
        },
      ],
    ),
  );

  expect(answer.systems).toMatchObject([
    {
      conditions: [],
      evidenceGaps: [
        {
          evidence: 'unknown',
          evidenceAt: iso(NOW),
          kind: 'file_unreadable',
          since: iso(NOW - 5 * MINUTE),
          subject: '/home/someone/.zshrc',
        },
        {
          evidence: 'old',
          evidenceAt: iso(NOW - 3 * 60 * MINUTE),
          kind: 'checks_missing',
          since: iso(NOW - 60 * MINUTE),
          subject: 'runs',
        },
      ],
      open: { alert: 0, note: 0, warning: 0 },
    },
  ]);
});
