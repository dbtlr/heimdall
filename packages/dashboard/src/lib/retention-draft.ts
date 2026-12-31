import {
  BUILTIN_RETENTION,
  RETENTION_FIELDS,
  RETENTION_RANGES,
  retentionValueProblem,
} from '@heimdall/schema';
import type {
  HubSettingsRead,
  LimitProblem,
  RetentionField,
  StoredRetention,
} from '@heimdall/schema';

import type { Reach } from '../server/retention.ts';
import { taskStore } from './setting-drafts.ts';
import type { SettingRefusal } from './setting-refusal.ts';

// What this browser has started on the retention windows, and what that comes to
// against the page as last read. Each window has a draft of its own.

const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;

export type RetentionRead = HubSettingsRead['retention'];

type WindowWords = {
  // What the bars count, before "kept each day".
  counts: string;
  item: string;
  title: string;
  // What a sentence calls it.
  name: string;
};
export const WINDOW_WORDS: Record<RetentionField, WindowWords> = {
  rawVitalsDays: { counts: 'Readings', item: 'raw', name: 'raw Vitals', title: 'Raw Vitals' },
  rollupDays: {
    counts: 'Averages',
    item: 'rollups',
    name: 'five-minute rollups',
    title: 'Five-minute rollups',
  },
};
export const retentionFieldOf = (item: string | undefined): RetentionField | undefined =>
  RETENTION_FIELDS.find((field) => WINDOW_WORDS[field].item === item);
export const retentionAnchor = (field: RetentionField) => `retention-${WINDOW_WORDS[field].item}`;

export const daysText = (days: number) =>
  `${days.toLocaleString('en-US')} ${days === 1 ? 'day' : 'days'}`;
export const rangeText = (field: RetentionField) => {
  const { max, min } = RETENTION_RANGES[field];
  return `From ${String(min)} to ${max.toLocaleString('en-US')}.`;
};

export type RetentionTask = {
  // The version that this browser's latest change stored. After a read that failed, what the
  // page shows as stored is older than the draft until it has read that version.
  awaits?: number | undefined;
  // What was stored when the draft began.
  base?: number | undefined;
  isEditing: boolean;
  isPending: boolean;
  refusal?: SettingRefusal<number> | undefined;
  // What is typed in the field; undefined while nothing is.
  text?: string | undefined;
};

const NO_TASK: RetentionTask = { isEditing: false, isPending: false };
export const retentionTasks = taskStore<RetentionTask>();
export const retentionTask = (field: RetentionField) => retentionTasks.get(field) ?? NO_TASK;
export const updateRetention = (field: RetentionField, change: Partial<RetentionTask>) =>
  retentionTasks.set(field, { ...retentionTask(field), ...change });
export const useRetentionTask = (field: RetentionField) =>
  retentionTasks.useTasks().get(field) ?? NO_TASK;

export const storedWindow = (
  { stored }: Pick<RetentionRead, 'stored'>,
  field: RetentionField,
): StoredRetention | undefined => stored.find((each) => each.field === field);

// How long a window is as stored, whether or not the Hub uses that yet.
export const storedDays = (read: Pick<RetentionRead, 'stored'>, field: RetentionField): number =>
  storedWindow(read, field)?.value ?? BUILTIN_RETENTION[field];

// How long the Hub keeps it now, or what is stored where no Hub says.
export const activeDays = (read: RetentionRead, field: RetentionField): number =>
  read[field].value ?? storedDays(read, field);

// Digits, with thousands separators where they belong.
const daysIn = (text: string): number =>
  /^\s*(?:\d+|\d{1,3}(?:,\d{3})+)\s*$/u.test(text) ? Number(text.replaceAll(',', '')) : Number.NaN;

// What is left of the draft of a window once the Hub has stored `sent` days: the length
// typed after that went out, in the editor it is being typed in.
export const draftAfter = (
  field: RetentionField,
  sent: number,
): Pick<RetentionTask, 'base' | 'isEditing' | 'text'> => {
  const { isEditing, text } = retentionTask(field);
  return text === undefined || daysIn(text) === sent
    ? { base: undefined, isEditing: false, text: undefined }
    : { base: sent, isEditing, text };
};

