import type { HubApplied, SettingSource } from '@heimdall/schema';

import { BUILTIN_LIMITS, parseConditionSection } from './condition-limits.ts';
import type { ConditionOverrides } from './condition-limits.ts';
import { SERVE_INPUTS } from './configuration.ts';
import type { ServeInput } from './configuration.ts';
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

// What the `[conditions]` section sets for the fleet default and each System.
export const conditionOverrides = (section: unknown): ConditionOverrides => {
  const { systems, ...fleet } = parseConditionSection(section);
  return { fleet, systems: new Map(Object.entries(systems ?? {})) };
};

// What `serve` applied as it started listening, and where each value came
// from. It holds the database's source but not its URL. Delivery and prices are Hub
// settings, so nothing of them is here.
export const appliedSettings = ({
  argv,
  config,
  env,
  listening,
  options,
}: StartInputs & {
  listening: string;
  options: {
    host: string;
    'insight-reader': string | undefined;
    port: number | string;
  };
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
    host: { source: source(SERVE_INPUTS.host), value: options.host },
    insightReader: {
      source: source(SERVE_INPUTS['insight-reader']),
      value: options['insight-reader'] ?? null,
    },
    listening,
    port: { source: source(SERVE_INPUTS.port), value: String(options.port) },
    retention: {
      jobRunDays: JOB_RUN_RETENTION_DAYS,
      rawVitalsDays: RAW_RETENTION_MS / DAY_MS,
      rollupDays: ROLLUP_RETENTION_MS / DAY_MS,
      serviceStopDays: SERVICE_STOP_RETENTION_DAYS,
    },
  };
};
