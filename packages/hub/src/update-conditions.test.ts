import { beforeAll, expect, test } from 'bun:test';

import type { PendingUpdate, UpdateManager, UpdatesSection } from '@heimdall/schema';

import { readAttention } from '../../dashboard/src/server/attention.ts';
import { parseConditionLimits } from './condition-limits.ts';
import { unpair } from './pairing.ts';
import { NOW, push, report, startHub } from './testing/hub.ts';
import type { Hub } from './testing/hub.ts';
import { startTestServer } from './testing/postgres.ts';
import { storeToken } from './tokens.ts';
import { evaluateUpdateConditions, judgeUpdateConditions } from './update-conditions.ts';
import type { UpdateConditionFacts } from './update-conditions.ts';

beforeAll(startTestServer, 60_000);
const DAY = 86_400_000;
const pending: PendingUpdate = {
  available: '1.1',
  installed: '1.0',
  name: 'openssl:amd64',
  security: true,
};
const wget: PendingUpdate = { available: '2.0', installed: '1.0', name: 'wget', security: false };
const curl: PendingUpdate = { available: '8.1', installed: '8.0', name: 'curl', security: null };
const sourceSubject = JSON.stringify(['apt', '/usr/bin/apt']);

const manager = (at: number, updates = [pending]): UpdateManager => ({
  installation: '/usr/bin/apt',
  manager: 'apt',
  observedAt: at,
  result: { kind: 'available', metadataAt: at, updates },
});

const brew = (at: number, updates = [wget]): UpdateManager => ({
  installation: '/opt/homebrew',
  manager: 'homebrew',
  observedAt: at,
  result: { kind: 'available', metadataAt: at, updates },
});
const brewSubject = JSON.stringify(['homebrew', '/opt/homebrew']);

// Hub-confirmed package age and Collector observations, without a database.
const updateFacts = (
  updates: PendingUpdate[] = [pending],
  overrides: Partial<UpdateConditionFacts> = {},
): UpdateConditionFacts => ({
  limits: parseConditionLimits(undefined).updates,
  managers: [{ installation: '/usr/bin/apt', manager: 'apt', observation: manager(NOW, updates) }],
  open: [],
  reboot: undefined,
  subjects: updates.map((update) => ({
    first_seen_at: new Date(NOW),
    installation: '/usr/bin/apt',
    manager: 'apt',
    name: update.name,
    observed_at: new Date(NOW),
    pending_update: update,
    security_since: update.security === true ? new Date(NOW) : null,
    subject: JSON.stringify(['apt', '/usr/bin/apt', update.name]),
  })),
  ...overrides,
});

const judge = (facts = updateFacts(), now = NOW) => judgeUpdateConditions(facts, now);

const send = async (
  h: Hub,
  managers: UpdateManager[],
  reboot: UpdatesSection['reboot'] = {
    kind: 'unavailable',
    observedAt: h.clock.now,
    reason: 'unsupported',
  },
) => {
  expect(
    (
      await push(
        h.hub,
        {
          ...report('laptop-1', [h.clock.now]),
          sentAt: h.clock.now,
          updates: { managers, reboot },
        },
        { token: 'laptop-token' },
      )
    ).status,
  ).toBe(200);
};

const evaluate = async (h: Hub, limits = parseConditionLimits(undefined)) => {
  await evaluateUpdateConditions(h.db.sql, () => h.clock.now, limits);
  return (
    await readAttention(h.db.sql, {
      now: h.clock.now,
      systems: [{ name: 'laptop-1', paired: true }],
    })
  ).filter(({ kind }) => kind === 'pending_update' || kind === 'reboot_required');
};

type ConditionRow = {
  actions: string[];
  cleared_at: Date | null;
  id: string;
  latest_reason: string;
};

const rows = (h: Hub, where: string): Promise<ConditionRow[]> =>
  h.db.sql.unsafe(
    `SELECT c.id, c.level, c.subject, c.latest_reason, c.cleared_at,
            array(SELECT action FROM condition_transitions WHERE condition = c.id ORDER BY id) AS actions
     FROM conditions c WHERE c.kind = 'pending_update' AND ${where} ORDER BY c.id`,
  );

const brewState = async (h: Hub) => {
  const [stored]: { observed_at: Date; withdrawn: boolean }[] = await h.db.sql`
    SELECT observed_at, withdrawn FROM update_managers
    WHERE system = 'laptop-1' AND manager = 'homebrew'
  `;
  const [held]: { count: number }[] = await h.db.sql`
    SELECT count(*)::int AS count FROM update_subjects
    WHERE system = 'laptop-1' AND manager = 'homebrew'
  `;
  return { held: held?.count, withdrawn: stored?.withdrawn };
};

