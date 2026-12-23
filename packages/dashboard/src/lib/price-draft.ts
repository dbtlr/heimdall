import {
  LITELLM_PRICE_LIST,
  overrideField,
  overrideProblems,
  PRICE_KINDS,
  readPriceSource,
  shownPriceSource,
} from '@heimdall/schema';
import type {
  ChangePricesInput,
  LimitProblem,
  PriceKind,
  PriceOverrideInput,
  PricesRead,
  StoredOverride,
  StoredPriceSource,
} from '@heimdall/schema';

import { isQueryHidden, priceText } from './price-words.ts';
import { taskStore } from './setting-drafts.ts';
import type { SettingRefusal } from './setting-refusal.ts';

// What this browser has started on prices, and what that comes to against the page
// as last read. Each override of a model has a draft of its own, and so has a new
// one, so opening one never costs another.

export type OverridePart = PriceKind | 'contextWindow' | 'promptOver' | 'validFrom';
export type OverrideTexts = Readonly<Record<OverridePart, string>>;

export type OverrideDraft = {
  // The override as it was when the draft began, or null for a new one.
  base: StoredOverride | null;
  isRemoved: boolean;
  texts: OverrideTexts;
};

export type SourceChoice = 'list' | 'litellm' | 'off';
export type SourceDraft = {
  address: string;
  // What was stored when the draft began, null for the built-in list.
  base: StoredPriceSource | null;
  choice: SourceChoice;
};

type Task<Draft> = {
  isPending: boolean;
  // The last change this browser made here, as the store's `version`.
  made?: { text: string; version: number } | undefined;
  refusal?: SettingRefusal<Draft> | undefined;
  // When the newest change that the page showed was made, as the last draft went out.
  shownAt?: string | undefined;
};

// The form for a new override, beside the ones named by their fields.
export const NEW = 'new';

export type ModelTask = Task<OverrideDraft | undefined> & {
  drafts: Readonly<Record<string, OverrideDraft>>;
  // The form that is open: `NEW`, or an override's field.
  open?: string | undefined;
};
export type SourceTask = Task<SourceDraft | undefined> & {
  draft?: SourceDraft | undefined;
  isEditing: boolean;
};

const NO_MODEL_TASK: ModelTask = { drafts: {}, isPending: false };
const NO_SOURCE_TASK: SourceTask = { isEditing: false, isPending: false };

export const modelTasks = taskStore<ModelTask>();
export const sourceTasks = taskStore<SourceTask>();
const SOURCE = 'source';

export const modelTask = (model: string) => modelTasks.get(model) ?? NO_MODEL_TASK;
export const updateModel = (model: string, change: Partial<ModelTask>) =>
  modelTasks.set(model, { ...modelTask(model), ...change });
export const useModelTask = (model: string) => modelTasks.useTasks().get(model) ?? NO_MODEL_TASK;

export const sourceTask = () => sourceTasks.get(SOURCE) ?? NO_SOURCE_TASK;
export const updateSource = (change: Partial<SourceTask>) =>
  sourceTasks.set(SOURCE, { ...sourceTask(), ...change });
export const useSourceTask = () => sourceTasks.useTasks().get(SOURCE) ?? NO_SOURCE_TASK;

const tokensText = (tokens: number) => tokens.toLocaleString('en-US');

// The texts of an override's fields while nothing is typed in them.
export const textsOf = (override: StoredOverride): OverrideTexts => {
  const price = (kind: PriceKind) => {
    const value = override[kind];
    return value === undefined ? '' : priceText(value);
  };
  return {
    cacheRead: price('cacheRead'),
    cacheWrite1h: price('cacheWrite1h'),
    cacheWrite5m: price('cacheWrite5m'),
    contextWindow: tokensText(override.contextWindow),
    input: price('input'),
    output: price('output'),
    promptOver: override.promptOver === null ? '' : tokensText(override.promptOver),
    validFrom: override.validFrom,
  };
};

