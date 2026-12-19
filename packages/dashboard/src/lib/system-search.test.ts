import { describe, expect, test } from 'bun:test';

import { chartLayouts, layoutChange, systemSearch } from './system-search.ts';

describe('the System chart layouts in the address', () => {
  test('CPU and memory start overlaid and the Harnesses separate, with neither written to the address', () => {
    const search = systemSearch({});
    expect(search.cpuMemory).toBeUndefined();
    expect(search.harnesses).toBeUndefined();
    expect(chartLayouts(search)).toEqual({ cpuMemory: 'overlay', harnesses: 'separate' });
  });

  test('a link keeps each group’s other choice, and an unknown value falls back to the default', () => {
    expect(chartLayouts(systemSearch({ cpuMemory: 'separate', harnesses: 'overlay' }))).toEqual({
      cpuMemory: 'separate',
      harnesses: 'overlay',
    });
    expect(chartLayouts(systemSearch({ cpuMemory: 'stacked', harnesses: 3 }))).toEqual({
      cpuMemory: 'overlay',
      harnesses: 'separate',
    });
  });

  test('changing one group in either order leaves the other group, the pin, the range and the tab as they were', () => {
    const start = systemSearch({ at: '1000', range: '6h', tab: 'vitals' });
    const cpuFirst = layoutChange(
      layoutChange(start, 'cpuMemory', 'separate'),
      'harnesses',
      'overlay',
    );
    const harnessesFirst = layoutChange(
      layoutChange(start, 'harnesses', 'overlay'),
      'cpuMemory',
      'separate',
    );
    expect(cpuFirst).toEqual(harnessesFirst);
    expect(cpuFirst).toEqual({ ...start, cpuMemory: 'separate', harnesses: 'overlay' });
    expect(layoutChange(cpuFirst, 'cpuMemory', 'overlay')).toEqual({
      ...start,
      cpuMemory: undefined,
      harnesses: 'overlay',
    });
  });
});
