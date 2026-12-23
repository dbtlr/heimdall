import { expect, test } from 'bun:test';
import { mkdir, open, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { tempHome } from '@heimdall/service/testing';

import { CLI_ACTOR } from './change-records.ts';
import { startDeliveryTest } from './delivery-test.ts';
import { invoke } from './testing/cli.ts';
import { stubNtfy, TOPIC } from './testing/ntfy.ts';
import { migratedDatabase } from './testing/postgres.ts';

const TOKEN = 'tk_s3cretOne';
const NEW_TOKEN = 'tk_s3cretTwo';
const FAILING_SINCE = '2026-10-06T11:00:00.000Z';

const deliverySection = (server: { url: URL }) => [
  '[delivery]',
  `url = "${server.url.href}"`,
  `topic = "${TOPIC}"`,
  `token = "${TOKEN}"`,
  'dashboard = "https://dashboard.example/"',
];

// The account of a Hub on its own database, whose hub.toml has `lines`. What every
// command printed is in `said`, so a test can check that none holds a secret.
const account = async (lines: string[]) => {
  const db = await migratedDatabase();
  const home = await tempHome();
  const dir = join(home.path, '.config', 'heimdall');
  await mkdir(dir, { recursive: true });
  const configure = (next: string[]) =>
    writeFile(
      join(dir, 'hub.toml'),
      ['host = "127.0.0.1"', 'port = 0', '[database]', `url = "${db.url.href}"`, ...next].join(
        '\n',
      ),
    );
  await configure(lines);
  const said: string[] = [];
  return {
    configure,
    db,
    home: home.path,
    run: async (argv: string[], options: Parameters<typeof invoke>[1] = {}) => {
      const result = await invoke(argv, { ...options, env: { HOME: home.path } });
      said.push(result.stdout, result.stderr);
      return result;
    },
    said,
    [Symbol.asyncDispose]: async () => {
      await db[Symbol.asyncDispose]();
      await home[Symbol.asyncDispose]();
    },
  };
};

const failingRun = async (db: { sql: Bun.SQL }) => {
  const [row]: { failing_since: Date | null }[] =
    await db.sql`SELECT failing_since FROM delivery_status`;
  return row?.failing_since?.toISOString() ?? null;
};

test('delivery test imports the section, sends through the stored channel, and names its version', async () => {
  using ntfy = stubNtfy();
  await using hub = await account(deliverySection(ntfy.server));
  await hub.db.sql`UPDATE delivery_status SET failing_since = ${FAILING_SINCE}`;

  const { code, stderr, stdout } = await hub.run(['delivery', 'test']);

  expect(code).toBe(0);
  expect(stderr).toContain('Imported the [delivery] section');
  expect(stdout).toContain(
    `Sent a test message through ${ntfy.server.url.host}, by version 1 of the stored delivery settings.`,
  );
  expect(ntfy.received).toMatchObject([
    { authorization: `Bearer ${TOKEN}`, body: { priority: 2, topic: TOPIC } },
  ]);
  expect(await failingRun(hub.db)).toBeNull();
  expect(await hub.db.sql`SELECT actor_kind, outcome FROM change_records ORDER BY id`).toEqual([
    { actor_kind: 'cli', outcome: 'applied' },
  ]);
});

test('delivery set stores secrets from standard input, a file, or a hidden prompt, and nothing prints one', async () => {
  using ntfy = stubNtfy();
  await using hub = await account(['[conditions]']);
  const early = await hub.run(['delivery', 'set', '--on']);
  expect(early.stderr).toContain('found no [delivery] section');
  await hub.run(['serve'], { whileServing: async () => {} });

  const tokenFile = join(hub.home, 'token');
  await writeFile(tokenFile, `${TOKEN}\n`);
  const channel = [
    '--server',
    ntfy.server.url.href,
    '--topic-from',
    '-',
    '--token-from',
    tokenFile,
  ];
  const set = await hub.run(
    ['delivery', 'set', ...channel, '--dashboard', 'https://dashboard.example', '--on'],
    { stdin: `${TOPIC}\n` },
  );
  expect(set.stderr).toContain('Created the key file');
  expect(set.stdout).toContain('Stored version 2 of the delivery settings.');
  await hub.run(['delivery', 'test']);

  const typed = await hub.run(['delivery', 'set', '--token-from', '-'], {
    terminal: { columns: 100, keys: [`${NEW_TOKEN}\r`], rows: 30 },
  });
  expect(typed.code).toBe(0);
  await hub.run(['delivery', 'test']);
  expect(ntfy.received).toMatchObject([
    { authorization: `Bearer ${TOKEN}`, body: { topic: TOPIC } },
    { authorization: `Bearer ${NEW_TOKEN}`, body: { topic: TOPIC } },
  ]);

  const moved = await hub.run(['delivery', 'set', '--server', 'https://other.example']);
  expect(moved.code).toBe(1);
  expect(moved.stderr).toContain('Enter the topic again.');
  const misplaced = await hub.run(['delivery', 'set', '--token-from', NEW_TOKEN]);
  expect(misplaced.stderr).toContain('Could not read the file for the access token.');
  const both = await hub.run(['delivery', 'set', '--topic-from', '-', '--token-from', '-'], {
    stdin: TOPIC,
  });
  expect(both.stderr).toContain('Standard input holds one secret.');

  const off = await hub.run(['delivery', 'set', '--off']);
  expect(off.stdout).toContain('Stored version 4');
  expect((await hub.run(['delivery', 'test'])).stderr).toContain('Delivery is off in version 4');

  const shown = await hub.run(['settings', 'show']);
  expect(shown.stdout).toContain('channel.topic is set (set by the local CLI');
  expect(shown.stdout).toContain('on = false');
  const exported = await hub.run(['settings', 'export']);
  expect(exported.stdout).toContain('# The topic and token are left out.');
  expect(exported.stdout).toContain('# [delivery]');
  expect(Bun.TOML.parse(exported.stdout)).toEqual({ prices: { source: 'off' } });
  await hub.run(['delivery', 'set', '--on']);
  expect(Bun.TOML.parse((await hub.run(['settings', 'export'])).stdout)).toEqual({
    delivery: { dashboard: 'https://dashboard.example', url: ntfy.server.url.origin },
    prices: { source: 'off' },
  });
  for (const secret of [TOPIC, TOKEN, NEW_TOKEN]) {
    expect(hub.said.join('\n')).not.toContain(secret);
  }
});

test('a secret asked for while the server was another one is not stored, and reaches no server', async () => {
  using first = stubNtfy();
  using second = stubNtfy();
  await using hub = await account(deliverySection(first.server));
  // It imports the section, so version 0 becomes 1 in the command that asked at 0.
  const pipe = join(hub.home, 'typed-token');
  await Bun.spawn(['mkfifo', pipe]).exited;
  // Opening the pipe waits until the command reads it, as an open prompt does.
  const typing = async (secret: string, meanwhile: () => Promise<unknown>) => {
    const asked = hub.run(['delivery', 'set', '--token-from', pipe]);
    const answer = await open(pipe, 'w');
    await meanwhile();
    await answer.write(secret);
    await answer.close();
    return asked;
  };
  const kept = await typing(TOKEN, () => Promise.resolve());
  expect(kept.stderr).toContain('Imported the [delivery] section');
  expect(kept.code).toBe(0);

  const move = ['--server', second.server.url.href, '--topic-from', '-', '--remove-token'];
  const late = await typing(NEW_TOKEN, () =>
    hub.run(['delivery', 'set', ...move], { stdin: TOPIC }),
  );
  expect(late.code).toBe(1);
  expect(late.stderr).toContain(
    'Nothing was stored, because the delivery settings changed meanwhile.',
  );
  await hub.run(['delivery', 'test']);
  expect(first.received).toEqual([]);
  expect(second.received.map(({ authorization }) => authorization)).toEqual([null]);
  expect(hub.said.join('\n')).not.toContain(NEW_TOKEN);
});

test('settings export leaves out a server with a path, which an older Hub would take a placeholder for', async () => {
  await using hub = await account(
    deliverySection({ url: new URL('https://home.example/push-Zq84/') }),
  );
  const { stdout } = await hub.run(['settings', 'export']);
  expect(stdout).toContain('# The topic and token are left out.');
  expect(stdout).toContain('# The address of the ntfy server is left out too');
  expect(Bun.TOML.parse(stdout)).toEqual({
    delivery: { dashboard: 'https://dashboard.example' },
  });
  expect(stdout).not.toContain('Zq84');
});

test('settings apply manages the channel, delivery set names the manager, and settings release ends the one lock', async () => {
  using ntfy = stubNtfy();
  await using hub = await account(deliverySection(ntfy.server));
  const topicFile = join(hub.home, 'topic');
  await writeFile(topicFile, TOPIC);
  await hub.run(['serve'], { whileServing: async () => {} });
  await hub.configure([
    '[delivery_secrets]',
    `server = "${ntfy.server.url.origin}"`,
    `topic_file = "${topicFile}"`,
  ]);
  const document = join(hub.home, 'document.toml');
  await writeFile(
    document,
    [
      '[managed.delivery.channel]',
      `server = "${ntfy.server.url.origin}"`,
      'topic = { localFile = true }',
    ].join('\n'),
  );

  const applied = await hub.run(['settings', 'apply', document, '--manager', 'fleet-1']);
  expect(applied.stdout).toContain(
    'delivery.channel.topic = "local_file" (set, managed by fleet-1): applied',
  );
  await hub.run(['delivery', 'test']);
  expect(ntfy.received).toMatchObject([{ authorization: null, body: { topic: TOPIC } }]);

  const refused = await hub.run(['delivery', 'set', '--remove-token', '--topic-from', topicFile]);
  expect(refused.code).toBe(1);
  expect(refused.stderr).toContain('The delivery channel is managed by fleet-1.');
  const released = await hub.run(['settings', 'release', 'delivery.channel', '--yes']);
  expect(released.stdout).toContain('Released delivery.channel from fleet-1.');
  expect(await hub.db.sql`SELECT field FROM hub_settings WHERE manager IS NOT NULL`).toHaveLength(
    0,
  );
  expect((await hub.run(['delivery', 'set', '--topic-from', topicFile])).code).toBe(0);

  // A secret typed as a key is not repeated either.
  await writeFile(document, `[managed.delivery.channel]\n${TOKEN} = "x"`);
  const bad = await hub.run(['settings', 'apply', document, '--manager', 'fleet-1']);
  expect(bad.stderr).toContain('document.managed.delivery.channel: Give only these keys');
  for (const secret of [TOPIC, TOKEN]) {
    expect(hub.said.join('\n')).not.toContain(secret);
  }
});

test.each([
  ['serve', TOPIC],
  ['settings show', `%${TOPIC.charCodeAt(0).toString(16)}${TOPIC.slice(1)}`],
])(
  'an import by %s leaves the topic out of the dashboard address, and says so',
  async (command, written) => {
    using ntfy = stubNtfy();
    const lines = deliverySection(ntfy.server).filter((line) => !line.startsWith('dashboard'));
    await using hub = await account([...lines, `dashboard = "https://ntfy.example/${written}"`]);

    const { stderr, stdout } = await hub.run(command.split(' '), { whileServing: async () => {} });

    expect(`${stdout}${stderr}`).toContain('The dashboard address held the topic');
    const stored = await hub.db.sql`SELECT value FROM hub_settings WHERE field = 'dashboard'`;
    expect(stored).toEqual([{ value: 'https://ntfy.example/' }]);
    // The section is still the one that was imported.
    const again = await hub.run(['serve'], { whileServing: async () => {} });
    expect(again.stderr).not.toContain('has no effect');
    await hub.run(['settings', 'export']);
    const said = hub.said.join('\n');
    expect(said).not.toContain(TOPIC);
    expect(said).not.toContain(written);
  },
);

test('settings show still works once the imported section has lost its secret lines', async () => {
  using ntfy = stubNtfy();
  await using hub = await account(deliverySection(ntfy.server));
  await hub.run(['serve'], { whileServing: async () => {} });
  await hub.configure(deliverySection(ntfy.server).filter((line) => !line.startsWith('topic')));

  const { code, stdout } = await hub.run(['settings', 'show']);

  expect(code).toBe(0);
  expect(stdout).toContain('dashboard = https://dashboard.example');
});

test('settings show imports no [delivery] section when [conditions] is not valid', async () => {
  using ntfy = stubNtfy();
  await using hub = await account([
    ...deliverySection(ntfy.server),
    '[conditions.disk]',
    'warning = 5',
  ]);

  expect((await hub.run(['settings', 'show'])).code).not.toBe(0);

  expect(await hub.db.sql`SELECT field FROM hub_settings`).toEqual([]);
});

test('a changed [delivery] section has no effect, and serve warns without its values', async () => {
  using ntfy = stubNtfy();
  using elsewhere = stubNtfy();
  await using hub = await account(deliverySection(ntfy.server));
  const first = await hub.run(['serve'], { whileServing: async () => {} });
  expect(first.stdout).toContain('Imported the [delivery] section');
  const again = await hub.run(['serve'], { whileServing: async () => {} });
  expect(again.stderr).not.toContain('has no effect');

  await hub.configure(deliverySection(elsewhere.server));
  const changed = await hub.run(['serve'], { whileServing: async () => {} });
  const lines = `${changed.stdout}${changed.stderr}`;
  expect(lines).toContain('The [delivery] section of hub.toml has no effect');
  expect(lines).not.toContain(elsewhere.server.url.host);
  await hub.run(['delivery', 'test']);
  expect([ntfy.received.length, elsewhere.received.length]).toEqual([1, 0]);
  expect(hub.said.join('\n')).not.toContain(TOPIC);
});

test('delivery test says why ntfy did not take the message, keeps a failing run, and never sends two at once', async () => {
  using ntfy = stubNtfy(403);
  await using hub = await account(deliverySection(ntfy.server));
  await hub.db.sql`UPDATE delivery_status SET failing_since = ${FAILING_SINCE}`;
  const denied = await hub.run(['delivery', 'test']);
  expect(denied.code).toBe(1);
  expect(denied.stderr).toContain('Could not send the test message, by version 1');
  expect(denied.stderr).toContain('The ntfy server answered 403.');
  expect(await failingRun(hub.db)).toBe(FAILING_SINCE);
  expect(await hub.db.sql`SELECT outcome, reason FROM change_records`).toEqual([
    {
      outcome: 'failed',
      reason: 'The ntfy server answered 403, so check the topic and the access token.',
    },
  ]);

  await hub.db.sql.begin((tx) => startDeliveryTest(tx, { actor: CLI_ACTOR, now: Date.now() }));
  const busy = await hub.run(['delivery', 'test']);
  expect(busy.stderr).toContain('Another test message is being sent.');
  expect(ntfy.received).toHaveLength(1);
  for (const secret of [TOPIC, TOKEN]) {
    expect(hub.said.join('\n')).not.toContain(secret);
  }
});
