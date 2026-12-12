import { describe, expect, test } from 'bun:test';

import {
  CHUNK_RELOAD_GAP_MS,
  reloadsForMissingChunk,
  UPDATE_CHECK_EVERY_MS,
  watchForUpdates,
} from './update-watch.ts';
import type { RunningBuild, UpdateHost, UpdateState } from './update-watch.ts';

const RUNNING: RunningBuild = { build: '1.0.0+a', version: '1.0.0' };
const NEWER = { build: '1.1.0+b', version: '1.1.0' };
// A rebuild of the running release, which must count as another build.
const REBUILT = { build: '1.0.0+c', version: '1.0.0' };

const settle = () => Bun.sleep(0);

const fakeHost = (hidden = false) => {
  const state = {
    answer: RUNNING as RunningBuild | undefined,
    hidden,
    listeners: new Set<() => void>(),
    next: 0,
    periods: [] as number[],
    reads: 0,
    reloads: 0,
    scheduled: new Map<number, () => void>(),
  };
  const host: UpdateHost = {
    isHidden: () => state.hidden,
    onVisibilityChange: (listener) => {
      state.listeners.add(listener);
      return () => state.listeners.delete(listener);
    },
    readBuild: () => {
      state.reads++;
      return Promise.resolve(state.answer);
    },
    reload: () => {
      state.reloads++;
    },
    repeat: (tick, everyMs) => {
      const id = state.next++;
      state.scheduled.set(id, tick);
      state.periods.push(everyMs);
      return () => state.scheduled.delete(id);
    },
  };
  return {
    elapse: async () => {
      for (const tick of state.scheduled.values()) {
        tick();
      }
      await settle();
    },
    host,
    serve: (answer: RunningBuild | undefined) => {
      state.answer = answer;
    },
    show: async (isHidden: boolean) => {
      state.hidden = isHidden;
      for (const listener of state.listeners) {
        listener();
      }
      await settle();
    },
    state,
  };
};

const manualHost = () => {
  const state = {
    hidden: false,
    listeners: new Set<() => void>(),
    next: 0,
    pending: [] as ((answer: RunningBuild | undefined) => void)[],
    reloads: 0,
    ticks: new Map<number, () => void>(),
  };
  const host: UpdateHost = {
    isHidden: () => state.hidden,
    onVisibilityChange: (listener) => {
      state.listeners.add(listener);
      return () => state.listeners.delete(listener);
    },
    readBuild: () => {
      const read = Promise.withResolvers<RunningBuild | undefined>();
      state.pending.push(read.resolve);
      return read.promise;
    },
    reload: () => {
      state.reloads++;
    },
    repeat: (tick) => {
      const id = state.next++;
      state.ticks.set(id, tick);
      return () => state.ticks.delete(id);
    },
  };
  return {
    answer: async (answer: RunningBuild | undefined) => {
      state.pending.shift()?.(answer);
      await settle();
    },
    host,
    show: async (isHidden: boolean) => {
      state.hidden = isHidden;
      for (const listener of state.listeners) {
        listener();
      }
      await settle();
    },
    state,
    tick: async () => {
      for (const tick of state.ticks.values()) {
        tick();
      }
      await settle();
    },
  };
};

const watching = async (fake: ReturnType<typeof fakeHost>) => {
  const states: UpdateState[] = [];
  const stop = watchForUpdates(RUNNING, fake.host, (next) => states.push(next));
  await settle();
  return { states, stop };
};

