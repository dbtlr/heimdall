import { z } from 'zod';

// Prices as Hub settings: the rules that the Hub and the dashboard's editor share,
// and the shape a caller gives and reads them in. One dated override is one
// setting. The price source is another.

// The model a Harness's usage has when nothing says which one it was.
export const UNATTRIBUTED_MODEL = 'unknown';

export const LITELLM_PRICE_LIST =
  'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';

// The prices of an entry, in dollars per million tokens. Only the first two are
// always there.
export const PRICE_KINDS = [
  'input',
  'output',
  'cacheRead',
  'cacheWrite5m',
  'cacheWrite1h',
] as const;
export type PriceKind = (typeof PRICE_KINDS)[number];

// A day in UTC, as `YYYY-MM-DD`, that exists. PostgreSQL has no year 0.
export const isDay = (text: string): boolean => {
  const at = Date.parse(`${text}T00:00:00Z`);
  return (
    /^\d{4}-\d{2}-\d{2}$/u.test(text) &&
    text >= '0001-01-01' &&
    !Number.isNaN(at) &&
    new Date(at).toISOString().startsWith(text)
  );
};

export const PRICE_RULE = 'Give a price of 0 or more.';
export const TOKENS_RULE = 'Give a whole number of tokens, 1 or more.';
const price = z.number({ error: PRICE_RULE }).nonnegative(PRICE_RULE);
const tokens = z.number({ error: TOKENS_RULE }).int(TOKENS_RULE).positive(TOKENS_RULE);

export const RESERVED_MODEL = `The model ${UNATTRIBUTED_MODEL} is reserved for usage a Harness cannot attribute to a model, and is never priced.`;

// A model id as the insight views match it: without the `-YYYYMMDD` suffix a dated
// id carries, which the views strip from a request's model, and never the
// reserved one.
const MAX_MODEL_LENGTH = 256;
const model = z
  .string()
  .max(MAX_MODEL_LENGTH, `Use a model id of at most ${String(MAX_MODEL_LENGTH)} characters.`)
  .regex(/^[A-Za-z0-9][A-Za-z0-9:_./@+-]*$/u, 'Use a model id.')
  .refine((id) => !/-\d{8}$/u.test(id), 'Name the model without a date suffix.')
  .refine((id) => id !== UNATTRIBUTED_MODEL, RESERVED_MODEL);

// What prices one model from a day on, for every prompt or for prompts over
// `promptOver` tokens. An absent price leaves a request that needs it unpriced.
export type PriceEntry = {
  cacheRead?: number;
  cacheWrite1h?: number;
  cacheWrite5m?: number;
  contextWindow: number;
  input: number;
  model: string;
  output: number;
  promptOver?: number;
  validFrom: string;
};

export const PriceEntrySchema = z
  .strictObject({
    cacheRead: price.optional(),
    cacheWrite1h: price.optional(),
    cacheWrite5m: price.optional(),
    contextWindow: tokens,
    input: price,
    model,
    output: price,
    promptOver: tokens.optional(),
    validFrom: z.string().refine(isDay, 'Use a day such as 2026-07-01.'),
  })
  .transform((parsed): PriceEntry => {
    // Optional keys are present only when given, as `PriceEntry` allows.
    const { cacheRead, cacheWrite1h, cacheWrite5m, promptOver, ...rest } = parsed;
    return {
      ...rest,
      ...(cacheRead === undefined ? {} : { cacheRead }),
      ...(cacheWrite1h === undefined ? {} : { cacheWrite1h }),
      ...(cacheWrite5m === undefined ? {} : { cacheWrite5m }),
      ...(promptOver === undefined ? {} : { promptOver }),
    };
  });

// Each part of `entry` that breaks a rule, and which.
export const overrideProblems = (entry: unknown): { message: string; part: string }[] =>
  (PriceEntrySchema.safeParse(entry).error?.issues ?? []).map(({ message, path }) => ({
    message,
    part: path.join('.'),
  }));