test('security and reboot ages warn strictly past limits, missing reboot holds, and fresh absence clears', () => {
  expect(judge(updateFacts(), NOW + 3 * DAY).pending.get(sourceSubject)?.level).toBe('note');
  expect(judge(updateFacts(), NOW + 3 * DAY + 1).pending.get(sourceSubject)?.level).toBe('warning');

  expect(judge(updateFacts([])).reboot).toBe('hold');
  const rebootFacts = updateFacts([], {
    reboot: {
      first_required_at: null,
      observation: { kind: 'unavailable', observedAt: NOW, reason: 'unsupported' },
    },
  });
  expect(judge(rebootFacts).reboot).toBe('hold');

  rebootFacts.reboot = {
    first_required_at: new Date(NOW),
    observation: { kind: 'available', observedAt: NOW, required: true },
  };
  expect(judge(rebootFacts, NOW + 7 * DAY).reboot).toMatchObject({ level: 'note' });
  expect(judge(rebootFacts, NOW + 7 * DAY + 1).reboot).toEqual({
    level: 'warning',
    raise: 'A reboot is required; confirmed by the local reboot-required marker.',
  });

  rebootFacts.reboot = {
    first_required_at: new Date(NOW),
    observation: { kind: 'available', observedAt: NOW, required: false },
  };
  expect(judge(rebootFacts).reboot).toBe('clear');
  expect(judge(rebootFacts, NOW + 2 * DAY).reboot).toMatchObject({ level: 'note' });
});

test('stale, failed, metadata-less, or unknown-security checks preserve open sources and warnings until fresh evidence covers all packages', () => {
  const now = NOW + 4 * DAY + 1;
  const base = updateFacts([{ ...pending, security: false }], {
    open: [{ kind: 'pending_update', level: 'warning', subject: sourceSubject }],
  });
  for (const observation of [
    manager(NOW),
    { ...manager(now), result: { kind: 'available', metadataAt: NOW - 8 * DAY, updates: [] } },
    { ...manager(now), result: { kind: 'unavailable', reason: 'permission denied' } },
    { ...manager(now), result: { kind: 'available', metadataAt: null, updates: [] } },
    undefined,
  ]) {
    const judged = judge(
      { ...base, managers: [{ installation: '/usr/bin/apt', manager: 'apt', observation }] },
      now,
    );
    expect(judged.emptySources).toEqual([]);
    expect(judged.pending.get(sourceSubject)?.level).toBe('warning');
  }

  // Fresh known non-security evidence lowers the warning, unless any package still has unknown security (in any order).
  for (const updates of [
    [
      { ...curl, name: 'a-unknown' },
      { ...pending, security: false },
    ],
    [
      { ...pending, security: false },
      { ...curl, name: 'z-unknown' },
    ],
  ]) {
    const held = updateFacts(updates, {
      managers: [
        { installation: '/usr/bin/apt', manager: 'apt', observation: manager(now, updates) },
      ],
      open: [{ kind: 'pending_update', level: 'warning', subject: sourceSubject }],
    });
    expect(judge(held, now).pending.get(sourceSubject)?.level).toBe('warning');
  }

  const allNonSecurity = updateFacts(
    [
      { ...pending, security: false },
      { ...curl, security: false },
    ],
    {
      managers: [
        {
          installation: '/usr/bin/apt',
          manager: 'apt',
          observation: manager(now, [
            { ...pending, security: false },
            { ...curl, security: false },
          ]),
        },
      ],
      open: [{ kind: 'pending_update', level: 'warning', subject: sourceSubject }],
    },
  );
  expect(judge(allNonSecurity, now).pending.get(sourceSubject)?.level).toBe('note');
});