describe('watchForUpdates', () => {
  test('polls on schedule while visible, pauses while hidden, resumes on show, and stops cleanly', async () => {
    const fake = fakeHost();
    const { states, stop } = await watching(fake);

    expect(UPDATE_CHECK_EVERY_MS).toBe(60_000);
    expect(fake.state.periods).toEqual([60_000]);
    expect(fake.state.reads).toBe(1);
    expect(states).toEqual([{ kind: 'current' }]);

    await fake.elapse();
    expect(fake.state.reads).toBe(2);

    await fake.show(true);
    await fake.elapse();
    expect(fake.state.scheduled.size).toBe(0);
    expect(fake.state.reads).toBe(2);

    await fake.show(false);
    expect(fake.state.scheduled.size).toBe(1);
    expect(fake.state.reloads).toBe(0);

    stop();
    expect(fake.state.scheduled.size).toBe(0);
    expect(fake.state.listeners.size).toBe(0);
  });

  test('offers a newer build or rebuild once while in use without reloading, and re-offers after rollback', async () => {
    const fake = fakeHost();
    const { states } = await watching(fake);

    fake.serve(NEWER);
    await fake.elapse();
    await fake.elapse();
    expect(fake.state.reloads).toBe(0);
    expect(states.filter(({ kind }) => kind === 'ready')).toEqual([{ kind: 'ready', ...NEWER }]);

    fake.serve(RUNNING);
    await fake.elapse();
    fake.serve(REBUILT);
    await fake.elapse();
    expect(states.map(({ kind }) => kind)).toEqual(['current', 'ready', 'current', 'ready']);
    expect(states.at(-1)).toEqual({ kind: 'ready', ...REBUILT });
  });

  test('reloads immediately on returning from background to a newer build or opening hidden', async () => {
    const fake = fakeHost();
    await watching(fake);

    await fake.show(true);
    fake.serve(NEWER);
    await fake.show(false);
    expect(fake.state.reloads).toBe(1);

    const hiddenStart = fakeHost(true);
    hiddenStart.serve(REBUILT);
    await watching(hiddenStart);
    expect(hiddenStart.state.reloads).toBe(0);
    await hiddenStart.show(false);
    expect(hiddenStart.state.reloads).toBe(1);
  });

  test('ignores missing or rejected answers and deduplicates in-flight checks without breaking polling', async () => {
    const fake = fakeHost();
    const { states } = await watching(fake);

    fake.serve(undefined);
    await fake.elapse();
    fake.host.readBuild = () => Promise.reject(new Error('offline'));
    await fake.elapse();
    expect(fake.state.reloads).toBe(0);
    expect(states).toEqual([{ kind: 'current' }]);

    let deferred = Promise.withResolvers<RunningBuild>();
    let calls = 0;
    fake.host.readBuild = () => {
      calls++;
      deferred = Promise.withResolvers<RunningBuild>();
      return deferred.promise;
    };
    await fake.elapse();
    await fake.elapse();
    expect(calls).toBe(1);

    deferred.resolve(NEWER);
    await settle();
    expect(states.at(-1)).toEqual({ kind: 'ready', ...NEWER });
  });

  test('re-checks and reloads when shown during an in-flight check, but offers deploys seen later in use', async () => {
    const manual = manualHost();
    const states: UpdateState[] = [];
    watchForUpdates(RUNNING, manual.host, (next) => states.push(next));
    await manual.answer(RUNNING);
    await manual.tick();

    // Hidden and shown while a pre-deploy check is still in flight.
    await manual.show(true);
    await manual.show(false);
    await manual.tick();
    await manual.answer(undefined);
    expect(manual.state.pending).toHaveLength(1);
    await manual.answer(NEWER);
    expect(manual.state.reloads).toBe(1);

    // After a clean return (both checks returned RUNNING), a later deploy is offered, not reloaded.
    const second = manualHost();
    const secondStates: UpdateState[] = [];
    watchForUpdates(RUNNING, second.host, (next) => secondStates.push(next));
    await second.answer(RUNNING);
    await second.tick();
    await second.show(true);
    await second.show(false);
    await second.answer(RUNNING);
    await second.answer(RUNNING);
    await second.tick();
    await second.answer(NEWER);
    expect(second.state.reloads).toBe(0);
    expect(secondStates.at(-1)).toEqual({ kind: 'ready', ...NEWER });
  });

  test('stopping ignores an in-flight newer build answer', async () => {
    const fake = fakeHost();
    const states: UpdateState[] = [];
    fake.serve(NEWER);
    const stop = watchForUpdates(RUNNING, fake.host, (next) => states.push(next));

    stop();
    await settle();

    expect(states).toEqual([]);
    expect(fake.state.reloads).toBe(0);
  });
});

const CHUNK_AT = 1_000_000;

describe('reloadsForMissingChunk', () => {
  test('reloads for a newer build or rebuild, and keeps the error on same build or offline', () => {
    expect(
      reloadsForMissingChunk({
        lastReloadAt: undefined,
        now: CHUNK_AT,
        running: RUNNING,
        server: NEWER,
      }),
    ).toBe(true);
    expect(
      reloadsForMissingChunk({
        lastReloadAt: undefined,
        now: CHUNK_AT,
        running: RUNNING,
        server: REBUILT,
      }),
    ).toBe(true);
    expect(
      reloadsForMissingChunk({
        lastReloadAt: undefined,
        now: CHUNK_AT,
        running: RUNNING,
        server: RUNNING,
      }),
    ).toBe(false);
    expect(
      reloadsForMissingChunk({
        lastReloadAt: undefined,
        now: CHUNK_AT,
        running: RUNNING,
        server: undefined,
      }),
    ).toBe(false);
  });

  test('does not reload again within CHUNK_RELOAD_GAP_MS so missing chunks cannot loop', () => {
    expect(CHUNK_RELOAD_GAP_MS).toBe(60_000);
    expect(
      reloadsForMissingChunk({
        lastReloadAt: CHUNK_AT,
        now: CHUNK_AT + 59_999,
        running: RUNNING,
        server: NEWER,
      }),
    ).toBe(false);
    expect(
      reloadsForMissingChunk({
        lastReloadAt: CHUNK_AT,
        now: CHUNK_AT + 60_000,
        running: RUNNING,
        server: NEWER,
      }),
    ).toBe(true);
  });
});
