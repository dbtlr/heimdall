import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { join } from 'node:path';

import { sample } from '@heimdall/schema/testing';

import { countWaiting, openQueue } from './queue.ts';
import { tempStateDir } from './testing/fixtures.ts';

test('returns samples oldest first, deduplicates timestamps, removes through a time, and creates nested stateDir', async () => {
  await using dir = await tempStateDir();
  const stateDir = join(dir.path, 'nested', 'heimdall');
  const queue = await openQueue({ capacity: 10, stateDir });
  queue.append(sample(3000));
  queue.append(sample(1000));
  queue.append({ ...sample(1000), uptimeSeconds: 1 });
  queue.append(sample(2000));

  expect(queue.oldest(2)).toEqual([sample(1000), sample(2000)]);
  expect(queue.oldest(10)).toEqual([sample(1000), sample(2000), sample(3000)]);

  queue.removeThrough(2000);
  expect(queue.oldest(10)).toEqual([sample(3000)]);
  queue.close();
});

test('enforces capacity by evicting oldest arrivals even after clock step-back', async () => {
  await using dir = await tempStateDir();
  const q1 = await openQueue({ capacity: 2, stateDir: join(dir.path, 'a') });
  for (const t of [1000, 2000, 3000]) {
    q1.append(sample(t));
  }
  expect(q1.oldest(10)).toEqual([sample(2000), sample(3000)]);
  q1.close();

  const q2 = await openQueue({ capacity: 2, stateDir: join(dir.path, 'b') });
  q2.append(sample(5000));
  q2.append(sample(6000));
  q2.append(sample(1000));
  expect(q2.oldest(10)).toEqual([sample(1000), sample(6000)]);
  q2.close();
});

test('persists across restarts and discards unreadable or corrupt JSON rows', async () => {
  await using dir = await tempStateDir();
  const first = await openQueue({ capacity: 10, stateDir: dir.path });
  first.append({ ...sample(1000), disks: [] });
  first.append(sample(2000));
  first.append(sample(3000));
  first.close();

  using raw = new Database(join(dir.path, 'queue.sqlite'));
  raw.run("UPDATE samples SET sample = '{truncated' WHERE t = 2000");

  const second = await openQueue({ capacity: 10, stateDir: dir.path });
  expect(second.oldest(10)).toEqual([sample(3000)]);
  expect(second.oldest(10)).toEqual([sample(3000)]);
  second.close();
});

test('countWaiting counts open and closed queues without blocking, and creates nothing when absent', async () => {
  await using dir = await tempStateDir();
  expect(await countWaiting(join(dir.path, 'absent'))).toBeUndefined();
  expect(await Bun.file(join(dir.path, 'absent')).exists()).toBe(false);

  const queue = await openQueue({ capacity: 10, stateDir: dir.path });
  queue.append(sample(1000));
  queue.append(sample(2000));
  expect(await countWaiting(dir.path)).toBe(2);
  queue.append(sample(3000));
  expect(await countWaiting(dir.path)).toBe(3);
  queue.close();

  expect(await countWaiting(dir.path)).toBe(3);
});
