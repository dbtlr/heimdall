import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';

import userEvent from '@testing-library/user-event';
import { useState } from 'react';

import { chartLayouts, layoutChange } from '../lib/system-search.ts';
import type { ChartGroup, ChartLayout } from '../lib/system-search.ts';
import { formatClock } from '../lib/time.ts';
import { DetailAxis, SampleSlider, SystemPinLabel } from './detail-track.tsx';
import { CpuMemoryGroup, HarnessGroup, systemTrack } from './system-chart-groups.tsx';
import { BUCKET, detail, FROM, MINUTE, NOW, PEAK } from './system-charts.fixture.ts';
import { settle, show, useDocument } from './ui/test-dom.ts';

useDocument();

// Happy DOM has no layout. Give the plots and pointer events the same track.
let restoreBounds: () => void;
beforeAll(() => {
  const bounds = spyOn(HTMLDivElement.prototype, 'getBoundingClientRect').mockImplementation(
    () => new DOMRect(0, 0, 720, 100),
  );
  restoreBounds = () => bounds.mockRestore();
});
afterAll(() => restoreBounds());

const DETAIL = detail();
const TRACK = systemTrack(DETAIL, 'UTC');

type State = {
  at: number | undefined;
  cpuMemory: 'separate' | undefined;
  harnesses: 'overlay' | undefined;
};

// The System page's charts with the route's state kept in memory: the pin and
// each group's layout, changed as the route changes them in the address.
function Page({ onState, start }: { onState: (state: State) => void; start: State }) {
  const [state, setState] = useState(start);
  const update = (next: State) => {
    setState(next);
    onState(next);
  };
  const layouts = chartLayouts(state);
  const onLayout = (group: ChartGroup, layout: ChartLayout) => {
    update(layoutChange(state, group, layout));
  };
  return (
    <DetailAxis
      at={state.at}
      onSelect={(at) => {
        update({ ...state, at });
      }}
      selected={state.at}
      window={TRACK.window}
    >
      <CpuMemoryGroup
        colors={{ cpu: 'var(--plot)', memory: 'var(--series-1)' }}
        detail={DETAIL}
        frame="card"
        heights={{ overlay: 150, separate: [120, 96] }}
        layout={layouts.cpuMemory}
        onLayout={(layout) => {
          onLayout('cpuMemory', layout);
        }}
        track={TRACK}
      />
      <HarnessGroup
        detail={DETAIL}
        frame="card"
        layout={layouts.harnesses}
        onLayout={(layout) => {
          onLayout('harnesses', layout);
        }}
        track={TRACK}
      />
      <SampleSlider>
        <SystemPinLabel range="6h" />
      </SampleSlider>
    </DetailAxis>
  );
}

const render = (start: State) => {
  const states: State[] = [];
  const page = show(<Page onState={(state) => states.push(state)} start={start} />);
  return { page, states };
};

const choice = (page: HTMLElement, group: string, layout: string) => {
  const radio = [...page.querySelectorAll(`[aria-label="${group}"] [role="radio"]`)].find(
    (element) => element.textContent === layout,
  );
  if (!(radio instanceof HTMLElement)) {
    throw new Error(`no ${layout} in ${group}`);
  }
  return radio;
};

const layoutOf = (page: HTMLElement, group: string) =>
  page.querySelector(`[data-chart-group="${group}"]`)?.getAttribute('data-layout');

const readings = (page: HTMLElement) =>
  [...page.querySelectorAll('[data-reading]')].map((element) => element.textContent);

describe('each chart group’s layout', () => {
  test('changes on its own in either order, keeping the other group’s choice and the pin', async () => {
    const pinned = { at: PEAK + MINUTE, cpuMemory: undefined, harnesses: undefined };
    const cpuFirst = render(pinned);
    await userEvent.click(choice(cpuFirst.page, 'CPU and memory layout', 'Separate'));
    await userEvent.click(choice(cpuFirst.page, 'Harness process layout', 'Overlay'));
    await settle();
    const harnessesFirst = render(pinned);
    await userEvent.click(choice(harnessesFirst.page, 'Harness process layout', 'Overlay'));
    await userEvent.click(choice(harnessesFirst.page, 'CPU and memory layout', 'Separate'));
    await settle();
    for (const { page, states } of [cpuFirst, harnessesFirst]) {
      expect(layoutOf(page, 'cpu-memory')).toBe('separate');
      expect(layoutOf(page, 'harnesses')).toBe('overlay');
      expect(states.at(-1)).toEqual({
        at: PEAK + MINUTE,
        cpuMemory: 'separate',
        harnesses: 'overlay',
      });
      expect(readings(page)[0]).toBe('72% avg · 55–96% low–high');
    }
  });
});

// Where `t` sits on a 720 px track: 72 five-minute buckets, 10 px each.
const xOf = (t: number) => ((t - FROM) / (NOW - FROM)) * 720;

describe('scrubbing the shared axis', () => {
  test('a drag moves every reading with the pointer and its release pins the time under it', async () => {
    const { page, states } = render({ at: undefined, cpuMemory: undefined, harnesses: undefined });
    const tracks = [...page.querySelectorAll<HTMLElement>('[data-detail-track]')];
    for (const track of tracks) {
      track.setPointerCapture = () => undefined;
    }
    const [first] = tracks;
    if (first === undefined) {
      throw new Error('no track');
    }
    const pointer = (type: string, t: number) =>
      first.dispatchEvent(
        new PointerEvent(type, { bubbles: true, button: 0, clientX: xOf(t), pointerId: 1 }),
      );
    pointer('pointerdown', FROM + 30 * MINUTE + MINUTE);
    pointer('pointermove', PEAK + MINUTE);
    await settle();
    const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    const slider = page.querySelector('[role="slider"]');
    expect(slider?.textContent).toBe(formatClock(PEAK + MINUTE, zone));
    expect(readings(page)[0]).toBe('72% avg · 55–96% low–high');
    expect(states).toEqual([]);
    pointer('pointerup', PEAK + 2 * MINUTE);
    await settle();
    expect(states.at(-1)?.at).toBeCloseTo(PEAK + 2 * MINUTE, -3);
    expect(slider?.textContent).toBe(formatClock(PEAK + 2 * MINUTE, zone));
    expect(readings(page)[0]).toBe('72% avg · 55–96% low–high');
  });

  test('the arrow keys step the pin a bucket from where it stands, and End pins the newest time', async () => {
    const { page, states } = render({
      at: PEAK + BUCKET + MINUTE,
      cpuMemory: undefined,
      harnesses: undefined,
    });
    const slider = page.querySelector<HTMLElement>('[role="slider"]');
    const press = (key: string) =>
      slider?.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key }));
    press('ArrowLeft');
    await settle();
    expect(states.at(-1)?.at).toBe(PEAK + MINUTE);
    expect(readings(page)[0]).toBe('72% avg · 55–96% low–high');
    press('End');
    await settle();
    expect(states.at(-1)?.at).toBe(NOW);
    expect(readings(page)[0]).toBe('Asleep');
  });
});
