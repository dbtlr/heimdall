import { expect, spyOn, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { readCommand, runBoundedCommand, runCommand } from './subprocess.ts';
import { tempStateDir } from './testing/fixtures.ts';

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('runCommand and readCommand return exit status/output, clear timers, and reject failures', async () => {
  expect(await runCommand(['/bin/sh', '-c', 'echo out; echo err >&2; exit 3'])).toEqual({
    exitCode: 3,
    kind: 'exited',
    stderr: 'err\n',
    stdout: 'out\n',
  });
  expect(
    await runCommand(['/bin/sh', '-c', 'sleep 0.02; echo done'], { timeoutMs: 5000 }),
  ).toMatchObject({ exitCode: 0, kind: 'exited', stdout: 'done\n' });

  const set = spyOn(globalThis, 'setTimeout');
  const clear = spyOn(globalThis, 'clearTimeout');
  try {
    await runCommand(['/bin/sh', '-c', 'exit 0'], { timeoutMs: 123_456 });
    const index = set.mock.calls.findIndex(([, delay]) => delay === 123_456);
    expect(index).toBeGreaterThanOrEqual(0);
    const handle: unknown = set.mock.results[index]?.value;
    expect(clear.mock.calls.map(([cleared]): unknown => cleared)).toContain(handle);
  } finally {
    set.mockRestore();
    clear.mockRestore();
  }

  const spawnErr = await runCommand(['/nonexistent/tool'])
    .then(() => undefined)
    .catch((error: unknown) => error);
  expect(spawnErr).toBeInstanceOf(Error);

  expect(await readCommand(['/bin/sh', '-c', 'echo hello'])).toBe('hello\n');
  const readErr = await readCommand(['/bin/sh', '-c', 'echo bad >&2; exit 2'])
    .then(() => undefined)
    .catch((error: unknown) => error);
  expect(readErr).toMatchObject({ message: expect.stringContaining('exited 2: bad') });
});

test('runCommand kills processes ignoring SIGTERM at timeout', async () => {
  await using dir = await tempStateDir();
  const pidFile = join(dir.path, 'pid');

  const result = await runCommand(
    ['/bin/sh', '-c', `trap '' TERM; echo $$ > ${pidFile}; while :; do :; done`],
    { timeoutMs: 50 },
  );

  expect(result).toEqual({ kind: 'timed out' });
  const pid = Number((await readFile(pidFile, 'utf8')).trim());
  const deadline = Date.now() + 1000;
  while (isAlive(pid) && Date.now() < deadline) {
    // oxlint-disable-next-line no-await-in-loop -- wait for SIGKILL reap.
    await Bun.sleep(2);
  }
  expect(isAlive(pid)).toBe(false);
});

test('runBoundedCommand enforces combined stdout+stderr budget and cancellation', async () => {
  expect(await runBoundedCommand(['/bin/sh', '-c', 'yes output'], { maxOutputBytes: 128 })).toEqual(
    { kind: 'output exceeded' },
  );
  expect(
    await runBoundedCommand(['/bin/sh', '-c', 'printf 123456789; printf 123456789 >&2'], {
      maxOutputBytes: 16,
    }),
  ).toEqual({ kind: 'output exceeded' });

  const controller = new AbortController();
  const pending = runBoundedCommand(['/bin/sleep', '30'], { signal: controller.signal });
  controller.abort();
  expect(await pending).toEqual({ kind: 'cancelled' });
});

test('runBoundedCommand kills descendants retaining pipes on timeout', async () => {
  await using dir = await tempStateDir();
  const pidFile = join(dir.path, 'descendant');
  const start = Date.now();
  const result = await runBoundedCommand(
    ['/bin/sh', '-c', `sleep 30 & echo $! > ${pidFile}; wait`],
    { timeoutMs: 80 },
  );
  expect(result).toEqual({ kind: 'timed out' });
  expect(Date.now() - start).toBeLessThan(1000);
  const pid = Number(await readFile(pidFile, 'utf8'));
  const deadline = Date.now() + 1000;
  let status = await readFile(`/proc/${String(pid)}/stat`, 'utf8').catch(() => '');
  while (status !== '' && !status.includes(') Z ') && Date.now() < deadline) {
    // oxlint-disable-next-line no-await-in-loop -- wait for SIGKILL delivery.
    await Bun.sleep(10);
    // oxlint-disable-next-line no-await-in-loop -- recheck proc status.
    status = await readFile(`/proc/${String(pid)}/stat`, 'utf8').catch(() => '');
  }
  expect(status === '' || status.includes(') Z ')).toBe(true);
});

test('runBoundedCommand timeout and abort both release pipes inherited by a detached descendant', async () => {
  await Promise.all(
    (['timeout', 'abort'] as const).map(async (mode) => {
      await using dir = await tempStateDir();
      const pidFile = join(dir.path, 'escaped-descendant');
      const controller = new AbortController();
      const started = Date.now();
      const pending = runBoundedCommand(
        [
          process.execPath,
          '--eval',
          "const child = Bun.spawn({ cmd: ['/bin/sleep', '2'], detached: true, stderr: 'inherit', stdout: 'inherit' }); await Bun.write(Bun.argv.at(-1), String(child.pid)); child.unref();",
          pidFile,
        ],
        { signal: controller.signal, timeoutMs: mode === 'timeout' ? 50 : 1000 },
      );
      if (mode === 'abort') {
        const deadline = Date.now() + 1000;
        // oxlint-disable-next-line no-await-in-loop -- wait for child pid file.
        while (!(await Bun.file(pidFile).exists()) && Date.now() < deadline) {
          // oxlint-disable-next-line no-await-in-loop -- wait for child pid file.
          await Bun.sleep(2);
        }
        expect(await Bun.file(pidFile).exists()).toBe(true);
        controller.abort();
      }
      try {
        expect(await pending).toEqual({ kind: mode === 'abort' ? 'cancelled' : 'timed out' });
        expect(Date.now() - started).toBeLessThan(1000);
      } finally {
        const pid = Number(await readFile(pidFile, 'utf8'));
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          /* already exited */
        }
      }
    }),
  );
});