// A new override's texts: from today, for the context window the model has now.
export const newTexts = (day: string, contextWindow: number | undefined): OverrideTexts => ({
  cacheRead: '',
  cacheWrite1h: '',
  cacheWrite5m: '',
  contextWindow: contextWindow === undefined ? '' : tokensText(contextWindow),
  input: '',
  output: '',
  promptOver: '',
  validFrom: day,
});

// A number as people type one, `$` and thousands separators included, or
// undefined for an empty field. Text that is no number is NaN, which no rule takes.
// So is a comma anywhere else: `2,50` and `0,250` are decimals to who types them.
const numberIn = (text: string): number | undefined => {
  const plain = text.trim().replace(/^\$/u, '').replaceAll(/\s/gu, '');
  if (plain === '') {
    return undefined;
  }
  return /^-?(?:\d+\.?\d*|\.\d+|[1-9]\d{0,2}(?:,\d{3})+(?:\.\d*)?)$/u.test(plain)
    ? Number(plain.replaceAll(',', ''))
    : Number.NaN;
};

const PARTS: readonly OverridePart[] = ['validFrom', 'promptOver', ...PRICE_KINDS, 'contextWindow'];

export const sameTexts = (a: OverrideTexts, b: OverrideTexts) =>
  PARTS.every((part) => isSameText(part, a[part], b[part]));
export const isSameText = (part: OverridePart, a: string, b: string) =>
  part === 'validFrom' ? a.trim() === b.trim() : Object.is(numberIn(a), numberIn(b));

// What a draft would store. A required part that is empty is left out.
export type DraftedEntry = {
  [Part in keyof PriceOverrideInput]?: PriceOverrideInput[Part] | undefined;
} & { model: string };
export const entryOf = (model: string, texts: OverrideTexts): DraftedEntry => ({
  cacheRead: numberIn(texts.cacheRead),
  cacheWrite1h: numberIn(texts.cacheWrite1h),
  cacheWrite5m: numberIn(texts.cacheWrite5m),
  contextWindow: numberIn(texts.contextWindow),
  input: numberIn(texts.input),
  model,
  output: numberIn(texts.output),
  promptOver: numberIn(texts.promptOver),
  validFrom: texts.validFrom.trim() === '' ? undefined : texts.validFrom.trim(),
});

const REQUIRED = ['validFrom', 'input', 'output', 'contextWindow'] as const;

export type OverrideDrafting = {
  // The stored override that somebody else changed since the draft began, or null
  // for one they removed. Undefined while it is as it was.
  changed: StoredOverride | null | undefined;
  draft: OverrideDraft;
  // The stored override that is already where the draft would put one.
  duplicate: StoredOverride | undefined;
  entry: DraftedEntry;
  // What to send, less the version.
  input: Pick<ChangePricesInput, 'add' | 'change' | 'remove'>;
  isDrafted: boolean;
  missing: readonly (typeof REQUIRED)[number][];
  // What the Hub would refuse, by the rules it goes by.
  problems: readonly LimitProblem[];
};

const nameOf = ({ model, promptOver, validFrom }: StoredOverride) => ({
  model,
  ...(promptOver !== null && { promptOver }),
  validFrom,
});

const sameValue = (a: StoredOverride, b: StoredOverride) => sameTexts(textsOf(a), textsOf(b));