test('source-level aggregation updates counts, escalates on one aged security package, and updates reason on partial recovery', () => {
  const now = NOW + 8 * DAY;
  expect(judge(updateFacts([wget, curl]), now).pending.get(sourceSubject)?.level).toBe('note');

  const aged = updateFacts([wget, curl, pending]);
  aged.subjects = aged.subjects.map((subject) =>
    subject.name === pending.name
      ? { ...subject, security_since: new Date(NOW + 4 * DAY) }
      : subject,
  );
  expect(judge(aged, now).pending.get(sourceSubject)?.level).toBe('warning');

  const joined = updateFacts([pending, { ...pending, name: 'newer' }]);
  joined.subjects = joined.subjects.map((subject) =>
    subject.name === 'newer' ? { ...subject, security_since: new Date(NOW + 4 * DAY) } : subject,
  );
  expect(judge(joined, NOW + 4 * DAY).pending.get(sourceSubject)).toEqual({
    level: 'warning',
    raise: '2 APT packages are out of date, 2 of them are security updates.',
  });

  // Partial recovery updates only the reason while other packages remain.
  const partial = updateFacts([wget, curl], {
    open: [{ kind: 'pending_update', level: 'note', subject: sourceSubject }],
  });
  partial.managers = [
    { installation: '/usr/bin/apt', manager: 'apt', observation: manager(NOW + 1, [curl]) },
  ];
  expect(judge(partial, NOW + 1)).toMatchObject({
    emptySources: [],
    recoveredSubjects: [JSON.stringify(['apt', '/usr/bin/apt', 'wget'])],
  });
  expect(judge(partial, NOW + 1).pending.get(sourceSubject)).toEqual({
    level: 'note',
    raise: '1 APT package is out of date.',
  });
});

test('fresh installed-version proof clears a known candidate despite stale or failed metadata', () => {
  const now = NOW + 4 * DAY;
  for (const result of [
    { kind: 'available' as const, metadataAt: NOW - 365 * DAY, updates: [] },
    { kind: 'unavailable' as const, reason: 'APT timed out' },
  ]) {
    const observation: UpdateManager = {
      ...manager(now, []),
      installed: {
        names: [pending.name],
        observedAt: now,
        versions: [{ name: pending.name, version: '1.1' }],
      },
      result,
    };
    const facts = updateFacts([pending], {
      managers: [{ installation: '/usr/bin/apt', manager: 'apt', observation }],
    });
    expect(judge(facts, now).recoveredSubjects).toEqual([
      JSON.stringify(['apt', '/usr/bin/apt', 'openssl:amd64']),
    ]);
    expect(judge(facts, now).pending.size).toBe(0);
  }
});

test('installed-version proof holds without fresh matching proof, while a newer update is pending, or with unknown candidate version', () => {
  const now = NOW + 4 * DAY + 1;
  for (const [censusOffset, version, stillPending] of [
    [-2 * DAY, '1.1', false],
    [-1, '1.1', false],
    [0, null, false],
    [0, '1.0', false],
    [DAY, '1.1', false],
    [0, '1.1', true],
  ] satisfies [number, string | null, boolean][]) {
    const facts = updateFacts([pending]);
    facts.subjects = facts.subjects.map((subject) => ({
      ...subject,
      observed_at: new Date(now - 1),
    }));
    facts.managers = [
      {
        installation: '/usr/bin/apt',
        manager: 'apt',
        observation: {
          ...manager(now, []),
          installed: {
            names: [pending.name],
            observedAt: now - 1 + censusOffset,
            versions: version === null ? [] : [{ name: pending.name, version }],
          },
          result: stillPending
            ? { kind: 'available', metadataAt: null, updates: [{ ...pending, available: '1.2' }] }
            : { kind: 'unavailable', reason: 'metadata unavailable' },
        },
      },
    ];
    expect(judge(facts, now).recoveredSubjects).toEqual([]);
    expect(judge(facts, now).pending.get(sourceSubject)?.level).toBe('warning');
  }

  // Unknown candidate version cannot be established as applied locally.
  const unknownCandidate = updateFacts([{ ...pending, available: null }], {
    managers: [
      {
        installation: '/usr/bin/apt',
        manager: 'apt',
        observation: {
          ...manager(NOW + 1, []),
          installed: {
            names: [pending.name],
            observedAt: NOW + 1,
            versions: [{ name: pending.name, version: '1.1' }],
          },
          result: { kind: 'unavailable', reason: 'APT timed out' },
        },
      },
    ],
  });
  expect(judge(unknownCandidate, NOW + 1).recoveredSubjects).toEqual([]);
  expect(judge(unknownCandidate, NOW + 1).pending.size).toBe(1);
});

