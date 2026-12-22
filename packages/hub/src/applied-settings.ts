import type { HubApplied, SettingSource } from '@heimdall/schema';

import { BUILTIN_LIMITS, parseConditionSection } from './condition-limits.ts';
import type { ConditionOverrides } from './condition-limits.ts';
import { SERVE_INPUTS } from './configuration.ts';
import type { ServeInput } from './configuration.ts';
import type { DeliveryChannel } from './delivery-config.ts';
import type { PriceSource } from './price-list.ts';
import {
  JOB_RUN_RETENTION_DAYS,
  RAW_RETENTION_MS,
  ROLLUP_RETENTION_MS,
  SERVICE_STOP_RETENTION_DAYS,
} from './retention.ts';

const DAY_MS = 86_400_000;

// How `serve` was started: the words after the program, its environment, and
// the configuration file's values as Loom parsed them.
export type StartInputs = {
  argv: readonly string[];
  config: unknown;
  env: Readonly<Record<string, string | undefined>>;
};

// Whether `argv` spells `--<flag>`, alone or as `--<flag>=value`, before a
// `--` that ends the options.
export const flagGiven = (argv: readonly string[], flag: string): boolean => {
  const end = argv.indexOf('--');
  const options = end === -1 ? argv : argv.slice(0, end);
  return options.some((word) => word === `--${flag}` || word.startsWith(`--${flag}=`));
};

// Whether the configuration file's values hold the dotted `path`.
const fileHas = (config: unknown, path: string): boolean => {
  let node = config;
  for (const key of path.split('.')) {
    if (typeof node !== 'object' || node === null || !(key in node)) {
      return false;
    }
    node = Object.entries(node).find(([name]) => name === key)?.[1];
  }
  return node !== undefined;
};

// Where Loom took an option's value from, by its order: the flag, then a
// non-empty environment variable, then the file key, else the built-in
// default. Read from how the Hub was started, never from the value.
export const sourceOf = (input: ServeInput, start: StartInputs): SettingSource => {
  if (flagGiven(start.argv, input.flag)) {
    return 'flag';
  }
  const variable = start.env[input.env];
  if (variable !== undefined && variable !== '') {
    return 'environment';
  }
  return fileHas(start.config, input.file) ? 'file' : 'builtin';
};

// A price source a reader may see: a list's scheme, host, and path, never its
// query or fragment, which could carry a key. The Hub refuses a URL with a
// user name or password before it gets here.
export const publicPriceSource = (source: PriceSource): HubApplied['priceSource']['value'] =>
  source.kind === 'off'
    ? { kind: 'off' }
    : { kind: 'list', url: `${source.url.origin}${source.url.pathname}` };

// What the `[conditions]` section sets for the fleet default and each System.
export const conditionOverrides = (section: unknown): ConditionOverrides => {
  const { systems, ...fleet } = parseConditionSection(section);
  return { fleet, systems: new Map(Object.entries(systems ?? {})) };
};

// What `serve` applied as it started listening, and where each value came
// from. It holds the database's source but not its URL, whether delivery has
// a token but not the topic or token, and how many models the overrides file
// prices but not its path.
export const appliedSettings = ({
  argv,
  config,
  delivery,
  env,
  listening,
  options,
  priceOverrideModels,
}: StartInputs & {
  delivery: DeliveryChannel | undefined;
  listening: string;
  options: {
    host: string;
    'insight-reader': string | undefined;
    port: number | string;
    'price-source': PriceSource;
  };
  priceOverrideModels: number | undefined;
}): HubApplied => {
  const start = { argv, config, env };
  const source = (input: ServeInput) => sourceOf(input, start);
  const section = (key: string) => (fileHas(config, key) ? 'file' : 'builtin');
  return {
    // Whether hub.toml has the section. The limits themselves are Hub settings,
    // which only a first start imports from it, and each has its own origin.
    conditions: { builtin: BUILTIN_LIMITS, source: section('conditions') },
    configFile: {
      valuesRead: typeof config === 'object' && config !== null && Object.keys(config).length > 0,
    },
    database: { source: source(SERVE_INPUTS.database) },
    delivery: {
      server: delivery === undefined ? null : delivery.url.host,
      source: section('delivery'),
      tokenSet: delivery?.token !== undefined,
    },
    host: { source: source(SERVE_INPUTS.host), value: options.host },
    insightReader: {
      source: source(SERVE_INPUTS['insight-reader']),
      value: options['insight-reader'] ?? null,
    },
    listening,
    port: { source: source(SERVE_INPUTS.port), value: String(options.port) },
    priceOverrides: {
      models: priceOverrideModels ?? null,
      source: source(SERVE_INPUTS['price-overrides']),
    },
    priceSource: {
      source: source(SERVE_INPUTS['price-source']),
      value: publicPriceSource(options['price-source']),
    },
    retention: {
      jobRunDays: JOB_RUN_RETENTION_DAYS,
      rawVitalsDays: RAW_RETENTION_MS / DAY_MS,
      rollupDays: ROLLUP_RETENTION_MS / DAY_MS,
      serviceStopDays: SERVICE_STOP_RETENTION_DAYS,
    },
  };
};