// What tells one override from another. No model has two that share it.
export type OverrideIdentity = {
  model: string;
  promptOver?: number | undefined;
  validFrom: string;
};

// An override's name as a Hub setting, such as `override.my-model@2026-07-01` or
// `override.my-model@2026-07-01@200000` for prompts over 200,000 tokens.
export const overrideField = ({ model: id, promptOver, validFrom }: OverrideIdentity): string =>
  `override.${id}@${validFrom}${promptOver === undefined ? '' : `@${String(promptOver)}`}`;

const OVERRIDE_FIELD = /^override\.(?<model>.+?)@(?<day>\d{4}-\d{2}-\d{2})(?:@(?<over>\d+))?$/su;

export const readOverrideField = (field: string): OverrideIdentity | undefined => {
  const { day = '', model: id = '', over } = OVERRIDE_FIELD.exec(field)?.groups ?? {};
  if (!isDay(day)) {
    return undefined;
  }
  return {
    model: id,
    ...(over === undefined ? {} : { promptOver: Number(over) }),
    validFrom: day,
  };
};

const DAY_FORMAT = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
  year: 'numeric',
});
export const dayText = (day: string): string =>
  isDay(day) ? DAY_FORMAT.format(new Date(`${day}T00:00:00Z`)) : day;

// "from 15 Nov 2026 for prompts over 272,000 tokens"
export const overrideReach = ({
  promptOver,
  validFrom,
}: Pick<OverrideIdentity, 'promptOver' | 'validFrom'>): string =>
  `from ${dayText(validFrom)} for ${
    promptOver === undefined
      ? 'all prompts'
      : `prompts over ${promptOver.toLocaleString('en-US')} tokens`
  }`;

export const SOURCE_RULE =
  'Give an http or https address without a user name or password, litellm for LiteLLM’s public list, or off.';

// A price source as the Hub stores it: `off`, or the address of a list. Undefined
// for anything else, such as an address with a user name or password, since a
// fetch sends none, or one as a reader is shown it.
export const readPriceSource = (typed: string): string | undefined => {
  const text = typed.trim();
  if (text === 'off') {
    return text;
  }
  if (text === 'litellm') {
    return LITELLM_PRICE_LIST;
  }
  const url = URL.canParse(text) ? new URL(text) : undefined;
  return url !== undefined &&
    /^https?:$/u.test(url.protocol) &&
    !text.includes('…') &&
    `${url.username}${url.password}` === ''
    ? url.href
    : undefined;
};

// A stored source as a reader may see it. A query or fragment can carry a key, so
// only that there is one is shown.
export const shownPriceSource = (stored: string): string => {
  if (stored === 'off') {
    return stored;
  }
  if (!URL.canParse(stored)) {
    return 'not an address';
  }
  const url = new URL(stored);
  return `${url.origin}${url.pathname}${`${url.search}${url.hash}` === '' ? '' : '?…'}`;
};

// Where a price came from, first the one that wins within a prompt tier.
export const PRICE_ORIGINS = ['override', 'fetched', 'bundled'] as const;
export type PriceOrigin = (typeof PRICE_ORIGINS)[number];

const DaySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
const Tokens = z.int().positive();
const Price = z.number().nonnegative();
const PricesShape = {
  cacheRead: Price.optional(),
  cacheWrite1h: Price.optional(),
  cacheWrite5m: Price.optional(),
  contextWindow: Tokens,
  input: Price,
  output: Price,
};
// The value of an override, whose name says the rest.
export const OverrideValueSchema = z.strictObject(PricesShape);
export type OverrideValue = z.infer<typeof OverrideValueSchema>;