test('pending updates group per source and installation, age across candidate changes, and clear when the last package recovers', async () => {
  await using h = await startHub();
  await send(h, [
    manager(NOW, [{ ...pending, security: null }, wget, curl]),
    { ...manager(NOW), installation: '/other/apt' },
  ]);
  const initial = await evaluate(h);
  expect(initial).toHaveLength(2);
  const mainNote = initial.find(({ subject }) => subject === sourceSubject);
  expect(mainNote).toMatchObject({ firstDetected: NOW, kind: 'pending_update', level: 'note' });

  h.clock.now += 3 * DAY + 1;
  // Candidate change on /other/apt keeps one occurrence; main installation now gets security=true fresh.
  await send(h, [
    manager(h.clock.now, [pending, wget, curl]),
    { ...manager(h.clock.now, [{ ...pending, available: '1.2' }]), installation: '/other/apt' },
  ]);
  const aged = await evaluate(h);
  expect(aged.find(({ subject }) => subject.includes('/other/apt'))).toMatchObject({
    firstDetected: NOW,
    level: 'warning',
  });
  const mainUpdated = aged.find(({ subject }) => subject === sourceSubject);
  expect(mainUpdated?.level).toBe('note');
  expect(mainUpdated?.kind === 'pending_update' ? mainUpdated.reason : undefined).toBe(
    '3 APT packages are out of date, 1 of them is a security update.',
  );

  // Clearing all packages ends the Condition.
  h.clock.now += 1;
  await send(h, [
    manager(h.clock.now, []),
    { ...manager(h.clock.now, []), installation: '/other/apt' },
  ]);
  const clearedRows = await rows(h, `c.subject = '${sourceSubject}'`);
  expect(clearedRows[0]).toMatchObject({ actions: ['raised', 'cleared'] });
  expect(clearedRows[0]?.cleared_at).toEqual(new Date(h.clock.now));
  expect(await evaluate(h)).toEqual([]);
});

test('reboot age survives unavailable evidence, and between-judgment recoveries end both occurrences before recurrence', async () => {
  await using h = await startHub();
  await send(h, [manager(NOW)], { kind: 'available', observedAt: NOW, required: true });
  expect((await evaluate(h)).map(({ kind, level }) => [kind, level])).toEqual([
    ['pending_update', 'note'],
    ['reboot_required', 'note'],
  ]);

  h.clock.now += 8 * DAY;
  expect((await evaluate(h)).map(({ level }) => level)).toEqual(['warning', 'warning']);

  // Unavailable reboot evidence holds the warning even under a longer limit.
  await send(h, [manager(NOW)], {
    kind: 'unavailable',
    observedAt: h.clock.now,
    reason: 'disabled',
  });
  const longer = parseConditionLimits({ updates: { rebootWarningDays: 30 } });
  expect((await evaluate(h, longer)).find(({ kind }) => kind === 'reboot_required')?.level).toBe(
    'warning',
  );

  // Recovery and recurrence between judgments close the old occurrences and start fresh notes.
  h.clock.now += 1;
  const recoveredAt = h.clock.now;
  await send(h, [manager(recoveredAt, [])], {
    kind: 'available',
    observedAt: recoveredAt,
    required: false,
  });
  h.clock.now += 1;
  await send(h, [manager(h.clock.now)], {
    kind: 'available',
    observedAt: h.clock.now,
    required: true,
  });
  expect((await evaluate(h)).map(({ firstDetected, level }) => ({ firstDetected, level }))).toEqual(
    [
      { firstDetected: h.clock.now, level: 'note' },
      { firstDetected: h.clock.now, level: 'note' },
    ],
  );
  const cleared: { id: string }[] = await h.db.sql`
    SELECT id FROM conditions WHERE cleared_at = ${new Date(recoveredAt)}
  `;
  expect(cleared).toHaveLength(2);
});

test('fresh census or local proof clears packages while cached replays and older passes cannot refresh or recover', async () => {
  await using h = await startHub();
  await send(h, [manager(NOW)]);
  const [first] = await evaluate(h);

  // Cached replay keeps old checkedAt; older empty pass retires nothing.
  h.clock.now += 4 * DAY;
  await send(h, [manager(NOW)]);
  expect((await evaluate(h))[0]).toMatchObject({
    checkedAt: NOW,
    evidence: 'old',
    level: 'warning',
  });
  await send(h, [manager(NOW - 1, [])]);
  expect((await evaluate(h))[0]?.level).toBe('warning');
  await send(h, [], { kind: 'unavailable', observedAt: NOW - 1, reason: 'unsupported' });
  expect(await evaluate(h)).toHaveLength(1);

  // Metadata-less empty list and stale installed census hold; fresh empty census clears.
  h.clock.now += 1;
  const unknown = manager(h.clock.now, []);
  if (unknown.result.kind === 'available') {
    unknown.result.metadataAt = null;
  }
  await send(h, [unknown]);
  expect((await evaluate(h))[0]?.firstDetected).toBe(first?.firstDetected);

  h.clock.now += 1;
  await send(h, [
    { ...unknown, installed: { names: [], observedAt: NOW - 2 * DAY }, observedAt: h.clock.now },
  ]);
  expect(await evaluate(h)).toHaveLength(1);

  h.clock.now += 1;
  await send(h, [
    {
      ...manager(h.clock.now, []),
      installed: { names: [], observedAt: h.clock.now },
      result: { kind: 'unavailable', reason: 'APT timed out' },
    },
  ]);
  expect(await evaluate(h)).toEqual([]);

  // Recurrence starts a second occurrence.
  h.clock.now += 1;
  await send(h, [manager(h.clock.now)]);
  await evaluate(h);
  expect((await rows(h, 'true')).map(({ actions }) => actions)).toEqual([
    ['raised', 'level_changed', 'cleared'],
    ['raised'],
  ]);
});

