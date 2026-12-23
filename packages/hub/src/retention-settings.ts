import { BUILTIN_RETENTION, RETENTION_FIELDS, retentionValueProblem } from '@heimdall/schema';
import type {
  ChangeRetentionInput,
  ConfigurationDocument,
  LimitProblem,
  RetentionField,
  RetentionWindows,
} from '@heimdall/schema';
import type { SQL } from 'bun';

import type { DocumentParts } from './document-plan.ts';
import { InvalidSettingsError } from './invalid-settings.ts';
import type { SettingEdit, SettingsArea } from './stored-settings.ts';
import { explainWindows } from './window-rule.ts';

// How long the Hub keeps raw Vitals and their rollups, as Hub settings, both for the
// whole fleet (docs/architecture.md, "Shorten a retention window").

const WINDOW_NAMES: Record<RetentionField, string> = {
  rawVitalsDays: 'The raw Vitals window',
  rollupDays: 'The five-minute rollup window',
};

export const isRetentionField = (field: string): field is RetentionField =>
  RETENTION_FIELDS.some((each) => each === field);

const nameOf = (field: string) => (isRetentionField(field) ? WINDOW_NAMES[field] : field);

const explain = (problems: readonly LimitProblem[]): string =>
  [
    explainWindows(problems),
    ...problems.map((each) =>
      each.kind === 'value' ? `${nameOf(each.field)}: ${each.message}` : undefined,
    ),
  ]
    .filter((sentence) => sentence !== undefined)
    .join(' ');

// The windows that `settings` come to, the built-in one where nothing is stored. The
// two ranges meet, so rollups are never kept for less time than raw Vitals.
const read = (settings: readonly SettingEdit[]): RetentionWindows => {
  const windows = { ...BUILTIN_RETENTION };
  const problems = settings.flatMap(({ field, system, value }): LimitProblem[] => {
    if (system !== null || !isRetentionField(field)) {
      const message = 'The retention windows hold a setting this Hub does not know.';
      return [{ field, kind: 'value', message, system }];
    }
    const problem = value === null ? undefined : retentionValueProblem(field, value);
    if (problem === undefined && typeof value === 'number') {
      windows[field] = value;
    }
    return problem === undefined ? [] : [problem];
  });
  if (problems.length > 0) {
    throw new InvalidSettingsError(explain(problems), problems);
  }
  return windows;
};

// The windows as stored, before the Hub has loaded them, or the built-in ones.
export const storedWindows = async (sql: SQL): Promise<RetentionWindows> => {
  const rows: SettingEdit[] = await sql`
    SELECT field, NULL AS system, value FROM hub_settings WHERE area = 'retention' AND system = ''`;
  return read(rows);
};

const daysOf = (field: RetentionField, value: unknown) =>
  typeof value === 'number' ? value : BUILTIN_RETENTION[field];

// The windows that `edits` make shorter than they are stored, or than the built-in
// ones where none is.
export const shortenedWindows = (
  edits: readonly SettingEdit[],
  stored: readonly SettingEdit[],
): RetentionField[] => {
  const held = new Map(stored.map(({ field, value }) => [field, value]));
  return edits.flatMap(({ field, value }) =>
    isRetentionField(field) && daysOf(field, value) < daysOf(field, held.get(field)) ? [field] : [],
  );
};

export const retentionEdits = (edits: ChangeRetentionInput['edits']): SettingEdit[] =>
  edits.map(({ field, value }) => ({ field, system: null, value }));

const documentEdits = (
  part: Partial<Record<RetentionField, number | undefined>> = {},
): SettingEdit[] =>
  RETENTION_FIELDS.flatMap((field) => {
    const value = part[field];
    return value === undefined ? [] : [{ field, system: null, value }];
  });

// The windows each part of a configuration document names.
export const documentRetention = ({ initial, managed }: ConfigurationDocument): DocumentParts => ({
  initial: documentEdits(initial?.retention),
  managed: documentEdits(managed?.retention),
});

export const RETENTION_AREA: SettingsArea<RetentionWindows> = {
  explain,
  // Readers of Vitals go by the windows in use.
  inspect: async (windows) => ({ inUse: windows, warning: null }),
  // A Hub that cannot load any windows prunes no Vitals, so it guesses none.
  lastUsed: async () => undefined,
  lockName: ({ field }) => nameOf(field),
  name: 'retention',
  read,
  shortened: shortenedWindows,
  // They never had startup inputs.
  startup: () => [],
  title: 'retention windows',
};
