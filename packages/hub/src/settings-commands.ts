import { escapeControlCharacters } from '@loomcli/core';
import type { ActionHandler } from '@loomcli/core';

import type { settingsExport, settingsSet, settingsShow } from './application.ts';
import { CLI_ACTOR } from './change-records.ts';
import { withDatabase } from './commands.ts';
import { LIMITS_AREA, tablesOf } from './limit-settings.ts';
import { changeSettings, readNewestSettings, readSettingsVersion } from './stored-settings.ts';
import type { SettingEdit, StoredSetting } from './stored-settings.ts';

// What a command says when it was the one to import `[conditions]`.
const IMPORTED =
  'Imported the [conditions] section of the configuration file as stored Condition limits.';

const NOT_IMPORTED =
  'None is stored yet. The Hub imports the [conditions] section of its configuration file when it starts.';

const originText = ({ manager, origin, setAt, setBy }: StoredSetting): string => {
  const at = setAt.toISOString();
  const by = setBy?.name ?? 'the local CLI';
  const words = {
    imported: `imported from startup configuration at ${at}`,
    initial: `initial value from ${by} at ${at}`,
    set: `set by ${by} at ${at}`,
  };
  return manager === null ? words[origin] : `${words[origin]}, managed by ${manager}`;
};

const versionText = ({ running, version }: Awaited<ReturnType<typeof readSettingsVersion>>) => {
  if (version === 0) {
    return NOT_IMPORTED;
  }
  if (running?.version === version) {
    return `Version ${String(version)} is stored, and the Hub that started last recorded that it uses it.`;
  }
  const used =
    running === null || running.version === null
      ? 'The Hub has recorded no version that it uses.'
      : `The Hub last recorded that it uses version ${String(running.version)}.`;
  const why =
    running?.failure?.version === version ? ` It could not load it: ${running.failure.reason}` : '';
  return `Version ${String(version)} is stored and pending. ${used}${why}`;
};

// `heimdall-hub settings show`: the newest stored Condition limits as written,
// where each came from, and whether the Hub that started last recorded that it
// uses them. That Hub may have stopped since.
export const settingsShowAction: ActionHandler<typeof settingsShow> = async ({
  options,
  out,
  provided,
  signal,
  style,
}) => {
  const clean = (message: string) => style.escape(escapeControlCharacters(message));
  const { imported, settings, state } = await withDatabase(
    options.database,
    { out, signal, style },
    async (sql) => ({
      ...(await readNewestSettings(sql, LIMITS_AREA, {
        now: Date.now(),
        section: provided.config.conditions,
      })),
      state: await readSettingsVersion(sql, LIMITS_AREA.name),
    }),
  );
  if (imported) {
    await out.warn(IMPORTED);
  }
  await out.print(clean(`Condition limits. ${versionText(state)}`));
  if (state.version === 0) {
    return;
  }
  const set = settings.filter(({ value }) => value !== null);
  if (set.length === 0) {
    await out.print('No limit is set, so every System uses the built-in limits.');
    return;
  }
  let level: string | null | undefined;
  for (const setting of set) {
    if (setting.system !== level) {
      level = setting.system;
      // oxlint-disable-next-line no-await-in-loop -- one line at a time, in order.
      await out.print(level ?? 'Fleet default');
    }
    // oxlint-disable-next-line no-await-in-loop -- one line at a time, in order.
    await out.print(
      clean(`  ${setting.field} = ${String(setting.value)} (${originText(setting)})`),
    );
  }
  await out.print('Every other limit is inherited or built in.');
};

// Stored settings as the tables of `[conditions]`, which an older Hub reads.
// Every name in one is a bare TOML key: a limit's or a System's.
const tomlOf = (settings: readonly SettingEdit[]): string => {
  const { fleet, systems } = tablesOf(settings);
  const tables = [
    ...Object.entries(fleet).map(([kind, fields]) => [`conditions.${kind}`, fields] as const),
    ...Object.entries(systems).flatMap(([system, kinds]) =>
      Object.entries(kinds).map(
        ([kind, fields]) => [`conditions.systems.${system}.${kind}`, fields] as const,
      ),
    ),
  ];
  return tables.length === 0
    ? '# No Condition limit is stored, so every System uses the built-in limits.'
    : tables
        .map(([table, fields]) =>
          [
            `[${table}]`,
            ...Object.entries(fields).map(([name, value]) => `${name} = ${String(value)}`),
          ].join('\n'),
        )
        .join('\n\n');
};

// `heimdall-hub settings export`: the newest stored settings as TOML. Only the
// TOML goes to standard output, so it can go straight into a file.
export const settingsExportAction: ActionHandler<typeof settingsExport> = async ({
  options,
  out,
  provided,
  signal,
  style,
}) => {
  const aside = {
    fatal: (message: string) => out.fatal(message),
    print: (message: string) => out.warn(message),
    warn: (message: string) => out.warn(message),
  };
  const { imported, settings, version } = await withDatabase(
    options.database,
    { out: aside, signal, style },
    (sql) =>
      readNewestSettings(sql, LIMITS_AREA, {
        now: Date.now(),
        section: provided.config.conditions,
      }),
  );
  if (imported) {
    await out.warn(IMPORTED);
  }
  await out.print(
    style.escape(version === 0 ? `# Condition limits. ${NOT_IMPORTED}` : tomlOf(settings)),
  );
};

// `heimdall-hub settings set <limit> [value]`: stores one Condition limit for the
// fleet or one System, or clears it, under the rules of the operator API. The
// running Hub picks it up.
export const settingsSetAction: ActionHandler<typeof settingsSet> = async ({
  args,
  options,
  out,
  provided,
  signal,
  style,
}) => {
  const { limit, value } = args;
  if (options.clear ? value !== undefined : value === undefined) {
    out.fatal(`Give a value for ${limit}, or --clear to clear it.`);
  }
  const system = options.system ?? null;
  const result = await withDatabase(options.database, { out, signal, style }, (sql) =>
    sql.begin(async (tx) => {
      // The first change imports the startup values, so it must know them: the
      // Hub can have them in a file that this command did not read.
      const { version } = await readSettingsVersion(tx, LIMITS_AREA.name);
      if (version === 0 && provided.config.conditions === undefined) {
        throw new Error(
          'Nothing changed. This command found no [conditions] section, and the Hub may have one to import from another file. Start the Hub once, or name its file with --config.',
        );
      }
      return changeSettings(tx, LIMITS_AREA, {
        actor: CLI_ACTOR,
        edits: [{ field: limit, system, value: value ?? null }],
        now: Date.now(),
        operation: 'change_condition_limits',
        section: provided.config.conditions,
      });
    }),
  );
  if (result.kind === 'invalid') {
    out.fatal(`Nothing changed. ${result.reason}`);
  } else if (result.kind === 'stored' && result.change === null) {
    await out.print(`Nothing changed. ${limit} already has that value.`);
  } else {
    await out.print(
      `Stored version ${String(result.version)} of the Condition limits. A running Hub uses it within seconds.`,
    );
  }
};
