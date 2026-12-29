import { describe, expect, test } from 'bun:test';

import type {
  LaunchTree,
  SessionTotals,
  TreeMember,
  TreeTotal,
} from '../server/session-view-types.ts';
import { costliestOf, memberCost, outlineOf, showsLaunch, treeTotalText } from './launch-tree.ts';

const member = (sessionId: string, parent?: string): TreeMember => ({
  branch: undefined,
  costUsd: 1,
  endedAt: undefined,
  harness: 'claude-code',
  parent:
    parent === undefined
      ? undefined
      : { harness: 'claude-code', sessionId: parent, source: 'claude-code', system: 'laptop-1' },
  pricedCostUsd: 1,
  project: undefined,
  requests: 4,
  role: 'research',
  roleClass: 'delegated',
  seat: undefined,
  sessionId,
  source: 'claude-code',
  startedAt: undefined,
  system: 'laptop-1',
  totaled: true,
  unpricedRequests: 0,
});

describe('outlineOf', () => {
  test('puts each Session under its launcher oldest first, and handles empty trees', () => {
    expect(outlineOf([])).toEqual([]);
    const rows = outlineOf([
      member('root'),
      member('a', 'root'),
      member('b', 'root'),
      member('a1', 'a'),
      member('b1', 'b'),
    ]);

    expect(rows.map(({ depth, member: { sessionId } }) => [sessionId, depth])).toEqual([
      ['root', 0],
      ['a', 1],
      ['a1', 2],
      ['b', 1],
      ['b1', 2],
    ]);
  });

  test('outlines a launch chain deeper than recursive stack limits', () => {
    const depth = 40_000;
    const chain = [member('s0')];
    for (let i = 1; i <= depth; i += 1) {
      chain.push(member(`s${String(i)}`, `s${String(i - 1)}`));
    }

    const rows = outlineOf(chain);

    expect(rows).toHaveLength(depth + 1);
    expect(rows.at(-1)?.depth).toBe(depth);
  });
});

describe('costliestOf', () => {
  test('finds the costliest member in wide trees without spread overflow and stays above zero', () => {
    const base = member('s', 'root');
    const peak = { ...base, pricedCostUsd: 42 };
    const members = Array.from<TreeMember>({ length: 70_000 }).fill(base);
    members[34_567] = peak;

    expect(costliestOf(members)).toBe(42);
    expect(costliestOf([{ ...member('root'), pricedCostUsd: 0 }])).toBeGreaterThan(0);
  });
});

const OWN: SessionTotals = {
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  costUsd: 18.42,
  inputTokens: 0,
  mainRequests: 0,
  outputTokens: 0,
  pricedCostUsd: 18.42,
  requests: 100,
  unpricedRequests: 0,
};

const TOTAL: TreeTotal = {
  costUsd: 31.89,
  missingSessions: 0,
  pricedCostUsd: 31.89,
  requests: 400,
  sessions: 6,
  unpricedRequests: 0,
};

const tree = (total: Partial<TreeTotal>, rootTotaled = true): LaunchTree => ({
  members: [{ ...member('root'), totaled: rootTotaled }, member('a', 'root')],
  total: { ...TOTAL, ...total },
});

describe('treeTotalText', () => {
  test('formats fully priced totals and lower bounds when requests are unpriced', () => {
    expect(treeTotalText(tree({}), OWN)).toEqual({
      note: '6 Sessions, every request priced.',
      own: 'is $18.42',
      value: '$31.89',
    });

    expect(
      treeTotalText(tree({ costUsd: undefined, unpricedRequests: 3 }), {
        ...OWN,
        costUsd: undefined,
        unpricedRequests: 1,
      }),
    ).toEqual({
      note: '6 Sessions, 3 requests unpriced.',
      own: 'is at least $18.42',
      value: 'At least $31.89',
    });
    expect(treeTotalText(tree({ costUsd: undefined, unpricedRequests: 1 }), OWN).note).toBe(
      '6 Sessions, 1 request unpriced.',
    );
  });

  test('says "No list price" when no request of the tree, the Session or a member has a price', () => {
    const none = { costUsd: undefined, pricedCostUsd: 0 };
    expect(
      treeTotalText(tree({ ...none, unpricedRequests: 400 }), {
        ...OWN,
        ...none,
        unpricedRequests: 100,
      }),
    ).toEqual({
      note: '6 Sessions, 400 requests unpriced.',
      own: 'has no list price',
      value: 'No list price',
    });
    expect(memberCost({ ...member('a'), ...none, unpricedRequests: 4 })).toBe('No list price');
    expect(memberCost({ ...member('a'), ...none, unpricedRequests: 1 })).toBe('at least $0.00');
    expect(memberCost(member('a'))).toBe('$1.00');
  });

  test('shows a priced subtotal when members are untotaled and omits own when root is untotaled', () => {
    expect(
      treeTotalText(tree({ costUsd: undefined, missingSessions: 2, pricedCostUsd: 27.02 }), OWN),
    ).toEqual({
      note: '4 of 6 Sessions totaled; 2 are not totaled yet, so there is no list-price total.',
      own: 'is $18.42',
      value: 'Priced subtotal $27.02',
    });
    expect(
      treeTotalText(tree({ costUsd: undefined, missingSessions: 1, unpricedRequests: 2 }), OWN)
        .value,
    ).toBe('Priced subtotal $31.89');
    expect(treeTotalText(tree({}, false), OWN).own).toBeUndefined();
  });
});

describe('showsLaunch', () => {
  test('shows the card only when a role, launcher, or launch tree is present', () => {
    const none = {
      effectiveRole: undefined,
      effectiveSeat: undefined,
      launcher: undefined,
      role: undefined,
      roleClass: 'main' as const,
      roleSource: undefined,
      seat: undefined,
      tree: undefined,
    };

    expect(showsLaunch(none)).toBe(false);
    expect(showsLaunch({ ...none, role: 'research' })).toBe(true);
    expect(showsLaunch({ ...none, launcher: { id: 'x', state: 'unmatched' } })).toBe(true);
    expect(showsLaunch({ ...none, tree: { members: [], total: TOTAL } })).toBe(true);
  });
});