test('future evidence is ignored, backlogged evidence ages from Hub confirmation, and NUL text is normalized', async () => {
  await using h = await startHub();
  await send(h, [manager(NOW + DAY)]);
  expect(await evaluate(h)).toEqual([]);

  await send(h, [manager(NOW - 10 * DAY)]);
  expect((await evaluate(h))[0]).toMatchObject({ firstDetected: NOW, level: 'note' });

  h.clock.now += 1;
  await send(h, [
    manager(h.clock.now, []),
    {
      ...manager(h.clock.now, [{ ...pending, available: '2\0', name: 'package\0name' }]),
      installation: '/mock\0apt',
    },
  ]);
  const [normalized] = await evaluate(h);
  expect(normalized?.subject).toBe(JSON.stringify(['apt', '/mock\uFFFDapt']));

  h.clock.now += 1;
  await send(h, [
    manager(h.clock.now, []),
    { ...manager(h.clock.now, []), installation: '/mock\0apt' },
  ]);
  expect(await evaluate(h)).toEqual([]);
});

test('per-System limits override defaults, unpairing clears update Conditions, and re-pairing starts fresh occurrences', async () => {
  await using h = await startHub();
  await send(h, [manager(NOW)], { kind: 'available', observedAt: NOW, required: true });
  await evaluate(h);

  h.clock.now += 2 * DAY;
  const limits = parseConditionLimits({
    systems: { 'laptop-1': { updates: { securityWarningDays: 1 } } },
    updates: { securityWarningDays: 10 },
  });
  expect((await evaluate(h, limits)).find(({ kind }) => kind === 'pending_update')?.level).toBe(
    'warning',
  );

  await unpair(h.db.sql, 'laptop-1');
  expect(await evaluate(h)).toEqual([]);
  const occurrences: { cleared_at: Date | null; kind: string }[] = await h.db.sql`
    SELECT kind, cleared_at FROM conditions ORDER BY kind
  `;
  expect(occurrences.map(({ kind, cleared_at }) => [kind, cleared_at?.getTime()])).toEqual([
    ['pending_update', h.clock.now],
    ['reboot_required', h.clock.now],
  ]);

  // Re-pairing allows cached positive evidence to open fresh note occurrences.
  await storeToken(h.db.sql, { pairedAt: h.clock.now, system: 'laptop-1', token: 'laptop-token' });
  await send(h, [manager(NOW)], { kind: 'available', observedAt: NOW, required: true });
  expect((await evaluate(h)).map(({ firstDetected, level }) => ({ firstDetected, level }))).toEqual(
    [
      { firstDetected: h.clock.now, level: 'note' },
      { firstDetected: h.clock.now, level: 'note' },
    ],
  );
});

test('a package source a newer section leaves out is retired with its packages and Condition', async () => {
  await using h = await startHub();
  await send(h, [manager(NOW, [curl]), brew(NOW)]);
  await evaluate(h);
  h.clock.now += 1;
  await send(h, [manager(h.clock.now, [curl])]);
  expect(await brewState(h)).toEqual({ held: 0, withdrawn: true });
  const [retired] = await rows(h, `c.subject = '${brewSubject}'`);
  expect(retired).toMatchObject({ actions: ['raised', 'cleared'] });
  expect(retired?.cleared_at).toEqual(new Date(h.clock.now));
  expect(await evaluate(h)).toMatchObject([{ subject: sourceSubject }]);
});