export const draftingOf = (
  model: string,
  draft: OverrideDraft,
  overrides: readonly StoredOverride[],
  device?: string,
): OverrideDrafting => {
  const { base, isRemoved, texts } = draft;
  const entry = entryOf(model, texts);
  const now = base === null ? undefined : overrides.find(({ field }) => field === base.field);
  const field = overrideField({
    model,
    promptOver: entry.promptOver,
    validFrom: entry.validFrom ?? '',
  });
  const isOwn = now?.setBy?.kind === 'device' && now.setBy.id === device;
  let changed: OverrideDrafting['changed'];
  if (base !== null && now === undefined) {
    changed = null;
  } else if (base !== null && now !== undefined && !isOwn && !sameValue(base, now)) {
    changed = now;
  }
  const missing = REQUIRED.filter((part) => entry[part] === undefined);
  // Nothing is sent while a part is missing.
  const {
    contextWindow = Number.NaN,
    input: inputPrice = Number.NaN,
    output = Number.NaN,
    validFrom = '',
  } = entry;
  const complete = { ...entry, contextWindow, input: inputPrice, output, validFrom };
  let input: OverrideDrafting['input'] = { add: [complete] };
  if (now !== undefined) {
    if (isRemoved) {
      input = { remove: [nameOf(now)] };
    } else if (field === now.field) {
      input = { change: [complete] };
    } else {
      input = { add: [complete], remove: [nameOf(now)] };
    }
  }
  return {
    changed,
    draft,
    duplicate: isRemoved
      ? undefined
      : overrides.find((each) => each.field === field && each.field !== now?.field),
    entry,
    input,
    // Nothing is left to remove once somebody else has.
    isDrafted: isRemoved ? now !== undefined : base === null || !sameTexts(texts, textsOf(base)),
    missing: isRemoved ? [] : missing,
    problems: isRemoved
      ? []
      : overrideProblems(entry)
          .filter(({ part }) => !missing.some((each) => each === part))
          .map(({ message, part }) => ({ field, kind: 'value', message, part, system: null })),
  };
};

// What a browser holds of one override once the Hub took `sent`: whatever was typed
// after it went out, which now changes the override that is stored.
export const draftAfter = (
  draft: OverrideDraft | undefined,
  sent: OverrideDraft,
  stored: StoredOverride | undefined,
): OverrideDraft | undefined => {
  if (
    draft === undefined ||
    (sameTexts(draft.texts, sent.texts) && draft.isRemoved === sent.isRemoved)
  ) {
    return undefined;
  }
  return { ...draft, base: stored ?? null };
};

// The override that a draft stores, as the page will read it.
const asStored = (model: string, { texts }: OverrideDraft): StoredOverride => {
  const { cacheRead, cacheWrite1h, cacheWrite5m, ...entry } = entryOf(model, texts);
  const { contextWindow = 0, input = 0, output = 0, promptOver, validFrom = '' } = entry;
  return {
    ...(cacheRead !== undefined && { cacheRead }),
    ...(cacheWrite1h !== undefined && { cacheWrite1h }),
    ...(cacheWrite5m !== undefined && { cacheWrite5m }),
    contextWindow,
    field: overrideField({ model, promptOver, validFrom }),
    input,
    manager: null,
    model,
    origin: 'set',
    output,
    promptOver: promptOver ?? null,
    setAt: new Date().toISOString(),
    setBy: null,
    validFrom,
  };
};

// Takes the draft `key` off the page once the Hub has `sent`, and closes its form.
// What was typed after it went out stays, with its form open, as a change of the
// override that is now stored.
export const settleOverride = (
  model: string,
  { key, sent }: { key: string; sent: OverrideDraft },
) => {
  const { drafts, open } = modelTask(model);
  const { [key]: draft, ...others } = drafts;
  const stored = sent.isRemoved ? undefined : asStored(model, sent);
  const left = draftAfter(draft, sent, stored);
  const next = stored?.field ?? NEW;
  const isLeftOpen = open === key ? undefined : open;
  updateModel(model, {
    drafts: left === undefined ? others : { ...others, [next]: left },
    open: left !== undefined && open === key ? next : isLeftOpen,
  });
};

// Whether the page shows the change whose answer was lost: the stored value is the
// one that was sent, and nothing less will do.
export const isOverrideFound = (
  model: string,
  sent: OverrideDraft,
  overrides: readonly StoredOverride[],
): boolean => {
  const { promptOver, validFrom = '' } = entryOf(model, sent.texts);
  const field = overrideField({ model, promptOver, validFrom });
  const now = overrides.find((each) => each.field === field);
  const isBaseGone =
    sent.base === null ||
    sent.base.field === field ||
    !overrides.some((each) => each.field === sent.base?.field);
  if (sent.isRemoved) {
    return sent.base !== null && !overrides.some((each) => each.field === sent.base?.field);
  }
  return now !== undefined && isBaseGone && sameTexts(textsOf(now), sent.texts);
};