// One price that the running Hub uses for a model from `from` on, unless one that
// wins over it covers the day. A null `promptOver` is for every prompt.
export const DatedPriceSchema = z.strictObject({
  ...PricesShape,
  from: DaySchema,
  promptOver: Tokens.nullable(),
  source: z.enum(PRICE_ORIGINS),
});
export type DatedPrice = z.infer<typeof DatedPriceSchema>;

// The one price of `prices`, all of one model, that a request in exactly this
// tier takes on `day`. The insight views choose by the same order. A request is
// in the highest tier its prompt reaches that has a price on its day.
export const inUseAt = (
  prices: readonly DatedPrice[],
  promptOver: number | null,
  day: string,
): DatedPrice | undefined => {
  const started = prices.filter((each) => each.promptOver === promptOver && each.from <= day);
  for (const source of PRICE_ORIGINS) {
    const newest = started
      .filter((each) => each.source === source)
      .toSorted((a, b) => (a.from < b.from ? 1 : -1))[0];
    if (newest !== undefined) {
      return newest;
    }
  }
  return undefined;
};

// Every prompt tier of `prices`, every prompt first and then the lowest.
export const tiersOf = (prices: readonly Pick<DatedPrice, 'promptOver'>[]): (number | null)[] =>
  [...new Set(prices.map((each) => each.promptOver))].toSorted((a, b) => (a ?? 0) - (b ?? 0));

// One override as a caller gives it. The Hub checks what each part holds, so its
// refusal can name the override and the part.
const OverrideNameShape = {
  model: z.string().describe('The exact model id, without a -YYYYMMDD suffix.'),
  promptOver: z
    .number()
    .optional()
    .describe('Applies to prompts over this many tokens. Leave it out to cover every prompt.'),
  validFrom: z.string().describe('The first UTC day it applies, such as 2026-07-01.'),
};
const dollars = (what: string) =>
  `The price of ${what}, in dollars per million tokens. Without it, a request that has them is unpriced.`;
export const PriceOverrideInputSchema = z.strictObject({
  ...OverrideNameShape,
  cacheRead: z.number().optional().describe(dollars('cache reads')),
  cacheWrite1h: z.number().optional().describe(dollars('1-hour cache writes')),
  cacheWrite5m: z
    .number()
    .optional()
    .describe(dollars('5-minute cache writes, or ones that give no time')),
  contextWindow: z.number().describe('The model’s context window, in tokens.'),
  input: z.number().describe('The price of input, in dollars per million tokens.'),
  output: z.number().describe('The price of output, in dollars per million tokens.'),
});
export type PriceOverrideInput = z.infer<typeof PriceOverrideInputSchema>;
export const OverrideNameSchema = z.strictObject(OverrideNameShape);

const SourceSchema = z
  .string()
  .describe(
    'Where the Hub fetches list prices from: litellm for LiteLLM’s public list, the http or https address of another list in its format, or off. Off keeps the prices already fetched.',
  );

// The prices section of a configuration document.
export const PricesDocumentSchema = z.strictObject({
  overrides: z.array(PriceOverrideInputSchema).optional(),
  source: SourceSchema.optional(),
});
export type PricesDocument = z.infer<typeof PricesDocumentSchema>;

// What changing prices takes, over the API and MCP alike: all of it or none. What
// it leaves out stays as it is.
export const ChangePricesInputSchema = z.strictObject({
  add: z
    .array(PriceOverrideInputSchema)
    .optional()
    .describe('New overrides. One that is there already refuses the change.'),
  change: z
    .array(PriceOverrideInputSchema)
    .optional()
    .describe(
      'Overrides that are there, by model, validFrom, and promptOver, each with every price it has from now on. To move one to another day or tier, remove it and add it.',
    ),
  remove: z.array(OverrideNameSchema).optional().describe('Overrides that are there, to remove.'),
  source: SourceSchema.optional(),
  version: z
    .int()
    .nonnegative()
    .describe('version.storedVersion of the model_prices read this change follows.'),
});
export type ChangePricesInput = z.infer<typeof ChangePricesInputSchema>;