test('late earlier Reports cannot restore a retired source, while a newer pass restores it and repeats retire late arrivals', async () => {
  await using h = await startHub();
  await send(h, [manager(NOW), brew(NOW)]);
  h.clock.now = NOW + 2;
  await send(h, [manager(NOW + 2)]);
  h.clock.now = NOW + 4;
  await send(h, [manager(NOW + 4)]);
  // Earlier passes (before and after first retirement) cannot revive Homebrew.
  await send(h, [manager(NOW + 1), brew(NOW + 1)]);
  await send(h, [manager(NOW + 3), brew(NOW + 3)]);
  expect(await brewState(h)).toEqual({ held: 0, withdrawn: true });

  // A strictly newer pass brings it back.
  h.clock.now = NOW + 5;
  await send(h, [manager(NOW + 5), brew(NOW + 5)]);
  expect(await brewState(h)).toEqual({ held: 1, withdrawn: false });

  // A source stored from a late Report before retirement is retired by a repeat of the newer pass.
  await using repeat = await startHub();
  repeat.clock.now = NOW + 2;
  await send(repeat, [manager(NOW + 2)]);
  await send(repeat, [manager(NOW + 1), brew(NOW + 1)]);
  expect(await brewState(repeat)).toEqual({ held: 1, withdrawn: false });
  await send(repeat, [manager(NOW + 2)]);
  expect(await brewState(repeat)).toEqual({ held: 0, withdrawn: true });
});

test('a retired package source stays retired through unpairing, returns only with a newer pass, and can retire again', async () => {
  await using h = await startHub();
  await send(h, [manager(NOW), brew(NOW)]);
  h.clock.now = NOW + 2;
  await send(h, [manager(NOW + 2)]);
  await unpair(h.db.sql, 'laptop-1');
  await evaluate(h);
  await storeToken(h.db.sql, { pairedAt: h.clock.now, system: 'laptop-1', token: 'laptop-token' });

  await send(h, [manager(NOW + 2), brew(NOW + 2)]);
  expect(await brewState(h)).toEqual({ held: 0, withdrawn: true });
  h.clock.now = NOW + 3;
  await send(h, [manager(NOW + 3), brew(NOW + 3)]);
  expect(await brewState(h)).toEqual({ held: 1, withdrawn: false });
  h.clock.now = NOW + 4;
  await send(h, [manager(NOW + 4)]);
  expect(await brewState(h)).toEqual({ held: 0, withdrawn: true });
});

test('future sections over 5 minutes ahead retire nothing, and Hub clock rollbacks allow updates and retirements without reviving retired sources', async () => {
  // Future section > 5 min ahead retires nothing; clock rollback lets earlier pass replace or retire ahead source.
  await using ahead = await startHub();
  await send(ahead, [manager(NOW), brew(NOW + 4 * 60_000, [wget])]);
  const tooFar = NOW + 6 * 60_000;
  await send(ahead, [manager(tooFar)], {
    kind: 'unavailable',
    observedAt: tooFar,
    reason: 'unsupported',
  });
  expect(await brewState(ahead)).toEqual({ held: 1, withdrawn: false });

  ahead.clock.now = NOW - 10 * 60_000;
  const earlier = NOW - 15 * 60_000;
  await send(ahead, [manager(earlier), brew(earlier, [wget, curl])], {
    kind: 'unavailable',
    observedAt: earlier,
    reason: 'unsupported',
  });
  expect(await brewState(ahead)).toEqual({ held: 2, withdrawn: false });

  await send(ahead, [manager(ahead.clock.now)]);
  expect(await brewState(ahead)).toEqual({ held: 0, withdrawn: true });

  // A Hub clock rollback does not let a pass dated before retiring revive a retired source.
  await using retired = await startHub();
  await send(retired, [manager(NOW), brew(NOW)]);
  await send(retired, [manager(NOW + 4 * 60_000)]);
  retired.clock.now = NOW - 10 * 60_000;
  await send(retired, [manager(earlier), brew(earlier)], {
    kind: 'unavailable',
    observedAt: earlier,
    reason: 'unsupported',
  });
  expect(await brewState(retired)).toEqual({ held: 0, withdrawn: true });
  await send(retired, [manager(earlier)], {
    kind: 'unavailable',
    observedAt: earlier,
    reason: 'unsupported',
  });
  await send(retired, [manager(earlier + 60_000), brew(earlier + 60_000)], {
    kind: 'unavailable',
    observedAt: earlier + 60_000,
    reason: 'unsupported',
  });
  expect(await brewState(retired)).toEqual({ held: 0, withdrawn: true });
});
