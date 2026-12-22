import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, isAbsolute } from 'node:path';

import { mockProcess } from '@loomcli/testing';
import type { MockTerminal } from '@loomcli/testing';

import { app } from '../application.ts';

const LISTENING = /Listening on (?<url>http:\/\/\S+)/u;
const POLL_MS = 10;

// Throws unless `cwd` is `home` or inside it: Loom walks up from the working
// directory, and outside HOME it walks to `/`, where a real configuration file
// could be found.
const assertInside = (cwd: string, home: string) => {
  const path = relative(home, cwd);
  if (path.startsWith('..') || isAbsolute(path)) {
    throw new Error(`Test working directory ${cwd} is outside HOME ${home}`);
  }
};

// Runs the Hub command line in-process and captures what it prints, stdout as
// text and as the bytes written. Once `serve` logs the address it listens on,
// `whileServing` runs against that address and the run is cancelled; a safety
// timeout cancels it after a few seconds anyway. HOME is a fresh directory
// unless `env` names one, so `serve` never rotates a real log, and the working
// directory is that HOME unless `cwd` names one, so the lookup never finds a
// configuration file above this checkout. The price source is `off` unless
// `env` names one, or `configuredPriceSource` leaves it to the configuration
// file, which must then name a list the test serves: no run reaches the real
// price list. `terminal`
// stands in for the process's own, so output does not depend on where the
// tests run; without it, no stream is a terminal. The run is interrupted when
// `stop` aborts.
export const invoke = async (
  argv: string[],
  {
    cwd,
    env = {},
    configuredPriceSource = false,
    stdin,
    stop,
    terminal,
    whileServing,
  }: {
    cwd?: string | undefined;
    env?: Record<string, string>;
    configuredPriceSource?: boolean;
    // What is piped to it.
    stdin?: string;
    stop?: AbortSignal;
    // With `keys`, what an operator types at it.
    terminal?: (MockTerminal & { keys?: readonly string[] }) | undefined;
    whileServing?: (hub: URL) => Promise<void>;
  } = {},
) => {
  const controller = new AbortController();
  const safety = setTimeout(() => controller.abort(), 5000);
  const home = await mkdtemp(join(tmpdir(), 'heimdall-hub-home-'));
  const effectiveHome = env.HOME ?? home;
  const effectiveCwd = cwd ?? effectiveHome;
  assertInside(effectiveCwd, effectiveHome);
  const facts = {
    argv,
    cwd: effectiveCwd,
    env: { HOME: home, ...(configuredPriceSource ? {} : { HEIMDALL_PRICE_SOURCE: 'off' }), ...env },
  };
  const mock = mockProcess(
    stdin === undefined
      ? { ...facts, ...(terminal === undefined ? {} : { terminal }) }
      : { ...facts, stdin },
  );
  let serving: Promise<void> | undefined;
  // The mock records output without events, so poll it for the address.
  const watch = setInterval(() => {
    const url = LISTENING.exec(mock.stdout.text)?.groups?.url;
    if (url !== undefined && serving === undefined) {
      serving = (async () => {
        try {
          await whileServing?.(new URL(url));
        } finally {
          controller.abort();
        }
      })();
    }
  }, POLL_MS);
  try {
    const code = await app.run({
      process: mock,
      signal: stop === undefined ? controller.signal : AbortSignal.any([controller.signal, stop]),
    });
    await serving;
    const { text } = mock.stdout;
    return { bytes: Buffer.from(text), code, stderr: mock.stderr.text, stdout: text };
  } finally {
    clearInterval(watch);
    clearTimeout(safety);
    await rm(home, { force: true, recursive: true });
  }
};

// A configuration file in a fresh directory that removes itself when disposed.
export const configFile = async (lines: string[]) => {
  const dir = await mkdtemp(join(tmpdir(), 'heimdall-hub-'));
  const path = join(dir, 'hub.toml');
  await writeFile(path, lines.join('\n'));
  return { path, [Symbol.asyncDispose]: () => rm(dir, { force: true, recursive: true }) };
};

// The Hub's configuration file for the database `db`, listening on a free
// port, with `database` lines added to its `[database]` table.
export const hubConfig = (db: { url: URL }, database: string[] = []) =>
  configFile([
    'host = "127.0.0.1"',
    'port = 0',
    '[database]',
    `url = "${db.url.href}"`,
    ...database,
  ]);

export const configArgs = (config: { path: string }) => ['--config', config.path];