// ---- The price source.

type SourceValue = StoredPriceSource['value'];

export const choiceOf = (value: SourceValue | null): SourceChoice => {
  if (value === null || (value.kind === 'list' && value.url === LITELLM_PRICE_LIST)) {
    return 'litellm';
  }
  return value.kind === 'off' ? 'off' : 'list';
};

// The address to begin with. One that hides a query cannot be sent back as it is.
const addressOf = (value: SourceValue | null) =>
  value?.kind === 'list' && choiceOf(value) === 'list' && !isQueryHidden(value) ? value.url : '';

export const sourceDraftOf = (stored: StoredPriceSource | null): SourceDraft => ({
  address: addressOf(stored?.value ?? null),
  base: stored,
  choice: choiceOf(stored?.value ?? null),
});

// Two addresses that differ only in a hidden query read alike, and only when each was
// set tells them apart.
const isSameSource = (a: StoredPriceSource | null, b: StoredPriceSource | null) => {
  const [from, to] = [a?.value ?? null, b?.value ?? null];
  return (
    choiceOf(from) === choiceOf(to) &&
    (choiceOf(from) !== 'list' ||
      (JSON.stringify(from) === JSON.stringify(to) &&
        (!isQueryHidden(to) || a?.setAt === b?.setAt)))
  );
};

export type SourceDrafting = {
  changed: StoredPriceSource | null | undefined;
  draft: SourceDraft;
  isDrafted: boolean;
  isMissing: boolean;
  problems: readonly LimitProblem[];
  source: string;
};

export const sourceDraftingOf = (
  { source: { stored } }: Pick<PricesRead, 'source'>,
  task: SourceTask,
  device?: string,
): SourceDrafting => {
  const draft = task.draft ?? sourceDraftOf(stored);
  const { address, base, choice } = draft;
  const isOwn = stored?.setBy?.kind === 'device' && stored.setBy.id === device;
  const value = stored?.value ?? null;
  const source = choice === 'list' ? address.trim() : choice;
  return {
    changed: isOwn || isSameSource(base, stored) ? undefined : stored,
    draft,
    isDrafted:
      task.draft !== undefined &&
      (choice !== choiceOf(value) || (choice === 'list' && address.trim() !== addressOf(value))),
    isMissing: choice === 'list' && source === '',
    problems:
      choice === 'list' &&
      source !== '' &&
      // `off` and `litellm` name a source elsewhere. Here they are no address.
      (!URL.canParse(source) || readPriceSource(source) === undefined)
        ? [{ field: 'source', kind: 'value', message: SOURCE_RULE_SHORT, system: null }]
        : [],
    source,
  };
};

// The source that `sent` stored at `setAt`, as the page will read it.
export const sourceStoredBy = (
  { address, choice }: SourceDraft,
  setAt: string,
): StoredPriceSource => {
  const shown = shownPriceSource(readPriceSource(choice === 'list' ? address : choice) ?? '');
  return {
    manager: null,
    origin: 'set',
    setAt,
    setBy: null,
    value: shown === 'off' ? { kind: 'off' } : { kind: 'list', url: shown },
  };
};

// What a browser holds of the source once the Hub took `sent`: whatever was chosen or
// typed after it went out, which now changes the source that is stored.
export const sourceDraftAfter = (
  draft: SourceDraft | undefined,
  sent: SourceDraft,
  stored: StoredPriceSource | null,
): SourceDraft | undefined =>
  draft === undefined || (draft.choice === sent.choice && draft.address === sent.address)
    ? undefined
    : { ...draft, base: stored };

const SOURCE_RULE_SHORT = 'Give an http or https address without a user name or password.';

export const isSourceFound = (
  { source: { stored } }: Pick<PricesRead, 'source'>,
  sent: SourceDraft,
): boolean => {
  const value = stored?.value ?? null;
  if (choiceOf(value) !== sent.choice || stored === null) {
    return false;
  }
  return (
    sent.choice !== 'list' ||
    (value?.kind === 'list' && value.url === readPriceSource(sent.address))
  );
};
