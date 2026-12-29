import { describe, expect, mock, spyOn, test } from 'bun:test';

import userEvent from '@testing-library/user-event';
import { renderToStaticMarkup } from 'react-dom/server';

import { sessionSearch } from '../lib/session-search.ts';
import { agentLanes } from '../lib/session.ts';
import type { SessionRequest, SessionView } from '../server/session-view-types.ts';
import { SessionCost } from './session-cost.tsx';
import { SessionTimeline } from './session-timeline.tsx';
import { SessionTrace } from './session-trace.tsx';
import { settle, show, useDocument } from './ui/test-dom.ts';

useDocument();

const T0 = Date.UTC(2026, 9, 13, 16);

const request = (requestId: string, minutes: number): SessionRequest => ({
  agentId: undefined,
  at: T0 + minutes * 60_000,
  cacheReadCostUsd: 0,
  cacheReadTokens: 0,
  cacheWriteCostUsd: 0,
  cacheWriteTokens: 0,
  contextTokens: 0,
  contextWindow: undefined,
  costUsd: 0.25,
  inputCostUsd: 0.25,
  inputTokens: 1000,
  interrupted: false,
  model: 'opus',
  outputCostUsd: 0,
  outputTokens: 0,
  requestId,
  skill: undefined,
  stopReason: 'end_turn',
});

const VIEW: SessionView = {
  agents: [],
  branch: undefined,
  bucketMs: 60_000,
  conversations: [],
  cpu: [],
  cwd: undefined,
  endedAt: T0 + 10 * 60_000,
  harness: 'claude-code',
  harnessVersion: undefined,
  launch: {
    effectiveRole: undefined,
    effectiveSeat: undefined,
    launcher: undefined,
    role: undefined,
    roleClass: 'main',
    roleSource: undefined,
    seat: undefined,
    tree: undefined,
  },
  processes: [],
  project: undefined,
  requests: [request('r1', 0), request('r2', 10)],
  sessionId: 's1',
  source: 'claude-code',
  startedAt: T0,
  stretches: [],
  system: 'server-1',
  toolCalls: [],
  totals: {
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0.5,
    inputTokens: 2000,
    mainRequests: 2,
    outputTokens: 0,
    pricedCostUsd: 0.5,
    requests: 2,
    unpricedRequests: 0,
  },
};

describe('the selected request', () => {
  test('selecting a Trace row selects its request and stays on the Trace', async () => {
    const go = mock();
    const page = show(
      <SessionTrace
        go={go}
        lanes={agentLanes(VIEW)}
        search={sessionSearch({ request: 'r1', tab: 'trace' })}
        view={VIEW}
      />,
    );
    const rows = page.querySelectorAll('button[aria-pressed]');
    expect([...rows].map((row) => row.getAttribute('aria-pressed'))).toEqual(['true', 'false']);
    const second = rows[1];
    if (!(second instanceof HTMLElement)) {
      throw new TypeError('The second request has no row to select.');
    }
    await userEvent.click(second);
    expect(go).toHaveBeenCalledWith({ request: 'r2' });
  });

  test('the Cost tab names the request selected elsewhere, with a way to it in Timeline and Trace', () => {
    const html = renderToStaticMarkup(
      <SessionCost
        go={() => {}}
        lanes={agentLanes(VIEW)}
        search={sessionSearch({ request: 'r2', tab: 'cost' })}
        view={VIEW}
      />,
    );
    expect(html).toMatch(/Selected request[\s\S]*?Main[\s\S]*?\$0\.25/u);
    expect(html).toContain('Inspect in Timeline');
    expect(html).toContain('Show in Trace');
  });
});

test('By model gives a model with no list price no share, since its cost is unknown', () => {
  const unpriced = {
    ...request('r3', 20),
    costUsd: undefined,
    inputCostUsd: undefined,
    model: 'mystery-model',
  };
  const view: SessionView = {
    ...VIEW,
    requests: [...VIEW.requests, unpriced],
    totals: { ...VIEW.totals, costUsd: undefined, requests: 3, unpricedRequests: 1 },
  };
  const text = renderToStaticMarkup(
    <SessionCost
      go={() => {}}
      lanes={agentLanes(view)}
      search={sessionSearch({ tab: 'cost' })}
      view={view}
    />,
  ).replaceAll(/<[^>]+>/gu, ' ');
  expect(text).toMatch(/mystery-model\s+No list price\s+1 requests, unpriced/u);
});

test('the Cost tab of a Session with no priced request names no amount for what it paid for', () => {
  const unpriced: SessionRequest = { ...request('r1', 0), costUsd: undefined };
  const view: SessionView = {
    ...VIEW,
    requests: [unpriced],
    totals: {
      ...VIEW.totals,
      costUsd: undefined,
      pricedCostUsd: 0,
      requests: 1,
      unpricedRequests: 1,
    },
  };
  const html = renderToStaticMarkup(
    <SessionCost
      go={() => {}}
      lanes={agentLanes(view)}
      search={sessionSearch({ tab: 'cost' })}
      view={view}
    />,
  );
  expect(html).toContain('What the cost paid for');
  expect(html).toContain('No list price, so there is no cost to split.');
  expect(html).not.toContain('$0.00');
});

test('the Cost tab splits a cost its requests show, before the Session totals catch up with a new price', () => {
  const view: SessionView = {
    ...VIEW,
    totals: { ...VIEW.totals, costUsd: undefined, pricedCostUsd: 0, unpricedRequests: 2 },
  };
  const html = renderToStaticMarkup(
    <SessionCost
      go={() => {}}
      lanes={agentLanes(view)}
      search={sessionSearch({ tab: 'cost' })}
      view={view}
    />,
  );
  expect(html).toContain('What the $0.50 paid for');
  expect(html).not.toContain('No list price');
});

test.each([
  ['Timeline', SessionTimeline],
  ['Cost', SessionCost],
  ['Trace', SessionTrace],
])('the %s tab has no Tab stop without a name', async (_name, Tab) => {
  // This document lays nothing out, and a chart draws nothing until it has a size.
  const size = spyOn(HTMLDivElement.prototype, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 0, 1000, 190),
  );
  const page = show(
    <Tab go={() => {}} lanes={agentLanes(VIEW)} search={sessionSearch({})} view={VIEW} />,
  );
  await settle();
  size.mockRestore();
  expect(page.querySelector('svg.recharts-surface') !== null).toBe(Tab !== SessionTrace);
  // A control is named by its text too, and anything else, such as a chart, only by a label.
  const unnamed = [
    ...page.querySelectorAll('a[href], button, input, summary, [tabindex="0"]'),
  ].filter(
    (stop) =>
      stop.getAttribute('tabindex') !== '-1' &&
      !stop.hasAttribute('aria-label') &&
      !stop.hasAttribute('aria-labelledby') &&
      !(stop.matches('a, button, summary') && stop.textContent?.trim() !== ''),
  );
  expect(unnamed.map((stop) => stop.outerHTML.slice(0, 200))).toEqual([]);
});
