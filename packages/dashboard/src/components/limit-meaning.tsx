import type { ReactNode } from 'react';

import { limitKey, ownValue, valueIn } from '../lib/limit-config.ts';
import type { GapProblem, LimitConfig, Scope } from '../lib/limit-config.ts';
import { limitText } from '../lib/limit-kinds.ts';
import type { LimitKindSpec } from '../lib/limit-kinds.ts';
import { capitalized, conflictText } from '../lib/limit-words.ts';
import { cn } from '../lib/utils.ts';
import { StatusLabel } from './patterns/status-label.tsx';

const TITLES: Partial<Record<LimitKindSpec['key'], string>> = {
  cpu: 'What these limits mean',
  memory: 'What this limit means',
  process: 'What these limits mean',
  updates: 'What these ages mean',
};

const ASIDES: Partial<Record<LimitKindSpec['key'], string>> = {
  cpu: 'Busy minutes add up. They need not be in one stretch.',
  memory: 'Busy minutes add up. They need not be in one stretch. Linux Systems only.',
  process: 'Busy minutes add up. They need not be in one stretch.',
  updates: 'Until then each is a note. Neither reaches alert.',
};

type Level = {
  config: LimitConfig;
  drafted: ReadonlySet<string>;
  kind: LimitKindSpec;
  system: Scope;
};

// A value inside a sentence, with the dashed line of a draft.
function Value({
  children,
  field,
  level: { config, drafted, system },
}: {
  children: ReactNode;
  field: string;
  level: Level;
}) {
  const isDraft =
    drafted.has(limitKey(system, field)) ||
    // An inherited value follows a draft of the fleet default. A System's own does not.
    (system !== null &&
      ownValue(config, system, field) === undefined &&
      drafted.has(limitKey(null, field)));
  return (
    <b className={cn('font-semibold', isDraft && 'border-b border-dashed border-foreground')}>
      {children}
      {isDraft && <span className="sr-only"> (not applied)</span>}
    </b>
  );
}

const SUBJECTS: Partial<Record<LimitKindSpec['key'], readonly [first: string, then: string]>> = {
  cpu: ['the CPU is above', 'it is above'],
  memory: ['memory is above', 'it is above'],
  process: ['one process uses more than', 'it uses more than'],
};

function TimedSentences({ level }: { level: Level }) {
  const { config, kind, system } = level;
  const shared = kind.fields.find(({ unit }) => unit !== 'minutes');
  const levels = (['note', 'warning'] as const).filter((each) =>
    kind.fields.some((spec) => spec.level === each),
  );
  const subject = SUBJECTS[kind.key];
  if (shared === undefined || subject === undefined) {
    return null;
  }
  return levels.map((each, i) => {
    const minutes = `${kind.key}.${each}Minutes`;
    const window = `${kind.key}.${each}WindowMinutes`;
    return (
      <p key={each}>
        {each === 'note' ? 'Note' : 'Warning'} when {subject[i === 0 ? 0 : 1]}{' '}
        <Value field={shared.field} level={level}>
          {limitText(shared.field, valueIn(config, system, shared.field))}
        </Value>{' '}
        for{' '}
        <Value field={minutes} level={level}>
          {String(valueIn(config, system, minutes))}
        </Value>{' '}
        of any{' '}
        <Value field={window} level={level}>
          {String(valueIn(config, system, window))}
        </Value>{' '}
        minutes.
      </p>
    );
  });
}

function UpdateSentences({ level }: { level: Level }) {
  const { config, system } = level;
  return (
    [
      ['updates.rebootWarningDays', 'A required reboot'],
      ['updates.securityWarningDays', 'A confirmed security update'],
    ] as const
  ).map(([field, subject]) => (
    <p key={field}>
      {subject} becomes a warning after more than{' '}
      <Value field={field} level={level}>
        {limitText(field, valueIn(config, system, field))}
      </Value>
      .
    </p>
  ));
}

// What the limits of a kind without a ladder come to, as sentences, for each level
// in `systems`, with the draft's values marked and its conflicts named.
export function LimitMeaning({
  config,
  conflicts,
  drafted,
  kind,
  systems,
}: {
  config: LimitConfig;
  conflicts: readonly GapProblem[];
  drafted: ReadonlySet<string>;
  kind: LimitKindSpec;
  systems: readonly Scope[];
}) {
  return (
    <div className="space-y-2.5">
      <h3 className="font-semibold">{TITLES[kind.key]}</h3>
      {systems.map((system) => {
        const level = { config, drafted, kind, system };
        return (
          <div className="space-y-1" key={system ?? ''}>
            {systems.length > 1 && (
              <h4 className="text-xs font-semibold wrap-anywhere">{system ?? 'Fleet default'}</h4>
            )}
            {kind.key === 'updates' ? (
              <UpdateSentences level={level} />
            ) : (
              <TimedSentences level={level} />
            )}
            {conflicts
              .filter((conflict) => conflict.system === system)
              .map((conflict) => (
                <p key={`${conflict.lower.field} ${conflict.upper.field}`}>
                  <StatusLabel mark="warning">{capitalized(conflictText(conflict))}</StatusLabel>
                </p>
              ))}
          </div>
        );
      })}
      <p className="text-muted-foreground">{ASIDES[kind.key]}</p>
    </div>
  );
}

// What the clock's ladder leaves to words: where each level is left again.
export function ClockMeaning({ config, system }: { config: LimitConfig; system: Scope }) {
  const margin = valueIn(config, system, 'clock.hysteresis');
  const below = (level: string) =>
    limitText('clock.alert', Math.max(0, valueIn(config, system, `clock.${level}`) - margin));
  return (
    <>
      <p>
        Going down, a note clears below {below('note')}, a warning steps down below{' '}
        {below('warning')}, and an alert below {below('alert')}.
      </p>
      <p className="text-muted-foreground">
        The offset counts the same whether a System is ahead or behind.
      </p>
    </>
  );
}
