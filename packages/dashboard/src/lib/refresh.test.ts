import { describe, expect, test } from 'bun:test';

import { isLoadRunning, keepRefreshing, REFRESH_EVERY_MS } from './refresh.ts';
import type { RefreshHost } from './refresh.ts';

// A host whose clock and visibility a test moves by hand.
const fakeHost = (hidden = false) => {
  const state = {
    hidden,
    listeners: new Set<() => void>(),
    next: 0,
    scheduled: new Map<number, { everyMs: number; tick: () => void }>(),
  };
  const host: RefreshHost = {
    isHidden: () => state.hidden,
    onVisibilityChange: (listener) => {
      state.listeners.add(listener);
      return () => state.listeners.delete(listener);
    },
    repeat: (tick, everyMs) => {
      const id = state.next++;
      state.scheduled.set(id, { everyMs, tick });
      return () => state.scheduled.delete(id);
    },
  };
  return {
    elapse: () => {
      for (const { tick } of state.scheduled.values()) {
        tick();
      }
    },
    host,
    listening: () => state.listeners.size,
    periods: () => [...state.scheduled.values()].map(({ everyMs }) => everyMs),
    running: () => state.scheduled.size,
    show: (isHidden: boolean) => {
      state.hidden = isHidden;
      for (const listener of state.listeners) {
        listener();
      }
    },
  };
};

describe('keepRefreshing', () => {
  test('refreshes every 15 seconds while visible, pauses when hidden, and refreshes on return', () => {
    const fake = fakeHost();
    let refreshes = 0;

    keepRefreshing(() => refreshes++, fake.host, { isPending: () => false });
    expect(REFRESH_EVERY_MS).toBe(15_000);
    expect(fake.periods()).toEqual([15_000]);
    expect(refreshes).toBe(0);

    fake.elapse();
    expect(refreshes).toBe(1);

    fake.show(true);
    expect(fake.running()).toBe(0);
    fake.elapse();
    expect(refreshes).toBe(1);

    fake.show(false);
    expect(refreshes).toBe(2);
    expect(fake.running()).toBe(1);

    fake.elapse();
    expect(refreshes).toBe(3);
  });

  test('starts paused when opened hidden, ignores redundant visible events, and stops cleanly', () => {
    const hidden = fakeHost(true);
    let refreshes = 0;
    const stopHidden = keepRefreshing(() => refreshes++, hidden.host, { isPending: () => false });
    expect(hidden.running()).toBe(0);

    hidden.show(false);
    expect(refreshes).toBe(1);
    expect(hidden.running()).toBe(1);

    // Already visible: no duplicate timer or extra refresh.
    hidden.show(false);
    expect(refreshes).toBe(1);
    expect(hidden.running()).toBe(1);

    stopHidden();
    expect(hidden.running()).toBe(0);
    expect(hidden.listening()).toBe(0);
  });

  test('skips ticks while a previous load is pending and resumes once idle', () => {
    const fake = fakeHost();
    let pending = true;
    let refreshes = 0;
    keepRefreshing(() => refreshes++, fake.host, { isPending: () => pending });

    fake.elapse();
    fake.elapse();
    expect(refreshes).toBe(0);

    pending = false;
    fake.elapse();
    expect(refreshes).toBe(1);
  });

  test('does not refresh on showing the page while a load is pending', () => {
    const fake = fakeHost();
    let refreshes = 0;
    keepRefreshing(() => refreshes++, fake.host, { isPending: () => true });
    fake.show(true);
    fake.show(false);

    expect(refreshes).toBe(0);
    expect(fake.running()).toBe(1);
  });
});

describe('isLoadRunning', () => {
  test('reflects router loading, background match loaders, and idle state', () => {
    expect(isLoadRunning({ isLoading: true, matches: [{ isFetching: false }] })).toBe(true);
    expect(
      isLoadRunning({
        isLoading: false,
        matches: [{ isFetching: false }, { isFetching: 'loader' }],
      }),
    ).toBe(true);
    expect(isLoadRunning({ isLoading: false, matches: [{ isFetching: false }] })).toBe(false);
  });
});
