import { expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';

import { CLI_ACTOR } from './change-records.ts';
import { parseConditionLimits } from './condition-limits.ts';
import { LIMITS_AREA } from './limit-settings.ts';
import { changeSettings } from './stored-settings.ts';
import { configArgs, configFile, invoke } from './testing/cli.ts';
import { lockWaits } from './testing/hub.ts';
import { migratedDatabase, plainRows } from './testing/postgres.ts';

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
  // The refused change was the one to import the section, and says so.
  expect(refused.stderr).toContain('Imported the [conditions] section');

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

const MANAGED = [
  '[managed.conditions.disk]',
  'alert = 92',
  '[initial.conditions.cpu]',
  'percent = 85',
];

const applyFile = (file: { path: string }, manager: string, hub: { path: string }) =>
  invoke(['settings', 'apply', file.path, '--manager', manager, ...configArgs(hub)]);

test('settings apply locks what a document manages, settings set is refused by the manager’s name, and the Hub uses it when it starts', async () => {
  await using db = await migratedDatabase();
  await using file = await config(db, ['[conditions]']);
  await using document = await configFile(MANAGED);

  const applied = await applyFile(document, 'fleet-1', file);
  expect(applied.stderr).toContain('Imported the [conditions] section');
  expect(applied.stdout).toContain(
    'disk.alert for the fleet default = 92 (set, managed by fleet-1): applied',
  );
  expect(applied.stdout).toContain('cpu.percent for the fleet default = 85 (initial): applied');
  expect(applied.stdout).toContain('Version 2 is stored');

  const set = await invoke(['settings', 'set', 'disk.alert', '93', ...configArgs(file)]);
  expect(set.code).toBe(1);
  expect(set.stderr).toContain('managed by fleet-1');
  const shown = await invoke(['settings', 'show', ...configArgs(file)]);
  expect(shown.stdout).toMatch(/disk\.alert = 92 \(set by fleet-1 at \S+, managed by fleet-1\)/u);
  expect(shown.stdout).toContain('cpu.percent = 85 (initial value from fleet-1');

  await serve(file, async () => {});
  expect(await diskAlert(db)).toBe(92);
  const again = await applyFile(document, 'fleet-1', file);
  expect(again.stdout).toContain('The configuration document of fleet-1 changed nothing.');
  expect(again.stdout).toContain('Version 2 is stored');
});

test('a document is read as JSON by its name, and a refused one names what is wrong and changes nothing', async () => {
  await using db = await migratedDatabase();
  await using file = await config(db, ['[conditions]']);
  await using bad = await configFile(['[managed.conditions.disk]', 'colour = 5150']);
  const refused = await applyFile(bad, 'fleet-1', file);
  expect(refused.code).toBe(1);
  expect(refused.stderr).toContain('document.managed.conditions.disk.colour: not a setting');
  expect(refused.stderr).not.toContain('5150');

  const path = bad.path.replace(/toml$/u, 'json');
  await writeFile(path, JSON.stringify({ managed: { conditions: { disk: { alert: 92 } } } }));
  expect((await applyFile({ path }, 'fleet-1', file)).code).toBe(0);
  const other = await applyFile({ path }, 'other', file);
  expect(other.code).toBe(1);
  expect(other.stderr).toContain('disk.alert for the fleet default is managed by fleet-1.');
});

test('settings release asks first, naming the manager, and needs --yes without a terminal', async () => {
  await using db = await migratedDatabase();
  await using file = await config(db, ['[conditions]']);
  await using document = await configFile(MANAGED);
  await applyFile(document, 'fleet-1', file);
  const releaseIt = (extra: string[], keys?: string[]) =>
    invoke(
      ['settings', 'release', 'disk.alert', ...extra, ...configArgs(file)],
      keys === undefined ? {} : { terminal: { columns: 100, keys, rows: 30 } },
    );
  const holder = async () => {
    const [row]: { manager: string | null; value: number }[] =
      await db.sql`SELECT manager, value FROM hub_settings WHERE field = 'disk.alert'`;
    return row;
  };

  const unasked = await releaseIt([]);
  expect(unasked.code).not.toBe(0);
  expect(unasked.stderr).toContain('--yes');
  const declined = await releaseIt([], ['n\r']);
  expect(declined.stdout).toContain('disk.alert for the fleet default = 92 is managed by fleet-1.');
  expect(declined.stdout).toContain('that document locks it again');
  expect(await holder()).toEqual({ manager: 'fleet-1', value: 92 });

  const released = await releaseIt([], ['y\r']);
  expect(released.stdout).toContain('Released disk.alert for the fleet default from fleet-1.');
  expect(await holder()).toEqual({ manager: null, value: 92 });
  expect((await releaseIt(['--yes'])).stdout).toContain('Nothing changed. No manager holds');
  await applyFile(document, 'fleet-1', file);
  expect((await releaseIt(['--yes'])).code).toBe(0);
  expect((await holder())?.manager).toBeNull();
});

test('settings set shortens a retention window only once it is confirmed, after saying what goes', async () => {
  await using db = await migratedDatabase();
  await using file = await config(db, ['[conditions]']);
  await db.sql`INSERT INTO systems (name) VALUES ('laptop-1')`;
  await db.sql`
    INSERT INTO vitals_rollups (system, bucket, samples, cpu_busy_min, cpu_busy_sum, cpu_busy_max,
      memory_used_min, memory_used_sum, memory_used_max, memory_total_max, load_1_min, load_1_sum,
      load_1_max, uptime_min, collector_cpu_sum, collector_cpu_max, collector_rss_sum,
      collector_rss_max)
    VALUES ('laptop-1', now() - interval '100 days', 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1)`;
  const set = (...words: string[]) => invoke(['settings', 'set', ...words, ...configArgs(file)]);
  const shorter = ['retention.rollupDays', '90'];

  const unasked = await set(...shorter);
  expect(unasked.code).not.toBe(0);
  expect(unasked.stdout).toContain('1 Vitals average');
  const stored = async () => (await db.sql`SELECT value FROM hub_settings`).length;
  expect(await stored()).toBe(0);

  const confirmed = await set(...shorter, '--yes');
  expect(confirmed.stdout).toContain('Stored version 2 of the retention windows.');
  expect((await set(...shorter, '--yes')).stdout).toContain('already has that value');

  const longer = await set('retention.rawVitalsDays', '30');
  expect([longer.code, longer.stdout]).toEqual([
    0,
    'Stored version 3 of the retention windows. A running Hub uses it within seconds.\n',
  ]);
  const cleared = await set('retention.rawVitalsDays', '--clear');
  expect(cleared.code).not.toBe(0);
  expect((await set('retention.rollupDays', '80')).stderr).toContain('90 to 3,650');

  const shown = await invoke(['settings', 'show', ...configArgs(file)]);
  expect(shown.stdout).toContain('retention.rawVitalsDays = 30 days (set by the local CLI');
  const exported = await invoke(['settings', 'export', ...configArgs(file)]);
  expect(exported.stdout).toContain('# retention.rollupDays = 90');
  expect(Object.keys(Bun.TOML.parse(exported.stdout))).not.toContain('retention');
});

test('settings apply refuses a document that shortens a window without its flag, and release ends the lock', async () => {
  await using db = await migratedDatabase();
  await using file = await config(db, ['[conditions]']);
  await using document = await configFile(['[managed.retention]', 'rawVitalsDays = 7']);
  const apply = (...words: string[]) =>
    invoke([
      'settings',
      'apply',
      document.path,
      '--manager',
      'fleet-1',
      ...words,
      ...configArgs(file),
    ]);

  const refused = await apply();
  expect([refused.code, refused.stderr.includes('--shorten-retention')]).toEqual([1, true]);
  expect(
    await plainRows(db.sql`SELECT actor_kind, operation, outcome, reason FROM change_records`),
  ).toEqual([
    {
      actor_kind: 'cli',
      operation: 'apply_configuration_document',
      outcome: 'refused',
      reason: expect.stringContaining('shortens a retention window'),
    },
  ]);
  const applied = await apply('--shorten-retention');
  expect(applied.stdout).toContain('retention.rawVitalsDays = 7 (set, managed by fleet-1)');
  expect((await apply()).stdout).toContain('changed nothing');

  const release = ['settings', 'release', 'retention.rawVitalsDays', '--yes'];
  const released = await invoke([...release, ...configArgs(file)]);
  expect(released.stdout).toContain('Released retention.rawVitalsDays from fleet-1.');
});

test('settings set never stores a shortening that it did not ask about, whatever changes meanwhile', async () => {
  await using db = await migratedDatabase();
  await using file = await config(db, ['[conditions.cpu]', 'warningWindowMinutes = 5760']);
  await serve(file, async () => {});
  let shortened: ReturnType<typeof invoke> | undefined;
  await db.sql.begin(async (tx) => {
    await changeSettings(tx, LIMITS_AREA, {
      actor: CLI_ACTOR,
      edits: [{ field: 'cpu.warningWindowMinutes', system: null, value: 1440 }],
      now: Date.now(),
      operation: 'change_condition_limits',
      section: undefined,
    });
    // It previews while the limit still needs 5 days, so it asks nothing.
    shortened = invoke(['settings', 'set', 'retention.rawVitalsDays', '3', ...configArgs(file)]);
    await lockWaits(db.sql, 1);
  });

  const refused = await shortened;

  expect(refused?.code).toBe(1);
  expect(refused?.stderr).toContain('needs raw Vitals kept for 5 days or more.');
  expect(await db.sql`SELECT 1 FROM hub_settings WHERE area = 'retention'`).toHaveLength(0);
});

test('a retention window is checked against a [conditions] section that the Hub has yet to import', async () => {
  await using db = await migratedDatabase();
  await using bare = await config(db, []);
  await using file = await config(db, ['[conditions.cpu]', 'warningWindowMinutes = 5760']);
  await using document = await configFile(['[managed.retention]', 'rawVitalsDays = 3']);
  const set = ['settings', 'set', 'retention.rawVitalsDays', '3', '--yes'];
  const apply = ['settings', 'apply', document.path, '--manager', 'fleet-1', '--shorten-retention'];
  for (const command of [set, apply]) {
    // oxlint-disable-next-line no-await-in-loop -- one command after another.
    const unread = await invoke([...command, ...configArgs(bare)]);
    expect([unread.code, unread.stderr]).toEqual([
      1,
      expect.stringContaining('found no [conditions] section'),
    ]);
  }

  const refused = await invoke([...set, ...configArgs(file)]);

  expect(refused.code).toBe(1);
  expect(refused.stderr).toContain('Imported the [conditions] section');
  expect(refused.stderr).toContain('needs raw Vitals kept for 5 days or more.');
  expect((await serve(file, async () => {})).stdout).toContain('Listening on');
});
