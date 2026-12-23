import {
  DeliveryInUseSchema,
  OverrideValueSchema,
  PRICE_KINDS,
  shownPriceSource,
} from '@heimdall/schema';
import type { PriceKind } from '@heimdall/schema';
import { escapeControlCharacters } from '@loomcli/core';
import type { ActionHandler } from '@loomcli/core';
import { confirm } from '@loomcli/prompts';
import type { SQL } from 'bun';

import type {
  settingsApply,
  settingsExport,
  settingsRelease,
  settingsSet,
  settingsShow,
} from './application.ts';
import { CLI_ACTOR } from './change-records.ts';
import { withDatabase } from './commands.ts';
import { parseLocalSecrets } from './delivery-config.ts';
import {
  deliveryArea,
  documentDelivery,
  importNotice,
  openDelivery,
  shownDelivery,
  unreadableText,
} from './delivery-settings.ts';
import type { DeliverySettings } from './delivery-settings.ts';
import { readDocument } from './document-file.ts';
import type { PlannedSetting } from './document-plan.ts';
import { describeError } from './errors.ts';
import { documentLimits, LIMITS_AREA, tablesOf } from './limit-settings.ts';
import { documentPrices, PRICES_AREA, shownPrice } from './price-settings.ts';
import { secretBox, secretKeyPath } from './secret-box.ts';
import {
  applyDocument,
  changeSettings,
  describeLock,
  lockedUnder,
  readNewestSettings,
  readSettingsVersion,
  releaseSetting,
} from './stored-settings.ts';
import type { AreaDocument, SettingEdit, SettingsRules, StoredSetting } from './stored-settings.ts';

// What the commands call each area, and the section of hub.toml it imports.
type AreaWords = { section: string; settings: string; title: string };
const LIMITS: AreaWords = {
  section: '[conditions]',
  settings: 'Condition limits',
  title: 'Condition limits',
};
const DELIVERY: AreaWords = {
  section: '[delivery]',
  settings: 'delivery settings',
  title: 'Delivery',
};

// What a command says when it was the one to import a section.
export const importedText = ({ section, settings }: AreaWords) =>
  `Imported the ${section} section of the configuration file as stored ${settings}.`;

// The same for `[delivery]`, with what the import of `section` left out.
export const deliveryImportedText = (section: unknown): string => {
  const notice = importNotice(section);
  return notice === undefined ? importedText(DELIVERY) : `${importedText(DELIVERY)} ${notice}`;
};

const notImported = ({ section }: AreaWords) =>
  `None is stored yet. The Hub imports the ${section} section of its configuration file when it starts.`;

// Only the Hub's start imports prices: they can come from its own flags and
// variables, which a command in another shell cannot see.
const PRICES_NOT_IMPORTED = 'Not imported yet. The Hub imports them when it first starts.';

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

