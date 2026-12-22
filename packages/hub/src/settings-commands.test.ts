import { expect, test } from 'bun:test';

import { parseConditionLimits } from './condition-limits.ts';
import { configArgs, configFile, invoke } from './testing/cli.ts';
import { migratedDatabase } from './testing/postgres.ts';

const CONDITIONS = [
  '[conditions.disk]',
  'alert = 92',
  '[conditions.systems.laptop-1.process]',
  'cores = 0.75',
];

const config = (db: { url: URL }, lines: string[]) =>
  configFile(['host = "127.0.0.1"', 'port = 0', '[database]', `url = "${db.url.href}"`, ...lines]);

const serve = (path: { path: string }, whileServing: () => Promise<void>) =>
  invoke(['serve', ...configArgs(path)], { whileServing });

const diskAlert = async (db: { sql: Bun.SQL }) => {
  const [row]: { alert: number }[] = await db.sql`
    SELECT (limits->'disk'->>'alert')::float AS alert FROM condition_limits WHERE system = ''`;
  return row?.alert;
};

test('settings export gives a [conditions] section with the same effective limits', async () => {
  await using db = await migratedDatabase();
  await using file = await config(db, CONDITIONS);

  const { code, stdout } = await invoke(['settings', 'export', ...configArgs(file)]);

  expect(code).toBe(0);
  const exported = Bun.TOML.parse(stdout) as { conditions: unknown };
  const written = Bun.TOML.parse(CONDITIONS.join('\n')) as { conditions: unknown };
  expect(parseConditionLimits(exported.conditions)).toEqual(
    parseConditionLimits(written.conditions),
  );
});

test('settings set stores one limit that the running Hub picks up, and settings show says who set it and whether the Hub recorded that it uses it', async () => {
  await using db = await migratedDatabase();
  await using file = await config(db, CONDITIONS);

  await serve(file, async () => {
    const set = await invoke(['settings', 'set', 'disk.alert', '94', ...configArgs(file)]);
    expect(set.stdout).toContain('Stored version 2 of the Condition limits.');
    const pending = await invoke(['settings', 'show', ...configArgs(file)]);
    expect(pending.stdout).toContain('disk.alert = 94 (set by the local CLI');
    expect(pending.stdout).toContain('process.cores = 0.75 (imported');
    // oxlint-disable-next-line no-await-in-loop -- polls until the Hub picks it up.
    while ((await diskAlert(db)) !== 94) {
      // oxlint-disable-next-line no-await-in-loop -- as above; the run ends by itself.
      await Bun.sleep(20);
    }
  });

  expect(await diskAlert(db)).toBe(94);
  const used = await invoke(['settings', 'show', ...configArgs(file)]);
  expect(used.stdout).toContain(
    'Version 2 is stored, and the Hub that started last recorded that it uses it.',
  );
});

test('settings set clears a limit and refuses one that would conflict', async () => {
  await using db = await migratedDatabase();
  await using file = await config(db, ['[conditions.systems.server-2.disk]', 'warning = 84']);
  const refused = await invoke(['settings', 'set', 'disk.alert', '88', ...configArgs(file)]);
  expect(refused.code).toBe(1);
  expect(refused.stderr).toContain('disk.alert for server-2');

  const clear = ['settings', 'set', 'disk.warning', '--system', 'server-2', '--clear'];
  expect((await invoke([...clear, ...configArgs(file)])).code).toBe(0);
  const set = await invoke(['settings', 'set', 'disk.alert', '88', ...configArgs(file)]);
  expect(set.code).toBe(0);
});

test('a command that found no [conditions] section leaves the import to the Hub', async () => {
  await using db = await migratedDatabase();
  await using other = await config(db, []);

  const shown = await invoke(['settings', 'show', ...configArgs(other)]);
  expect(shown.stdout).toContain('None is stored yet.');
  const exported = await invoke(['settings', 'export', ...configArgs(other)]);
  expect(exported.stdout).toStartWith('# Condition limits. None is stored yet.');
  const set = await invoke(['settings', 'set', 'disk.alert', '94', ...configArgs(other)]);
  expect(set.code).toBe(1);
  expect(set.stderr).toContain('found no [conditions] section');

  await using file = await config(db, CONDITIONS);
  await serve(file, async () => {});
  expect(await diskAlert(db)).toBe(92);
});

test('serve warns that a changed [conditions] section has no effect, without its values', async () => {
  await using db = await migratedDatabase();
  await using first = await config(db, CONDITIONS);
  const imported = await serve(first, async () => {});
  expect(imported.stdout).toContain('Imported the [conditions] section');
  await using second = await config(db, ['[conditions.disk]', 'alert = 91.5']);

  const restarted = await serve(second, async () => {});

  const lines = `${restarted.stdout}${restarted.stderr}`;
  expect(lines).toContain('The [conditions] section of hub.toml has no effect');
  expect(lines).not.toContain('91.5');
  expect(await diskAlert(db)).toBe(92);
});