export type RetentionDrafting = {
  // The length drafted, or undefined for one that is no length. It is the stored one
  // while nothing is typed.
  days: number | undefined;
  // Whether the draft differs from what is stored.
  isDrafted: boolean;
  // Whether what is stored changed after the draft began.
  isMoved: boolean;
  isShorter: boolean;
  problem: LimitProblem | undefined;
  text: string;
};

export const retentionDraftingOf = (
  read: Pick<RetentionRead, 'stored'>,
  field: RetentionField,
  { base, text }: RetentionTask,
): RetentionDrafting => {
  const stored = storedDays(read, field);
  const typed = text === undefined ? stored : daysIn(text);
  const problem = retentionValueProblem(field, typed);
  const isDrafted = text !== undefined && typed !== stored;
  return {
    days: problem === undefined ? typed : undefined,
    isDrafted,
    isMoved: isDrafted && base !== undefined && base !== stored,
    isShorter: isDrafted && typed < stored,
    problem,
    text: text ?? stored.toLocaleString('en-US'),
  };
};

// How long after its cutoff a row can still be there, until a prune takes it.
const PRUNE_LAG_MS = 2 * HOUR_MS;

// The most weeks a window draws one by one. Past it, each bar stands for several.
const MOST_BARS = 78;

export type ReachPart = {
  // `goes` is what a prune deletes, `empty` a time that nothing is kept from, and
  // `kept` the rest.
  kind: 'empty' | 'goes' | 'kept';
  rows: number;
  // How much of the chart's width it takes, in bars.
  size: number;
};
export type ReachView = {
  // How many days each bar stands for.
  barDays: number;
  // Where the window ends, as a share of the width; undefined where nothing goes.
  cut: number | undefined;
  // When the chart starts.
  from: number;
  // Whether it spans enough of a year for its dates to name theirs.
  isLong: boolean;
  most: number;
  // From the oldest to now.
  parts: ReachPart[];
  // The rows within the window that is in use.
  rows: number;
};

// The history that is held, as bars from the oldest to `now`, against a window of
// `days`: what it would delete, and what it has yet to fill. A bar that the window ends
// in is split there.
export const reachView = (
  { bars, oldestAt, widthMs }: Reach,
  { active, days, now }: { active: number; days: number; now: number },
): ReachView => {
  const ages = bars.toReversed();
  const heldMs = oldestAt === null ? 0 : Math.max(0, now - Date.parse(oldestAt));
  // Rows just past the window in use are only waiting for the prune that is due.
  const reachMs =
    heldMs > active * DAY_MS && heldMs <= active * DAY_MS + PRUNE_LAG_MS ? active * DAY_MS : heldMs;
  const longest = Math.max(reachMs, days * DAY_MS);
  // Days are few enough to draw each one.
  const steps = widthMs === DAY_MS ? [1] : [1, 4, 13];
  const step = steps.find((each) => longest / (widthMs * each) <= MOST_BARS) ?? steps.at(-1) ?? 1;
  const barMs = widthMs * step;
  const rowsAt = (age: number) =>
    ages.slice(age * step, (age + 1) * step).reduce((sum, rows) => sum + rows, 0);
  // A bar that anything is held from is one that is held, as far as the window in use goes.
  const heldEnd = Math.min(
    Math.ceil(reachMs / barMs - 1e-6),
    // A day is counted in the week that it ends in, so the oldest can be a bar later.
    Math.ceil(bars.length / step),
    Math.max(reachMs, active * DAY_MS) / barMs,
  );
  const windowEnd = (days * DAY_MS) / barMs;
  const total = Math.max(heldEnd, windowEnd);
  const parts: ReachPart[] = [];
  for (let age = 0; age < total; age += 1) {
    const end = Math.min(age + 1, total);
    const split = Math.min(end, Math.max(age, windowEnd));
    const held = Math.min(end, Math.max(age, heldEnd));
    const rows = rowsAt(age);
    const add = (kind: ReachPart['kind'], from: number, to: number) => {
      if (to - from > 1e-6) {
        parts.push({ kind, rows: kind === 'empty' ? 0 : rows, size: to - from });
      }
    };
    add('kept', age, Math.min(split, held));
    add('goes', split, held);
    add('empty', held, end);
  }
  const goes = parts.some(({ kind }) => kind === 'goes');
  return {
    barDays: barMs / DAY_MS,
    cut: goes ? 1 - windowEnd / total : undefined,
    from: now - total * barMs,
    isLong: total * barMs > 300 * DAY_MS,
    most: Math.max(0, ...Array.from({ length: Math.ceil(total) }, (_, age) => rowsAt(age))),
    parts: parts.toReversed(),
    rows: bars.reduce((sum, rows) => sum + rows, 0),
  };
};

