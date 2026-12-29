import { describe, expect, test } from 'bun:test';

import { NOW, refreshSessionInsight, startHub, timeline } from '@heimdall/hub/testing';
import type { Hub } from '@heimdall/hub/testing';

import { readSessionView } from './session-view.ts';

const { addSession } = timeline(NOW);
const PRICED = 'priced-model';

const start = async () => {
  const h = await startHub();
  await h.db.sql`
    INSERT INTO systems (name, last_seen_at) VALUES ('server-1', now()), ('laptop-1', now())
    ON CONFLICT DO NOTHING
  `;
  await h.db.sql`
    INSERT INTO model_prices (model, valid_from, source, input_per_mtok, output_per_mtok, context_window)
    VALUES (${PRICED}, '2020-01-01', 'bundled', 1000000, 2000000, 100000)
  `;
  return h;
};

type Tag = {
  launchedBy?: string;
  role?: string;
  roleSource?: 'preamble' | 'tag';
  seat?: string;
};

const tag = async (h: Hub, id: string, { launchedBy, role, roleSource = 'tag', seat }: Tag) => {
  await h.db.sql`
    UPDATE projected_sessions
    SET role = ${role ?? null}, seat = ${seat ?? null},
        role_source = ${role === undefined ? null : roleSource},
        launching_session_id = ${launchedBy ?? null}
    WHERE session_id = ${id}
  `;
  await refreshSessionInsight(h.db.sql, { budgetMs: Number.POSITIVE_INFINITY });
};

type Member = Tag & {
  harness?: string;
  id: string;
  model?: string;
  requests?: number[];
  system?: string;
};

const add = async (
  h: Hub,
  { harness, id, model = PRICED, requests = [-600], system, ...rest }: Member,
) => {
  await addSession(h.db.sql, {
    gitBranch: 'main',
    id,
    lastCwd: `/srv/work/${id}`,
    model,
    requests,
    ...(harness === undefined ? {} : { harness }),
    ...(system === undefined ? {} : { system }),
  });
  if (Object.keys(rest).length > 0) {
    await tag(h, id, rest);
  }
};

const KEY = { harness: 'claude-code', sessionId: 's1', source: 'claude-code', system: 'laptop-1' };

const launch = async (h: Hub, sessionId = 's1') => {
  const found = await readSessionView(h.db.sql, { ...KEY, sessionId });
  if (found === undefined) {
    throw new Error('no Session view');
  }
  return found.launch;
};

const tree = async (h: Hub, { unpriced = false } = {}) => {
  await add(h, { id: 's1', requests: [-3600, -3000], role: 'implementation' });
  await add(h, { id: 'c1', launchedBy: 's1', requests: [-2000], role: 'review', seat: 'verifier' });
  await add(h, {
    harness: 'codex',
    id: 'c2',
    launchedBy: 's1',
    requests: [-2500],
    role: 'test',
    system: 'server-1',
  });
  await add(h, {
    id: 'g1',
    launchedBy: 'c2',
    model: unpriced ? 'unpriced-model' : PRICED,
    requests: [-1000, -900],
    role: 'research',
  });
};

