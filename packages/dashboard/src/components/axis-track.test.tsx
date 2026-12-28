import { describe, expect, test } from 'bun:test';

import { renderToStaticMarkup } from 'react-dom/server';

import type { AxisStretch } from '../server/activity-types.ts';
import { HarnessMark, SessionStretches } from './axis-track.tsx';

const WINDOW = { from: 0, to: 100 };
const stretch = (harness: string, startedAt: number, endedAt: number): AxisStretch => ({
  endedAt,
  harness,
  startedAt,
});

// Which row, from the top, holds each Harness's bars on a strip of `stretches`.
const rowsOf = (stretches: AxisStretch[]) => {
  const html = renderToStaticMarkup(<SessionStretches stretches={stretches} window={WINDOW} />);
  return html
    .split('data-harness-row')
    .slice(1)
    .map((row) => [...row.matchAll(/data-stretch="([^"]+)"/gu)].map(([, harness]) => harness));
};

// Which rows of a Harness's legend mark are filled, from the top.
const filled = (harness: string) =>
  renderToStaticMarkup(<HarnessMark harness={harness} />)
    .split('<i')
    .slice(1)
    .map((row) => row.includes('background-color'));

describe('SessionStretches', () => {
  test('Harnesses that run at once each keep a row of their own, in the legend’s order', () => {
    expect(
      rowsOf([
        stretch('codex', 10, 60),
        stretch('claude-code', 20, 40),
        stretch('antigravity', 30, 50),
        stretch('codex', 70, 80),
      ]),
    ).toEqual([['antigravity'], ['claude-code'], ['codex', 'codex']]);
  });

  test('a Harness that runs alone keeps the row it has on every other lane', () => {
    expect(rowsOf([stretch('codex', 10, 60)])).toEqual([[], [], ['codex']]);
  });

  test('a Harness without a color of its own draws behind the rows and hides none of them', () => {
    const html = renderToStaticMarkup(
      <SessionStretches
        stretches={[stretch('claude-code', 20, 40), stretch('opencode', 10, 60)]}
        window={WINDOW}
      />,
    );
    const other = html.indexOf('data-stretch="opencode"');
    expect(other).toBeGreaterThan(-1);
    expect(other).toBeLessThan(html.indexOf('data-harness-row'));
  });
});

test('a legend mark fills the row its Harness has on the strip', () => {
  expect(filled('antigravity')).toEqual([true, false, false]);
  expect(filled('codex')).toEqual([false, false, true]);
});