export const barsText = (field: RetentionField, barDays: number) => {
  if (barDays === 1 || barDays === 7) {
    return `${WINDOW_WORDS[field].counts} kept each ${barDays === 1 ? 'day' : 'week'}`;
  }
  return `${WINDOW_WORDS[field].counts} kept each ${String(barDays / 7)} weeks`;
};
export const mostText = (view: ReachView) => {
  const width =
    view.barDays === 1 || view.barDays === 7
      ? `a ${view.barDays === 1 ? 'day' : 'week'}`
      : `${String(view.barDays / 7)} weeks`;
  return `Most in ${width}: ${view.most.toLocaleString('en-US')}`;
};

// What a longer window comes to: when it is full, and about how much more room it takes
// by then. Undefined where nothing is held yet to judge by.
export const growthOf = (
  { bytes, oldestAt }: Pick<Reach, 'bytes' | 'oldestAt'>,
  { active, days, now }: { active: number; days: number; now: number },
): { bytes: number; fullAt: number; wasPruned: boolean } | undefined => {
  if (oldestAt === null) {
    return undefined;
  }
  const oldest = Date.parse(oldestAt);
  const heldDays = Math.max(1, (now - oldest) / DAY_MS);
  return {
    bytes: Math.max(0, (bytes / heldDays) * (days - heldDays)),
    fullAt: Math.max(now, oldest + days * DAY_MS),
    // Nothing older was ever there where the history is shorter than its window.
    wasPruned: now - oldest >= active * DAY_MS - DAY_MS,
  };
};

// When the next prune is due, as the page last read it.
export const nextPruneAt = ({ hub, now, passes }: HubSettingsRead): number | undefined => {
  const prune = passes.find(({ pass }) => pass === 'prune');
  if (hub.silent || prune?.lastFinishedAt == null || prune.intervalMs === null || prune.running) {
    return undefined;
  }
  const due = Date.parse(prune.lastFinishedAt) + prune.intervalMs;
  return due > Date.parse(now) ? due : undefined;
};

// Why a window that is too short was refused, as the page says it: whose limit it is and
// how long would do. Undefined for another problem.
export const windowRefusal = (
  problems: readonly LimitProblem[],
): { leastDays: number; limit: string; minutes: number; system: string | null } | undefined =>
  problems
    .flatMap((each) => (each.kind === 'window' ? [each] : []))
    .toSorted((a, b) => b.leastDays - a.leastDays)[0];

const JUDGED: Record<string, string> = { cpu: 'CPU', memory: 'memory', process: 'a process' };
export const judgedBy = (limit: string) => JUDGED[limit.split('.')[0] ?? ''] ?? 'a Condition';

const SPANS = [
  [1440, 'day'],
  [60, 'hour'],
] as const;

// "4 days", "36 hours", or "90 minutes".
export const minutesSpan = (minutes: number): string => {
  const [size, unit] = SPANS.find(([each]) => minutes % each === 0) ?? [1, 'minute'];
  const n = minutes / size;
  return `${n.toLocaleString('en-US')} ${unit}${n === 1 ? '' : 's'}`;
};
