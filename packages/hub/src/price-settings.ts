import {
  overrideField,
  overrideProblems,
  overrideReach,
  PriceEntrySchema,
  readOverrideField,
  readPriceSource,
  shownPriceSource,
  SOURCE_RULE,
} from '@heimdall/schema';
import type {
  ChangePricesInput,
  ConfigurationDocument,
  LimitProblem,
  OverrideIdentity,
  PriceOverrideInput,
  PricesDocument,
} from '@heimdall/schema';

import { sourceOf } from './applied-settings.ts';
import type { StartInputs } from './applied-settings.ts';
import { SERVE_INPUTS } from './configuration.ts';
import type { ServeInput } from './configuration.ts';
import type { DocumentParts } from './document-plan.ts';
import { InvalidSettingsError } from './invalid-settings.ts';
import { LITELLM_PRICE_LIST, parsePriceSource } from './price-list.ts';
import type { PriceSource } from './price-list.ts';
import { loadPriceOverrides, writePrices } from './price-table.ts';
import { BUNDLED_PRICES } from './prices.ts';
import type { PriceEntry } from './prices.ts';
import type { SettingEdit, SettingsArea, StoredSetting } from './stored-settings.ts';

// Prices as Hub settings, all of them for the fleet: the price source, and each
// dated override. An override is one setting, named by its model, its first day,
// and its prompt tier (`overrideField`), and its value is what is left: the prices
// and the context window. So a lock covers one override, and a removed one stays
// stored as cleared, which no document brings back.

export type PriceSettings = { overrides: PriceEntry[]; source: PriceSource };

const SOURCE = 'source';
const DEFAULT_SOURCE = { kind: 'list', url: new URL(LITELLM_PRICE_LIST) } as const;

const edit = (field: string, value: unknown): SettingEdit => ({ field, system: null, value });
const problem = (field: string, message: string, part?: string): LimitProblem => ({
  field,
  kind: 'value',
  message,
  ...(part !== undefined && { part }),
  system: null,
});

// What a refusal and a record call a setting.
export const priceSettingName = (field: string): string => {
  if (field === SOURCE) {
    return 'The price source';
  }
  const override = readOverrideField(field);
  return override === undefined
    ? field
    : `The override of ${override.model} ${overrideReach(override)}`;
};

const PART_WORDS: Record<string, string> = {
  cacheRead: 'the cache read price',
  cacheWrite1h: 'the 1-hour cache write price',
  cacheWrite5m: 'the 5-minute cache write price',
  contextWindow: 'the context window',
  input: 'the input price',
  model: 'the model',
  output: 'the output price',
  promptOver: 'the prompt tier',
  validFrom: 'the first day',
};

// A refusal names a few problems and counts the rest: a file can bring hundreds.
const MOST_PROBLEMS = 5;
const explain = (problems: readonly LimitProblem[]): string => {
  const sentences = problems.flatMap((each) => {
    if (each.kind !== 'value') {
      return [];
    }
    const { field, message, part } = each;
    return [
      part === undefined
        ? message
        : `${priceSettingName(field)}, ${PART_WORDS[part] ?? part}: ${message}`,
    ];
  });
  const more = sentences.length - MOST_PROBLEMS;
  return [
    ...sentences.slice(0, MOST_PROBLEMS),
    ...(more > 0 ? [`${String(more)} more ${more === 1 ? 'value is' : 'values are'} wrong.`] : []),
  ].join(' ');
};

const UNKNOWN = 'The prices hold a setting this Hub does not know.';

// The entry that a stored override comes to.
const entryOf = (identity: OverrideIdentity, value: unknown) => ({
  ...(typeof value === 'object' ? value : {}),
  ...identity,
});

