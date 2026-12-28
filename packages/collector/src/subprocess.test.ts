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

// Waits for the descendant's go file, then says whether each inherited pipe lost its
// reader. A cancelled pipe can close a moment after the result, so it tries for about a
// second. Both waits are bounded, so a failed run leaves nothing behind. Each probe runs
// in a subshell, because macOS's shell keeps a failed echo's text and adds it to the next
// write.
const PIPE_PROBE = `trap '' PIPE
n=0
while [ ! -e "$1" ] && [ $n -lt 1000 ]; do sleep 0.01; n=$((n+1)); done
out=held err=held n=0
while [ "$out $err" != "released released" ] && [ $n -lt 100 ]; do
  (echo probe) || out=released
  (echo probe >&2) || err=released
  sleep 0.01; n=$((n+1))
done
echo "$out $err" > "$2.part" && mv "$2.part" "$2"`;

// What a file holds once it has any text. The limit is inside the test's own, so a file
// that never comes fails on the assertion that wanted it.
const written = async (path: string) => {
  const deadline = Date.now() + 3000;
  let text = '';
  while (text === '' && Date.now() < deadline) {
    // oxlint-disable-next-line no-await-in-loop -- wait for another process's write.
    await Bun.sleep(2);
    // oxlint-disable-next-line no-await-in-loop -- recheck the file.
    text = await readFile(path, 'utf8').catch(() => '');
  }
  return text.trim();
};

test('runBoundedCommand timeout and abort both release pipes inherited by a detached descendant', async () => {
  // A limit no run reaches. The test fires its timer once the descendant has started,
  // so a slow start cannot kill the child before the descendant holds the pipes.
  const timeoutMs = 123_456;
  const set = spyOn(globalThis, 'setTimeout');
  try {
    for (const mode of ['timeout', 'abort'] as const) {
      set.mockClear();
      // oxlint-disable-next-line no-await-in-loop -- one spied timer at a time.
      await using dir = await tempStateDir();
      const pidFile = join(dir.path, 'escaped-descendant');
      const go = join(dir.path, 'go');
      const outcome = join(dir.path, 'outcome');
      const controller = new AbortController();
      const pending = runBoundedCommand(
        [
          process.execPath,
          '--eval',
          "const [script, go, outcome, pidFile] = Bun.argv.slice(-4); const child = Bun.spawn({ cmd: ['/bin/sh', '-c', script, 'sh', go, outcome], detached: true, stderr: 'inherit', stdout: 'inherit' }); await Bun.write(pidFile, String(child.pid)); child.unref();",
          PIPE_PROBE,
          go,
          outcome,
          pidFile,
        ],
        { signal: controller.signal, timeoutMs },
      );
      const fire = set.mock.calls.find(([, delay]) => delay === timeoutMs)?.[0];
      let pid = 0;
      try {
        // oxlint-disable-next-line no-await-in-loop -- one mode at a time.
        pid = Number(await written(pidFile));
        expect(pid).toBeGreaterThan(0);
        const stopped = Date.now();
        if (mode === 'abort') {
          controller.abort();
        } else {
          (fire as () => void)();
        }
        // oxlint-disable-next-line no-await-in-loop -- one mode at a time.
        expect(await pending).toEqual({ kind: mode === 'abort' ? 'cancelled' : 'timed out' });
        // The descendant is still waiting for its go file, so the result did not wait for it.
        expect(Date.now() - stopped).toBeLessThan(1000);
        // oxlint-disable-next-line no-await-in-loop -- one mode at a time.
        await Bun.write(go, '');
        // oxlint-disable-next-line no-await-in-loop -- one mode at a time.
        expect(await written(outcome)).toBe('released released');
      } finally {
        if (pid > 0) {
          try {
            process.kill(pid, 'SIGKILL');
          } catch {
            /* already exited */
          }
        }
      }
    }
  } finally {
    set.mockRestore();
  }
});
