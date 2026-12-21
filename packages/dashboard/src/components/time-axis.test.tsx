import { expect, test } from 'bun:test';

import { renderToStaticMarkup } from 'react-dom/server';

import type { Tick } from '../lib/axis.ts';
import { TimeAxis } from './time-axis.tsx';

const window = { from: 0, to: 1000 };
const ticks: Tick[] = [
  { at: 0, edge: 'start', label: 'start', minor: false },
  { at: 100, edge: 'middle', label: 'crowded', minor: false },
  { at: 400, edge: 'middle', label: 'minor', minor: true },
  { at: 500, edge: 'middle', label: 'major', minor: false },
  { at: 1000, edge: 'end', label: 'now', minor: false },
];

// The class of the label that reads `label`.
const classOf = (html: string, label: string) =>
  new RegExp(`<span class="([^"]*)"[^>]*>${label}</span>`, 'u').exec(html)?.[1];

test('a narrow screen drops minor ticks and ticks that crowd an end', () => {
  const html = renderToStaticMarkup(<TimeAxis bare ticks={ticks} window={window} />);
  expect(classOf(html, 'minor')).toContain('hidden sm:block');
  expect(classOf(html, 'crowded')).toContain('hidden sm:block');
  expect(classOf(html, 'major')).not.toContain('hidden');
});

test('a compact axis, for a track in a narrow card, drops them at every width', () => {
  const html = renderToStaticMarkup(<TimeAxis bare compact ticks={ticks} window={window} />);
  expect(html).not.toContain('>minor<');
  expect(html).not.toContain('>crowded<');
  for (const label of ['start', 'major', 'now']) {
    expect(classOf(html, label)).not.toContain('hidden');
  }
});
