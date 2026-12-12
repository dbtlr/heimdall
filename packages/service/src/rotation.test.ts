import { expect, test } from 'bun:test';
import { open, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { keepLogRotated, rotateLog } from './rotation.ts';
import { tempHome } from './testing.ts';

const DAY_MS = 86_400_000;
const NOW = Date.UTC(2026, 9, 6, 12, 0, 0);
const stamp = (t: number) => new Date(t).toISOString();
const STARTUP_LINES =
  '› Ignored host in .config/heimdall/hub.toml: Invalid input: expected string, received number\n';

test('rotates a 90-day-old log in place preserving inode, and keeps younger, empty, or missing logs', async () => {
  await using home = await tempHome();
  const log = join(home.path, 'hub.log');

  expect(await rotateLog({ now: NOW, path: log })).toBe('missing');

  await writeFile(log, '');
  expect(await rotateLog({ now: NOW, path: log })).toBe('kept');
  expect(await Bun.file(`${log}.1`).exists()).toBe(false);

  const young = `${stamp(NOW - 89 * DAY_MS)} Listening.\n`;
  await writeFile(log, young);
  expect(await rotateLog({ now: NOW, path: log })).toBe('kept');
  expect(await readFile(log, 'utf8')).toBe(young);
  expect(await Bun.file(`${log}.1`).exists()).toBe(false);

  const old = `${stamp(NOW - 90 * DAY_MS)} Listening.\n${stamp(NOW - DAY_MS)} Still here.\n`;
  await writeFile(log, old);
  const inode = (await stat(log)).ino;
  expect(await rotateLog({ now: NOW, path: log })).toBe('rotated');
  expect(await readFile(`${log}.1`, 'utf8')).toBe(old);
  expect(await readFile(log, 'utf8')).toBe('');
  expect((await stat(log)).ino).toBe(inode);
});

test('rotates at the size limit replacing .1 and keeps logs just under the limit', async () => {
  await using home = await tempHome();
  const log = join(home.path, 'collector.log');
  await writeFile(`${log}.1`, 'the previous copy\n');
  const text = `${stamp(NOW)} ${'x'.repeat(300)}\n`;
  await writeFile(log, text);

  expect(await rotateLog({ maxBytes: text.length + 1, now: NOW, path: log })).toBe('kept');
  expect(await rotateLog({ maxBytes: text.length, now: NOW, path: log })).toBe('rotated');
  expect(await readFile(`${log}.1`, 'utf8')).toBe(text);
  expect(await readFile(log, 'utf8')).toBe('');
});

test('handles untimestamped lines by age of the first timestamped line or by size limit', async () => {
  await using home = await tempHome();
  const log = join(home.path, 'hub.log');
  await writeFile(`${log}.1`, 'the previous copy\n');

  await writeFile(log, STARTUP_LINES);
  expect(await rotateLog({ now: NOW, path: log })).toBe('kept');
  expect(await readFile(`${log}.1`, 'utf8')).toBe('the previous copy\n');

  await writeFile(log, `${STARTUP_LINES}${stamp(NOW - DAY_MS)} Listening.\n`);
  expect(await rotateLog({ now: NOW, path: log })).toBe('kept');

  const old = `${STARTUP_LINES}${stamp(NOW - 91 * DAY_MS)} Listening.\n`;
  await writeFile(log, old);
  expect(await rotateLog({ now: NOW, path: log })).toBe('rotated');
  expect(await readFile(`${log}.1`, 'utf8')).toBe(old);
  expect(await readFile(log, 'utf8')).toBe('');

  const untimestamped = 'no timestamp here\n'.repeat(20);
  await writeFile(log, untimestamped);
  expect(await rotateLog({ maxBytes: untimestamped.length, now: NOW, path: log })).toBe('rotated');
  expect(await readFile(`${log}.1`, 'utf8')).toBe(untimestamped);
});

test('handles 64 KiB read window boundaries without misreading cut-off timestamps', async () => {
  await using home = await tempHome();
  const log = join(home.path, 'hub.log');

  const filler = `${'x'.repeat(65_535 - 10)}\n`;
  await writeFile(log, `${filler}${stamp(NOW - 91 * DAY_MS)} Listening.\n`);
  expect(await rotateLog({ now: NOW, path: log })).toBe('kept');

  await writeFile(log, `${STARTUP_LINES}${stamp(NOW - 91 * DAY_MS)} ${'x'.repeat(70_000)}\n`);
  expect(await rotateLog({ now: NOW, path: log })).toBe('rotated');
});

test('keepLogRotated rotates before resolving and an O_APPEND writer continues without NUL holes', async () => {
  await using home = await tempHome();
  const hubLog = join(home.path, 'hub.log');
  const oldHub = `${stamp(NOW - 91 * DAY_MS)} Listening.\n`;
  await writeFile(hubLog, oldHub);

  const stop = await keepLogRotated({ now: () => NOW, onError: () => {}, path: hubLog });
  await writeFile(hubLog, `${stamp(NOW)} Listening.\n`, { flag: 'a' });
  await stop();
  expect(await readFile(`${hubLog}.1`, 'utf8')).toBe(oldHub);
  expect(await readFile(hubLog, 'utf8')).toBe(`${stamp(NOW)} Listening.\n`);

  const colLog = join(home.path, 'collector.log');
  const oldCol = `${stamp(NOW - 91 * DAY_MS)} From an old build.\n`.repeat(50);
  const writer = await open(colLog, 'a');
  try {
    await writer.write(oldCol);
    expect(await rotateLog({ now: NOW, path: colLog })).toBe('rotated');
    await writer.write(`${stamp(NOW)} Sampling.\n`);
  } finally {
    await writer.close();
  }
  expect(await readFile(colLog, 'utf8')).toBe(`${stamp(NOW)} Sampling.\n`);
  expect(await readFile(`${colLog}.1`, 'utf8')).toBe(oldCol);
});
