import { describe, expect, test } from 'bun:test';

import type { Attention } from '../server/attention-types.ts';
import type { TileGlance } from '../server/home-types.ts';
import { homeFigures, homeVerdict } from './home.ts';
import { phraseText } from './phrase.ts';
import { countsAsUp } from './services.ts';

const NOW = Date.UTC(2026, 11, 18, 12, 0);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

// One Service as its System last reported it: the checks the Hub holds for it,
// whether they are current, and whether Service down is open.
type ServiceEvidence = { current: boolean; down?: boolean; held: { state: string }[] };

const PASSING: ServiceEvidence = { current: true, held: [{ state: 'up' }] };

// A paired System's tile, its Services counted up the way the Hub's read counts
// them. `lastSeenAt` defaults to a minute ago, so the System is heard from.
const lane = (
  name: string,
  services: readonly ServiceEvidence[],
  { lastSeenAt = NOW - MINUTE, sleeps = false } = {},
): TileGlance => {
  const asleep = sleeps && NOW - lastSeenAt > 2 * MINUTE;
  return {
    cpu: [],
    gaps: [],
    lastSeenAt,
    latest: undefined,
    name,
    services: {
      total: services.length,
      unknown: services.filter(
        ({ current, down = false, held }) => !down && !countsAsUp({ asleep, current, down, held }),
      ).length,
      up: services.filter(({ current, down = false, held }) =>
        countsAsUp({ asleep, current, down, held }),
      ).length,
    },
    silencedUntil: undefined,
    sleeps,
    status: asleep ? 'asleep' : 'up',
  };
};

// An open Service down on `system`, its checks last received `checkedAt`.
const serviceDown = (
  system: string,
  service: string,
  { checkedAt, evidence }: Pick<Attention, 'checkedAt' | 'evidence'>,
): Attention => ({
  checkedAt,
  checks: [],
  conditionId: 'condition-1',
  evidence,
  firstDetected: NOW - 3 * HOUR,
  kind: 'service_down',
  level: 'alert',
  reason: 'The supervisor reports the Service failed.',
  service: undefined,
  subject: service,
  system,
  unpaired: false,
});

const glance = (lanes: TileGlance[], attention: Attention[] = []) => ({
  attention,
  deliveryFailingSince: undefined,
  lanes,
  now: NOW,
});

const verdictOf = (lanes: TileGlance[], attention: Attention[] = []) => {
  const verdict = homeVerdict(glance(lanes, attention));
  return {
    level: verdict.level,
    sentence: verdict.sentence,
    support: phraseText(verdict.support, 'UTC'),
  };
};

describe('homeVerdict', () => {
  test('does not call the fleet healthy while a Service has no checks', () => {
    const verdict = verdictOf([lane('server-1', [{ current: true, held: [] }])]);

    expect(verdict).toEqual({
      level: 'unknown',
      sentence: 'No alerts or warnings, but 1 of 1 Services is unknown.',
      support: 'Nothing is down.',
    });
  });

  test('counts a Service whose checks stopped arriving as unknown, not up', () => {
    const verdict = verdictOf([
      lane('server-1', [PASSING, { current: false, held: [{ state: 'up' }] }]),
    ]);

    expect(verdict).toEqual({
      level: 'unknown',
      sentence: 'No alerts or warnings, but 1 of 2 Services is unknown.',
      support: 'Nothing is down.',
    });
  });

  test('keeps an asleep System healthy on the passing checks it last held', () => {
    const verdict = verdictOf([
      lane('laptop-1', [{ current: false, held: [{ state: 'up' }] }], {
        lastSeenAt: NOW - 6 * HOUR,
        sleeps: true,
      }),
    ]);

    expect(verdict).toEqual({
      level: 'healthy',
      sentence: 'Everything is healthy.',
      support: 'Nothing is down. laptop-1 is asleep.',
    });
  });

  test('calls the fleet healthy when every Service has a current passing check', () => {
    const verdict = verdictOf([lane('server-1', [PASSING]), lane('laptop-1', [PASSING, PASSING])]);

    expect(verdict).toEqual({
      level: 'healthy',
      sentence: 'Everything is healthy.',
      support: 'Every System reports and every Service is up.',
    });
  });

  test('keeps an open Service down with old evidence at its level, and counts it down, not unknown', () => {
    const verdict = verdictOf(
      [lane('server-1', [{ current: false, down: true, held: [{ state: 'down' }] }])],
      [serviceDown('server-1', 'backup', { checkedAt: NOW - 5 * HOUR, evidence: 'old' })],
    );

    expect(verdict).toEqual({
      level: 'alert',
      sentence: 'backup is down on server-1.',
      support: 'Down for 3 h.',
    });
  });

  test('states unknown Services beside an open alert, without raising another', () => {
    const verdict = verdictOf(
      [
        lane('server-1', [{ current: true, down: true, held: [{ state: 'down' }] }]),
        lane('laptop-1', [PASSING, { current: true, held: [] }]),
      ],
      [serviceDown('server-1', 'backup', { checkedAt: NOW - MINUTE, evidence: 'current' })],
    );

    expect(verdict).toEqual({
      level: 'alert',
      sentence: 'backup is down on server-1.',
      support: 'Down for 3 h. 1 of 3 Services is unknown.',
    });
  });
});

describe('homeFigures', () => {
  test('counts the Services neither up nor down beside those up', () => {
    const lanes = [
      lane('server-1', [PASSING, { current: true, down: true, held: [{ state: 'down' }] }]),
      lane('laptop-1', [
        { current: true, held: [] },
        { current: false, held: [{ state: 'up' }] },
      ]),
    ];
    const attention = [
      serviceDown('server-1', 'backup', { checkedAt: NOW - MINUTE, evidence: 'current' }),
    ];

    expect(homeFigures(glance(lanes, attention))).toEqual({
      awake: 2,
      services: 4,
      servicesUnknown: 2,
      servicesUp: 1,
      systems: 2,
    });
  });
});