const versionText = (
  unstored: string,
  { running, version }: Awaited<ReturnType<typeof readSettingsVersion>>,
) => {
  if (version === 0) {
    return unstored;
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

// The delivery area of a command run by the account whose home is `home`, with
// the configuration file's sections. It seals with that account's key, which the
// Hub must be able to read. Any command that imports `[delivery]` can make the key
// file. Only `delivery set` and `settings apply` say so, through `madeKey`.
export const deliveryFor = (
  home: string,
  config: { delivery?: unknown; delivery_secrets?: unknown },
) => {
  const path = secretKeyPath(home);
  const box = secretBox(path);
  const local = parseLocalSecrets(config.delivery_secrets);
  const hadKey = Bun.file(path).exists();
  return {
    area: deliveryArea({ box, local }),
    // What to warn of once the command has changed something, or nothing.
    madeKey: async () =>
      !(await hadKey) && (await Bun.file(path).exists())
        ? `Created the key file ${path}, which seals the topic and token. Run this command from the account that runs the Hub, or the Hub cannot read them.`
        : undefined,
    open: (settings: DeliverySettings) => openDelivery(settings, { box, local }),
    section: config.delivery,
  };
};

// One line for each stored delivery setting. A secret is only set or not.
const deliveryLines = (settings: readonly StoredSetting[]): string[] =>
  settings.map((setting) => {
    const shown = shownDelivery(setting);
    const words: Record<string, string> = {
      local_file: 'is taken from the local file',
      not_set: 'is not set',
      set: 'is set',
    };
    const value = setting.field.startsWith('channel.') ? words[String(shown)] : undefined;
    return `  ${setting.field} ${value ?? `= ${String(shown)}`} (${originText(setting)})`;
  });

const DELIVERY_UNSET = 'Delivery is not set up, so the Hub pushes no alerts.';

// The stored price settings that have a value, and how an override's prices read.
// A price is written in full: a cache read can cost a fraction of a cent.
const pricesSet = (settings: readonly StoredSetting[]) =>
  settings.filter(({ value }) => value !== null);
const PRICE_WORDS: Record<PriceKind, string> = {
  cacheRead: 'cache read',
  cacheWrite1h: '1-hour cache write',
  cacheWrite5m: '5-minute cache write',
  input: 'input',
  output: 'output',
};
const priceValueText = (setting: SettingEdit): string => {
  const { data } = OverrideValueSchema.safeParse(setting.value);
  if (data === undefined) {
    return String(shownPrice(setting));
  }
  const prices = PRICE_KINDS.flatMap((kind) => {
    const dollars = data[kind];
    return dollars === undefined ? [] : [`${PRICE_WORDS[kind]} $${String(dollars)}`];
  });
  return `${prices.join(', ')} per million tokens, context window ${data.contextWindow.toLocaleString('en-US')} tokens`;
};
const priceLines = (settings: readonly StoredSetting[]): string[] =>
  pricesSet(settings).map(
    (setting) => `  ${priceName(setting)} = ${priceValueText(setting)} (${originText(setting)})`,
  );

// `heimdall-hub settings show`: the newest stored settings as written, where each
// came from, and whether the Hub that started last recorded that it uses them. That
// Hub may have stopped since.
export const settingsShowAction: ActionHandler<typeof settingsShow> = async ({
  host,
  options,
  out,
  provided,
  signal,
  style,
}) => {
  const clean = (message: string) => style.escape(escapeControlCharacters(message));
  const now = Date.now();
  const { delivery, limits, prices } = await withDatabase(
    options.database,
    { out, signal, style },
    async (sql) => {
      const { area, section } = deliveryFor(host.home, provided.config);
      return {
        delivery: {
          ...(await readNewestSettings(sql, area, { now, section })),
          state: await readSettingsVersion(sql, area.name),
        },
        limits: {
          ...(await readNewestSettings(sql, LIMITS_AREA, {
            now,
            section: provided.config.conditions,
          })),
          state: await readSettingsVersion(sql, LIMITS_AREA.name),
        },
        prices: {
          ...(await readNewestSettings(sql, PRICES_AREA, { now, section: undefined })),
          state: await readSettingsVersion(sql, PRICES_AREA.name),
        },
      };
    },
  );
  for (const { imported, text } of [
    { imported: limits.imported, text: importedText(LIMITS) },
    { imported: delivery.imported, text: deliveryImportedText(provided.config.delivery) },
  ]) {
    if (imported) {
      // oxlint-disable-next-line no-await-in-loop -- one line at a time, in order.
      await out.warn(text);
    }
  }
  const lines = [`Condition limits. ${versionText(notImported(LIMITS), limits.state)}`];
  if (limits.state.version > 0) {
    lines.push(...limitLines(limits.settings.filter(({ value }) => value !== null)));
  }
  lines.push('', `Delivery. ${versionText(notImported(DELIVERY), delivery.state)}`);
  if (delivery.state.version > 0) {
    const set = deliveryLines(delivery.settings);
    const used = DeliveryInUseSchema.safeParse(delivery.state.running?.inUse).data;
    lines.push(
      ...(set.length === 0 ? [DELIVERY_UNSET] : set),
      ...(used === undefined || used.unreadable.length === 0
        ? []
        : [unreadableText(used.unreadable)]),
    );
  }
  lines.push('', `Prices. ${versionText(PRICES_NOT_IMPORTED, prices.state)}`);
  if (prices.state.version > 0) {
    const set = pricesSet(prices.settings);
    lines.push(
      ...priceLines(prices.settings),
      ...(set.some(({ field }) => field === 'source')
        ? []
        : ['  The Hub fetches prices from LiteLLM’s public list, which is built in.']),
      ...(set.some(({ field }) => field !== 'source') ? [] : ['  No price is overridden.']),
    );
  }
  for (const line of lines) {
    // oxlint-disable-next-line no-await-in-loop -- one line at a time, in order.
    await out.print(clean(line));
  }
};

const limitLines = (set: readonly StoredSetting[]): string[] => {
  if (set.length === 0) {
    return ['No limit is set, so every System uses the built-in limits.'];
  }
  const lines = new Map<string, string[]>();
  for (const setting of set) {
    const level = setting.system ?? 'Fleet default';
    const own = lines.get(level) ?? [level];
    own.push(`  ${setting.field} = ${String(setting.value)} (${originText(setting)})`);
    lines.set(level, own);
  }
  return [...[...lines.values()].flat(), 'Every other limit is inherited or built in.'];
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

// Stored delivery settings as the `[delivery]` table an older Hub reads, less the
// secrets, which nothing gives back, and less a server with a path, which nothing
// shows: an older Hub would take the `…` for a real path. An older Hub delivers whenever it finds the
// table, so delivery that is off is left as comments.
const deliveryToml = (settings: readonly StoredSetting[]): string => {
  const shown = new Map(settings.map((setting) => [setting.field, shownDelivery(setting)]));
  const server = shown.get('channel.server');
  if (server === undefined) {
    return '# Delivery is not set up.';
  }
  const hasPath = typeof server === 'string' && server.endsWith('/…');
  const secrets = ['topic', 'token'].filter(
    (secret) => (shown.get(`channel.${secret}`) ?? 'not_set') !== 'not_set',
  );
  const dashboard = shown.get('dashboard');
  const table = [
    '[delivery]',
    ...(hasPath ? [] : [`url = ${JSON.stringify(server)}`]),
    ...(dashboard === undefined ? [] : [`dashboard = ${JSON.stringify(dashboard)}`]),
  ];
  return [
    `# The ${secrets.join(' and ')} ${secrets.length === 1 ? 'is' : 'are'} left out. Add ${secrets.length === 1 ? 'it' : 'them'} before an older Hub reads this table.`,
    ...(hasPath
      ? [
          '# The address of the ntfy server is left out too, because it has a path, which is never shown. Add it as url by hand.',
        ]
      : []),
    ...(shown.get('on') === true
      ? table
      : [
          '# Delivery is off. An older Hub delivers whenever it finds this table.',
          ...table.map((line) => `# ${line}`),
        ]),
  ].join('\n');
};

// The stored overrides as the JSON file that an older Hub reads.
const overridesJson = (settings: readonly StoredSetting[]): string =>
  JSON.stringify({ prices: PRICES_AREA.read(settings).overrides }, null, 2);

// The stored price source as the `[prices]` table an older Hub reads, less a query
// in its address, which can hold a key. Its overrides are a file of their own.
const pricesToml = (settings: readonly StoredSetting[]): string => {
  const { overrides, source } = PRICES_AREA.read(settings);
  const [shown = '', query] = shownPriceSource(
    source.kind === 'off' ? 'off' : source.url.href,
  ).split('?');
  return [
    ...(query === undefined
      ? []
      : [
          "# The query of the list's address is left out. Add it before an older Hub reads this table.",
        ]),
    '[prices]',
    `source = ${JSON.stringify(shown)}`,
    ...(overrides.length === 0
      ? []
      : [
          `# ${String(overrides.length)} price ${overrides.length === 1 ? 'override is' : 'overrides are'} left out. Save the output of heimdall-hub settings export --overrides`,
          '# as a file, and name it here before an older Hub reads this table.',
          '# overrides = "prices.json"',
        ]),
  ].join('\n');
};

// `heimdall-hub settings export`: the newest stored settings as TOML, or the price
// overrides as JSON. Only that goes to standard output, so it can go straight into
// a file.
export const settingsExportAction: ActionHandler<typeof settingsExport> = async ({
  host,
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
  const now = Date.now();
  const { delivery, limits, prices } = await withDatabase(
    options.database,
    { out: aside, signal, style },
    async (sql) => {
      const { area, section } = deliveryFor(host.home, provided.config);
      const read = await readNewestSettings(sql, LIMITS_AREA, {
        now,
        section: provided.config.conditions,
      });
      return {
        delivery: await readNewestSettings(sql, area, { now, section }),
        limits: read,
        prices: await readNewestSettings(sql, PRICES_AREA, { now, section: undefined }),
      };
    },
  );
  if (limits.imported) {
    await out.warn(importedText(LIMITS));
  }
  if (delivery.imported) {
    await out.warn(deliveryImportedText(provided.config.delivery));
  }
  if (options.overrides) {
    if (prices.version === 0) {
      out.fatal(
        'Prices are not imported yet, so no override is exported. Start the Hub once, then run this command again.',
      );
    }
    await out.print(style.escape(overridesJson(prices.settings)));
    return;
  }
  const text = [
    limits.version === 0 ? `# Condition limits. ${notImported(LIMITS)}` : tomlOf(limits.settings),
    delivery.version === 0
      ? `# Delivery. ${notImported(DELIVERY)}`
      : deliveryToml(delivery.settings),
    prices.version === 0 ? `# Prices. ${PRICES_NOT_IMPORTED}` : pricesToml(prices.settings),
  ].join('\n\n');
  await out.print(style.escape(text));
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
  const { imported, result } = await withDatabase(options.database, { out, signal, style }, (sql) =>
    sql.begin(async (tx) => ({
      imported: await requireStartupValues(tx, LIMITS_AREA, provided.config.conditions),
      result: await changeSettings(tx, LIMITS_AREA, {
        actor: CLI_ACTOR,
        edits: [{ field: limit, system, value: value ?? null }],
        now: Date.now(),
        operation: 'change_condition_limits',
        section: provided.config.conditions,
      }),
    })),
  );
  // The import stands even when the change is refused, so it is said first.
  if (imported) {
    await out.warn(importedText(LIMITS));
  }
  const nothing = imported ? 'Nothing else changed.' : 'Nothing changed.';
  if (result.kind === 'invalid') {
    out.fatal(`${nothing} ${result.reason}`);
  } else if (result.kind === 'locked') {
    out.fatal(style.escape(`${nothing} ${result.reason} ${LOCKED_ADVICE}`));
  } else if (result.kind === 'stored' && result.change === null) {
    await out.print(`${nothing} ${limit} already has that value.`);
  } else {
    await out.print(
      `Stored version ${String(result.version)} of the Condition limits. A running Hub uses it within seconds.`,
    );
  }
};

export const LOCKED_ADVICE =
  "Change it in that manager's configuration document, or end the lock with heimdall-hub settings release.";

const whose = ({ field, system }: { field: string; system: string | null }) =>
  `${field} for ${system ?? 'the fleet default'}`;

// What became of a setting, by why the document left it.
const leftText = ({ left, manager }: PlannedSetting): string => {
  if (left === null) {
    return 'applied';
  }
  const words = {
    cleared: 'left, because it was cleared',
    edited: 'left, because it was edited',
    equal: 'unchanged',
    imported: 'left, because it was imported from startup configuration',
    locked: `left, because ${manager ?? 'another manager'} manages it`,
    other_manager: "left, because it is another manager's initial value",
  };
  return words[left];
};

const plannedLine =
  (
    name: (setting: PlannedSetting) => string,
    shown: (setting: PlannedSetting) => string = ({ value }) => JSON.stringify(value),
  ) =>
  (setting: PlannedSetting): string => {
    const { manager, origin, value } = setting;
    const held = manager === null ? origin : `${origin}, managed by ${manager}`;
    const now = value === null ? 'has no value' : `= ${shown(setting)}`;
    return `  ${name(setting)} ${now} (${held}): ${leftText(setting)}`;
  };

const deliveryName = ({ field }: { field: string }) => `delivery.${field}`;
const priceName = ({ field }: { field: string }) => `prices.${field}`;

// The first change imports the startup values, so it must know them: the Hub
// can have them in a file that this command did not read. Answers whether this
// change is the one that imports them, which holds even when it is then refused.
// No command has a section for prices, so each one waits for the Hub's import.
export const requireStartupValues = async (
  tx: SQL,
  { name }: SettingsRules,
  section: unknown,
): Promise<boolean> => {
  const { version } = await readSettingsVersion(tx, name);
  if (version === 0 && section === undefined) {
    throw new Error(
      name === 'prices'
        ? 'Nothing changed. Prices are imported by the Hub’s first start. Start the Hub once, then run this command again.'
        : `Nothing changed. This command found no [${name}] section, and the Hub may have one to import from another file. Start the Hub once, or name its file with --config.`,
    );
  }
  return version === 0;
};

// `heimdall-hub settings apply <file> --manager <name>`: applies a configuration
// document as the operator API does for a client of that name, and says what
// became of each setting. The running Hub picks it up.
export const settingsApplyAction: ActionHandler<typeof settingsApply> = async ({
  args,
  host,
  options,
  out,
  provided,
  signal,
  style,
}) => {
  const clean = (message: string) => style.escape(escapeControlCharacters(message));
  const { manager } = options;
  // A document that cannot be read stops the command before it touches the database.
  const document = await readDocument(args.file).catch((error: unknown) =>
    out.fatal(clean(describeError(error))),
  );
  const applied = await withDatabase(options.database, { out, signal, style }, async (sql) => {
    const delivery = deliveryFor(host.home, provided.config);
    const every: AreaDocument[] = [
      {
        area: LIMITS_AREA,
        document: documentLimits(document),
        section: provided.config.conditions,
      },
      { area: delivery.area, document: documentDelivery(document), section: delivery.section },
      { ...documentPrices(document), area: PRICES_AREA, section: undefined },
    ];
    const outcome = await sql.begin(async (tx) => {
      const imported: string[] = [];
      const parts: AreaDocument[] = [];
      for (const part of every) {
        const isNamed = part.document.initial.length + part.document.managed.length > 0;
        // An area whose section this command did not find, and that the document
        // leaves alone, is the Hub's to import. Its manager holds nothing there.
        if (
          isNamed ||
          part.section !== undefined ||
          // oxlint-disable-next-line no-await-in-loop -- one transaction, a few areas.
          (await readSettingsVersion(tx, part.area.name)).version > 0
        ) {
          // oxlint-disable-next-line no-await-in-loop -- as above.
          if (await requireStartupValues(tx, part.area, part.section)) {
            imported.push(part.area.name);
          }
          parts.push(part);
        }
      }
      return {
        imported,
        result: await applyDocument(tx, parts, { actor: CLI_ACTOR, manager, now: Date.now() }),
      };
    });
    return {
      ...outcome,
      madeKey: await delivery.madeKey(),
      states: {
        delivery: await readSettingsVersion(sql, delivery.area.name),
        limits: await readSettingsVersion(sql, LIMITS_AREA.name),
        prices: await readSettingsVersion(sql, PRICES_AREA.name),
      },
    };
  });
  const { imported, madeKey, result, states } = applied;
  // The import stands even when the document is refused, so it is said first.
  for (const words of [LIMITS, DELIVERY]) {
    if (imported.some((name) => words.section === `[${name}]`)) {
      // oxlint-disable-next-line no-await-in-loop -- one line at a time, in order.
      await out.warn(
        words === DELIVERY ? deliveryImportedText(provided.config.delivery) : importedText(words),
      );
    }
  }
  const nothing = imported.length > 0 ? 'Nothing else changed.' : 'Nothing changed.';
  if (result.kind !== 'stored') {
    out.fatal(clean(`${nothing} ${result.reason}`));
  } else {
    if (madeKey !== undefined) {
      await out.warn(clean(madeKey));
    }
    const { conditions, delivery, prices } = result.areas;
    const lines = [
      result.change === null
        ? `The configuration document of ${manager} changed nothing.`
        : `Applied the configuration document of ${manager}.`,
      ...conditions.settings.map(plannedLine(whose)),
      ...conditions.released.map((setting) => `  ${whose(setting)}: released`),
      ...delivery.settings.map(plannedLine(deliveryName)),
      ...delivery.released.map((setting) => `  ${deliveryName(setting)}: released`),
      ...prices.settings.map(plannedLine(priceName, priceValueText)),
      ...prices.released.map((setting) => `  ${priceName(setting)}: released`),
      `Condition limits. ${versionText(notImported(LIMITS), states.limits)}`,
      `Delivery. ${versionText(notImported(DELIVERY), states.delivery)}`,
      `Prices. ${versionText(PRICES_NOT_IMPORTED, states.prices)}`,
    ];
    for (const line of lines) {
      // oxlint-disable-next-line no-await-in-loop -- one line at a time, in order.
      await out.print(clean(line));
    }
  }
};

// `heimdall-hub settings release <setting>`: ends the lock a manager holds on one
// setting, after a confirmation. It releases only what it showed: a change made
// meanwhile refuses it.
export const settingsReleaseAction: ActionHandler<typeof settingsRelease> = async (context) => {
  const { args, host, options, out, provided, signal, style } = context;
  const clean = (message: string) => style.escape(escapeControlCharacters(message));
  const { area: name, field } = args.setting;
  const isLimit = name === 'conditions';
  const system = options.system ?? null;
  if (!isLimit && system !== null) {
    out.fatal(
      `Nothing changed. ${name === 'prices' ? 'A price' : 'Delivery'} is one setting for the whole fleet, so leave out --system.`,
    );
  }
  const target = { field, system };
  const area: SettingsRules = {
    conditions: LIMITS_AREA,
    delivery: deliveryFor(host.home, provided.config).area,
    prices: PRICES_AREA,
  }[name];
  const called = { conditions: whose, delivery: deliveryName, prices: priceName }[name](target);
  const { settings, version } = await withDatabase(
    options.database,
    { out, signal, style },
    // Without a section it imports nothing, and nothing is locked before the import.
    (sql) => readNewestSettings(sql, area, { now: Date.now(), section: undefined }),
  );
  const [held] = lockedUnder(area, settings, target);
  const manager = held?.manager ?? null;
  if (held === undefined || manager === null) {
    await out.print(`Nothing changed. No manager holds ${called}.`);
    return;
  }
  const value = isLimit
    ? `${called} = ${String(held.value)} is managed by ${manager}.`
    : describeLock(area, { ...target, manager });
  for (const line of [
    field === 'channel' ? `${value} The lock covers its server, topic, and token.` : value,
    'Releasing it lets others change it again. It keeps its value and its origin.',
    `If the next configuration document of ${manager} still manages it, that document locks it again.`,
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one line at a time, in order.
    await out.print(clean(line));
  }
  const isSure = await confirm(context, {
    default: false,
    message: 'Release this lock?',
    option: 'yes',
    skipIfSupplied: true,
  });
  if (!isSure) {
    await out.print('Nothing changed.');
    return;
  }
  const result = await withDatabase(options.database, { out, signal, style }, (sql) =>
    sql.begin((tx) =>
      releaseSetting(tx, area, {
        ...target,
        actor: CLI_ACTOR,
        now: Date.now(),
        readVersion: version,
      }),
    ),
  );
  if (result.kind === 'stale') {
    out.fatal(`Nothing changed. The ${area.title} changed meanwhile. Run the command again.`);
  } else {
    await out.print(clean(`Released ${called} from ${manager}.`));
  }
};
