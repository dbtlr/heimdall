import { expect, test } from 'bun:test';
import {
  appendFile,
  chmod,
  mkdir,
  open,
  stat,
  symlink,
  truncate,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';

import { tempStateDir } from '../testing/fixtures.ts';
import { checkFile } from './file-check.ts';
import type { FileSystem } from './file-check.ts';

const HELLO = '5891b5b522d5df086d0ff0b110fbd9d21bb4fc7163af34d08286a2e846f6be03';
const sha = (content: string) => new Bun.CryptoHasher('sha256').update(content).digest('hex');

test('hashes regular, empty, large, and symlinked files as match, drifted, or missing', async () => {
  await using dir = await tempStateDir();
  const a = join(dir.path, 'a.conf');
  await writeFile(a, 'hello\n');
  expect(await checkFile(a, HELLO)).toBe('match');
  expect(await checkFile(a, sha('other'))).toBe('drifted');

  const empty = join(dir.path, 'empty');
  await writeFile(empty, '');
  expect(await checkFile(empty, sha(''))).toBe('match');

  const big = join(dir.path, 'big');
  const content = 'abc'.repeat(1_000_000);
  await writeFile(big, content);
  expect(await checkFile(big, sha(content))).toBe('match');

  await symlink(a, join(dir.path, 'link'));
  await symlink(join(dir.path, 'nowhere'), join(dir.path, 'dangling'));
  expect(await checkFile(join(dir.path, 'link'), HELLO)).toBe('match');
  expect(await checkFile(join(dir.path, 'link'), sha('other'))).toBe('drifted');
  expect(await checkFile(join(dir.path, 'dangling'), HELLO)).toBe('missing');
  expect(await checkFile(join(dir.path, 'gone'), HELLO)).toBe('missing');
  expect(await checkFile(join(a, 'inside'), HELLO)).toBe('missing');
});

test('marks directories, unreadable files, symlink loops, FIFOs, and devices as unreadable without opening devices', async () => {
  await using dir = await tempStateDir();
  await mkdir(join(dir.path, 'etc'));
  expect(await checkFile(join(dir.path, 'etc'), sha('x'))).toBe('unreadable');

  const secret = join(dir.path, 'secret');
  await writeFile(secret, 'hello\n');
  await chmod(secret, 0o000);
  expect(await checkFile(secret, HELLO)).toBe(process.getuid?.() === 0 ? 'match' : 'unreadable');
  await chmod(secret, 0o600);

  await symlink(join(dir.path, 'b'), join(dir.path, 'a'));
  await symlink(join(dir.path, 'a'), join(dir.path, 'b'));
  expect(await checkFile(join(dir.path, 'a'), sha('x'))).toBe('unreadable');

  const fifo = join(dir.path, 'fifo');
  await Bun.spawn(['mkfifo', fifo]).exited;
  expect(await checkFile(fifo, sha('x'))).toBe('unreadable');

  await symlink('/dev/zero', join(dir.path, 'zero'));
  const opened: string[] = [];
  const watching: FileSystem = {
    open: (...args: Parameters<typeof open>) => {
      opened.push(String(args[0]));
      return open(...args);
    },
    stat,
  };
  expect(await checkFile('/dev/zero', sha('x'), undefined, watching)).toBe('unreadable');
  expect(await checkFile(join(dir.path, 'zero'), sha('x'), undefined, watching)).toBe('unreadable');
  expect(opened).toEqual([]);
});

test('respects AbortSignal immediately and mid-hash on huge sparse files, and bounds reads on growing files', async () => {
  await using dir = await tempStateDir();
  const a = join(dir.path, 'a.conf');
  await writeFile(a, 'hello\n');
  expect(await checkFile(a, HELLO, AbortSignal.abort())).toBeUndefined();
  expect(await checkFile(a, HELLO, new AbortController().signal)).toBe('match');

  const sparse = join(dir.path, 'sparse');
  await writeFile(sparse, '');
  await truncate(sparse, 4 * 1024 * 1024 * 1024);
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 20);
  const started = performance.now();
  expect(await checkFile(sparse, sha('x'), controller.signal)).toBeUndefined();
  expect(performance.now() - started).toBeLessThan(1000);

  const growingPath = join(dir.path, 'growing');
  const content = 'hello\n'.repeat(1000);
  await writeFile(growingPath, content);
  const growing: FileSystem = {
    open: async (...args: Parameters<typeof open>) => {
      const handle = await open(...args);
      const examine = handle.stat.bind(handle);
      handle.stat = (async (...options: never[]) => {
        const size = await examine(...options);
        await appendFile(growingPath, Buffer.alloc(1024 * 1024, 1));
        return size;
      }) as typeof handle.stat;
      return handle;
    },
    stat,
  };
  expect(await checkFile(growingPath, sha(content), undefined, growing)).toBe('match');
});