const read = (settings: readonly SettingEdit[]): PriceSettings => {
  const problems: LimitProblem[] = [];
  const overrides: PriceEntry[] = [];
  let source: PriceSource = DEFAULT_SOURCE;
  for (const { field, system, value } of settings) {
    const identity = readOverrideField(field);
    if (system !== null || (field !== SOURCE && identity === undefined)) {
      problems.push(problem(field, UNKNOWN));
    } else if (value !== null && identity === undefined) {
      const parsed = typeof value === 'string' ? parsePriceSource(value) : undefined;
      if (parsed === undefined) {
        problems.push(problem(field, SOURCE_RULE));
      } else {
        source = parsed;
      }
    } else if (value !== null && identity !== undefined) {
      const entry = entryOf(identity, value);
      const found = overrideProblems(entry);
      problems.push(...found.map(({ message, part }) => problem(field, message, part)));
      if (found.length === 0) {
        overrides.push(PriceEntrySchema.parse(entry));
      }
    }
  }
  if (problems.length > 0) {
    throw new InvalidSettingsError(explain(problems), problems);
  }
  return { overrides, source };
};

// What startup configuration says of prices. The file is read before anything
// needs it, and only an import fails on one that cannot be read.
export type PriceInputs = {
  overrides?: { entries: PriceEntry[] } | { error: Error };
  source?: string;
};

// The price source and the overrides file that a process was started with, which only
// the Hub's start imports and `prices update` compares with the imported ones, each
// from its flag, then its variable, then `[prices]`, or undefined without either.
export const readPriceInputs = async (start: StartInputs): Promise<PriceInputs | undefined> => {
  const source = inputText(SERVE_INPUTS['price-source'], start);
  const path = inputText(SERVE_INPUTS['price-overrides'], start);
  if (source === undefined && path === undefined) {
    return undefined;
  }
  return {
    ...(path !== undefined && {
      overrides: await loadPriceOverrides(path).then(
        (entries) => ({ entries }),
        (error: unknown) => ({ error: error instanceof Error ? error : new Error(String(error)) }),
      ),
    }),
    ...(source !== undefined && { source }),
  };
};

// The value of an input as it was given, by the order Loom takes them.
const inputText = (input: ServeInput, { argv, config, env }: StartInputs): string | undefined => {
  switch (sourceOf(input, { argv, config, env })) {
    case 'flag': {
      const word = `--${input.flag}`;
      const at = argv.findLastIndex((each) => each === word || each.startsWith(`${word}=`));
      const given = argv[at] ?? '';
      return given === word ? argv[at + 1] : given.slice(word.length + 1);
    }
    case 'environment': {
      return env[input.env];
    }
    case 'file': {
      let node = config;
      for (const key of input.file.split('.')) {
        node = Object.entries(node ?? {}).find(([name]) => name === key)?.[1];
      }
      return typeof node === 'string' ? node : undefined;
    }
    default: {
      return undefined;
    }
  }
};

const overrideEdit = ({
  model,
  promptOver,
  validFrom,
  ...value
}: PriceOverrideInput): SettingEdit =>
  edit(
    overrideField({ model, promptOver, validFrom }),
    Object.fromEntries(Object.entries(value).filter(([, each]) => each !== undefined)),
  );

const startup = (section: unknown): SettingEdit[] => {
  const { overrides, source } = (section ?? {}) as PriceInputs;
  if (overrides !== undefined && 'error' in overrides) {
    throw overrides.error;
  }
  const parsed = source === undefined ? undefined : parsePriceSource(source);
  if (source !== undefined && parsed === undefined) {
    throw new Error(
      'The price source is not an http or https address without a user name or password, or off.',
    );
  }
  return [
    ...(parsed === undefined
      ? []
      : [edit(SOURCE, parsed.kind === 'off' ? 'off' : parsed.url.href)]),
    ...(overrides?.entries ?? []).map(overrideEdit),
  ];
};

// A source that is not one stays as typed, for `check` to refuse.
const sourceEdits = (typed: string | undefined): SettingEdit[] =>
  typed === undefined ? [] : [edit(SOURCE, readPriceSource(typed) ?? typed)];

const sourceProblems = (typed: string | undefined): LimitProblem[] =>
  typed !== undefined && readPriceSource(typed) === undefined ? [problem(SOURCE, SOURCE_RULE)] : [];