describe('launcher and roles', () => {
  test('resolves a launching Session across Harness/System, preserves unmatched raw ids, and omits absent launchers', async () => {
    await using h = await start();
    await add(h, { harness: 'codex', id: 'p1', requests: [-3600, -3000], system: 'server-1' });
    await add(h, { id: 's1', launchedBy: 'p1', role: 'implementation' });
    await add(h, { id: 's2', launchedBy: '9b2e7d41-55aa-4c3e-9f10-2d8e6b1c7a03', role: 'review' });
    await add(h, { id: 's3', role: 'research' });

    expect((await launch(h, 's1')).launcher).toEqual({
      session: {
        branch: 'main',
        endedAt: NOW - 3000 * 1000,
        harness: 'codex',
        project: 'p1',
        sessionId: 'p1',
        source: 'codex',
        startedAt: NOW - 3600 * 1000,
        system: 'server-1',
      },
      state: 'resolved',
    });
    expect((await launch(h, 's2')).launcher).toEqual({
      id: '9b2e7d41-55aa-4c3e-9f10-2d8e6b1c7a03',
      state: 'unmatched',
    });
    expect(await launch(h, 's3')).toMatchObject({ launcher: undefined, tree: undefined });
  });

  test('maps Session roles for review (with/without seat), preamble source, and untagged main Sessions', async () => {
    await using h = await start();
    await add(h, { id: 's1', role: 'review', seat: 'breaker' });
    await add(h, { id: 's2', role: 'review', roleSource: 'preamble' });
    await add(h, { id: 's3' });

    expect(await launch(h, 's1')).toMatchObject({
      effectiveRole: 'review',
      effectiveSeat: 'breaker',
      roleClass: 'review',
      roleSource: 'tag',
    });
    expect(await launch(h, 's2')).toMatchObject({
      effectiveSeat: undefined,
      role: 'review',
      roleClass: 'review',
      roleSource: 'preamble',
      seat: undefined,
    });
    expect(await launch(h, 's3')).toMatchObject({
      role: undefined,
      roleClass: 'main',
      roleSource: undefined,
    });
  });

  test('assigns effective roles and seats to held subagents and unheld conversation agent ids', async () => {
    await using h = await start();
    await addSession(h.db.sql, {
      id: 's1',
      model: PRICED,
      requests: [-600],
      subagents: [
        { agentId: 'held-review', requests: [-500] },
        { agentId: 'held-plain', requests: [-400] },
        { agentId: 'unheld', requests: [-300] },
      ],
    });
    await h.db.sql`
      UPDATE projected_subagents SET role = 'review', seat = 'architect', role_source = 'tag'
      WHERE agent_id = 'held-review'
    `;
    await h.db.sql`DELETE FROM projected_subagents WHERE agent_id = 'unheld'`;
    await tag(h, 's1', { role: 'review', seat: 'breaker' });

    const found = await readSessionView(h.db.sql, KEY);
    expect(found?.conversations.toSorted((a, b) => a.agentId.localeCompare(b.agentId))).toEqual([
      { agentId: 'held-plain', roleClass: 'review', seat: 'breaker' },
      { agentId: 'held-review', roleClass: 'review', seat: 'architect' },
      { agentId: 'unheld', roleClass: 'review', seat: 'breaker' },
    ]);
    expect(
      found?.agents.map(({ agentId, effectiveRole, effectiveSeat, roleClass }) => [
        agentId,
        effectiveRole,
        effectiveSeat,
        roleClass,
      ]),
    ).toEqual([
      ['held-review', 'review', 'architect', 'review'],
      ['held-plain', 'review', 'breaker', 'review'],
    ]);
  });
});

describe('the launch tree', () => {
  test('lists root first (even if a child started earlier), includes nested descendants, and scopes child trees', async () => {
    await using h = await start();
    await tree(h);
    await add(h, { id: 'early', launchedBy: 's1', requests: [-7200], role: 'research' });

    const members = (await launch(h)).tree?.members ?? [];
    expect(members.map(({ parent, sessionId }) => [sessionId, parent?.sessionId])).toEqual([
      ['s1', undefined],
      ['early', 's1'],
      ['c2', 's1'],
      ['c1', 's1'],
      ['g1', 'c2'],
    ]);

    const childTree = await readSessionView(h.db.sql, {
      harness: 'codex',
      sessionId: 'c2',
      source: 'codex',
      system: 'server-1',
    });
    expect(childTree?.launch.tree?.members.map((m) => m.sessionId)).toEqual(['c2', 'g1']);
  });

  test('totals fully priced trees and reports lower bounds when any request is unpriced', async () => {
    await using priced = await start();
    await tree(priced);
    expect((await launch(priced)).tree?.total).toEqual({
      costUsd: 30,
      missingSessions: 0,
      pricedCostUsd: 30,
      requests: 6,
      sessions: 4,
      unpricedRequests: 0,
    });

    await using partial = await start();
    await tree(partial, { unpriced: true });
    const found = await launch(partial);
    expect(found.tree?.total).toEqual({
      costUsd: undefined,
      missingSessions: 0,
      pricedCostUsd: 20,
      requests: 6,
      sessions: 4,
      unpricedRequests: 2,
    });
    expect(found.tree?.members.find((m) => m.sessionId === 'g1')).toMatchObject({
      costUsd: undefined,
      pricedCostUsd: 0,
      requests: 2,
      unpricedRequests: 2,
    });
  });

  test('reports a priced subtotal and missingSessions while a member lacks stored totals', async () => {
    await using h = await start();
    await tree(h);
    await h.db.sql`DELETE FROM stored_session_totals WHERE session_id = 'g1'`;

    const found = await launch(h);
    expect(found.tree?.total).toEqual({
      costUsd: undefined,
      missingSessions: 1,
      pricedCostUsd: 20,
      requests: 4,
      sessions: 4,
      unpricedRequests: 0,
    });
    expect(found.tree?.members.find((m) => m.sessionId === 'g1')).toMatchObject({
      costUsd: undefined,
      totaled: false,
    });
  });
});