const entryProblems = (entries: readonly PriceOverrideInput[]): LimitProblem[] =>
  entries.flatMap((entry) =>
    overrideProblems(entry).map(({ message, part }) =>
      problem(overrideField(entry), message, part),
    ),
  );

// Each override that `named` has more than once.
const repeated = (named: readonly OverrideIdentity[]): LimitProblem[] => {
  const seen = new Set<string>();
  const found = new Map<string, LimitProblem>();
  for (const each of named) {
    const field = overrideField(each);
    if (seen.has(field)) {
      found.set(
        field,
        problem(field, `Give the override of ${each.model} ${overrideReach(each)} once.`),
      );
    }
    seen.add(field);
  }
  return [...found.values()];
};

type Checked = {
  check: (stored: readonly StoredSetting[]) => LimitProblem[];
  edits: SettingEdit[];
};

// Overrides to store whether they are there or not, which a command gives.
export type PutPrices = { put?: PriceOverrideInput[] };

// The edits that a change names, and what is wrong with it as given. What it
// leaves out is no edit.
export const priceEdits = ({
  add = [],
  change = [],
  put = [],
  remove = [],
  source,
}: Omit<ChangePricesInput, 'version'> & PutPrices): Checked => ({
  check: (stored) => {
    const held = new Set(stored.flatMap(({ field, value }) => (value === null ? [] : [field])));
    const missing = (named: readonly OverrideIdentity[], to: string) =>
      named
        .filter((each) => !held.has(overrideField(each)))
        .map((each) =>
          problem(
            overrideField(each),
            `There is no override of ${each.model} ${overrideReach(each)} to ${to}.`,
          ),
        );
    return [
      ...sourceProblems(source),
      ...entryProblems([...add, ...change, ...put]),
      ...repeated([...add, ...change, ...put, ...remove]),
      ...add
        .filter((entry) => held.has(overrideField(entry)))
        .map((entry) =>
          problem(
            overrideField(entry),
            `${entry.model} already has an override ${overrideReach(entry)}.`,
          ),
        ),
      ...missing(change, 'change'),
      ...missing(remove, 'remove'),
    ];
  },
  edits: [
    ...sourceEdits(source),
    ...[...add, ...change, ...put].map(overrideEdit),
    ...remove.map((each) => edit(overrideField(each), null)),
  ],
});

const documentEdits = ({ overrides = [], source }: PricesDocument = {}): SettingEdit[] => [
  ...sourceEdits(source),
  ...overrides.map(overrideEdit),
];

const documentProblems = ({ overrides = [], source }: PricesDocument = {}): LimitProblem[] => [
  ...sourceProblems(source),
  ...entryProblems(overrides),
  ...repeated(overrides),
];

// The prices each part of a configuration document names, and what is wrong with
// them. No part gives an override twice, and neither do the two together.
export const documentPrices = ({
  initial,
  managed,
}: ConfigurationDocument): { check: Checked['check']; document: DocumentParts } => ({
  check: () => [...documentProblems(initial?.prices), ...documentProblems(managed?.prices)],
  document: {
    initial: documentEdits(initial?.prices),
    managed: documentEdits(managed?.prices),
  },
});

// A value as a record, an answer, or a command may show it: an address can hold a
// key in its query.
export const shownPrice = ({ field, value }: SettingEdit): unknown =>
  field === SOURCE && typeof value === 'string' ? shownPriceSource(value) : value;

export const PRICES_AREA: SettingsArea<PriceSettings> = {
  // A copy that an older Hub loaded from its own file is put right here too.
  derive: (tx, { overrides }) =>
    writePrices(tx, { bundled: BUNDLED_PRICES, configured: overrides }),
  explain,
  inspect: async ({ source }) => ({
    inUse: { source: shownPriceSource(source.kind === 'off' ? 'off' : source.url.href) },
    warning: null,
  }),
  // The derived prices stay as they are, and nothing says which list was fetched.
  lastUsed: async () => undefined,
  lockName: ({ field }) => priceSettingName(field),
  name: 'prices',
  read,
  shown: shownPrice,
  startup,
  title: 'prices',
};
