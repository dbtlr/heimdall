import { inFieldOrder, limitKey, scopeOfKey, valueIn } from '../lib/limit-config.ts';
import type { LimitsView, Scope } from '../lib/limit-config.ts';
import { limitText } from '../lib/limit-kinds.ts';
import type { LimitKindSpec } from '../lib/limit-kinds.ts';
import {
  capitalized,
  lockedHeadline,
  movedText,
  refusalExplanation,
  refusalHeadline,
  refusalMarks,
  setterName,
} from '../lib/limit-words.ts';
import { listNames } from '../lib/phrase.ts';
import type { Drafting } from '../lib/use-limit-draft.ts';
import { DateTime } from './date-time.tsx';
import type { Outcome } from './patterns/outcome-line.tsx';
import { pendingOutcome, refusedOutcome } from './patterns/setting-outcome.tsx';

// What an inspector of Condition limits says of a change: refused, overtaken or
// waiting for the Hub.

// The stored limits of `kind` that the Hub does not use yet, by key.
export const pendingKeys = (kind: LimitKindSpec, view: LimitsView): string[] =>
  view.limits.version.state === 'pending'
    ? inFieldOrder(
        [...new Set([...view.active.own.keys(), ...view.stored.own.keys()])]
          .filter((key) => view.active.own.get(key) !== view.stored.own.get(key))
          .map(scopeOfKey)
          .filter(({ field }) => field.startsWith(`${kind.key}.`)),
      ).map(({ field, system }) => limitKey(system, field))
    : [];

export const pendingLimits = (
  kind: LimitKindSpec,
  view: LimitsView,
  now: number,
): Outcome | undefined => {
  const keys = pendingKeys(kind, view);
  if (keys.length === 0) {
    return undefined;
  }
  const { problem, storedVersion } = view.limits.version;
  const times = keys.flatMap((key) => {
    const { field, system } = scopeOfKey(key);
    const { setAt } =
      view.storedOf.get(key) ??
      view.cleared.find((each) => each.field === field && each.system === system) ??
      {};
    return setAt === undefined ? [] : [Date.parse(setAt)];
  });
  const values = keys.map((key) => {
    const { field, system } = scopeOfKey(key);
    return limitText(field, valueIn(view.active, system, field));
  });
  const named = values.length > 3 ? '' : `, ${listNames(values)}`;
  return pendingOutcome({
    inUse: `the Hub judges by the active ${values.length === 1 ? 'value' : 'values'}${named}`,
    now,
    problem: problem?.version === storedVersion ? problem?.reason : undefined,
    since: times.length === 0 ? undefined : Math.max(...times),
  });
};

// Who changed these limits after the draft began, and when.
function Overtaken({
  drafting: { changes, view },
  now,
  version,
}: {
  drafting: Drafting;
  now: number;
  version: number;
}) {
  const [first] = changes;
  if (view.version < version) {
    return 'The limits changed after this page read them, and it has not read them again yet.';
  }
  if (first === undefined) {
    return 'Other limits changed after this page read them. These did not, so you can apply again.';
  }
  return (
    <>
      {capitalized(setterName(first.by) ?? 'somebody else')} changed these limits
      {first.at !== undefined && (
        <>
          {' at '}
          <DateTime at={Date.parse(first.at)} format="when" now={now} />
        </>
      )}
      , after this page read them.
    </>
  );
}

export const refusedLimits = (drafting: Drafting, now: number): Outcome | undefined => {
  const { refusal } = drafting.task;
  if (refusal === undefined) {
    return undefined;
  }
  switch (refusal.kind) {
    case 'invalid': {
      return refusedOutcome(refusalHeadline(refusal.problems, drafting.next));
    }
    case 'locked': {
      return refusedOutcome(lockedHeadline(refusal.locked));
    }
    case 'unreadable': {
      return refusedOutcome('A field holds something other than a number.');
    }
    case 'stale': {
      return refusedOutcome(<Overtaken drafting={drafting} now={now} version={refusal.version} />);
    }
    case 'lost': {
      return { kind: 'unknown', text: refusal.error };
    }
    default: {
      return refusedOutcome(refusal.error);
    }
  }
};

// Above the fields: what would work instead of what was refused, or what somebody
// else changed under the draft.
export function RefusalText({ drafting }: { drafting: Drafting }) {
  const { changes, kind, next, task, view } = drafting;
  const texts: string[] = [];
  if (task.refusal?.kind === 'invalid') {
    texts.push(refusalExplanation(kind.key, task.refusal.problems, { config: next, view }));
  } else if (task.refusal?.kind === 'locked') {
    texts.push(
      'Nothing in this change took effect, and your draft is kept. Take the managed limit out of it, or release it under Managed settings.',
    );
  }
  // Said beside any refusal: the next attempt goes out on what the page shows.
  if (changes.length > 0) {
    const value = changes.length === 1 ? 'value' : 'values';
    const again = task.refusal?.kind === 'stale' ? ' again' : '';
    texts.push(
      `${movedText(kind, changes, view.stored)} Your draft is kept. Check it against the new ${value}, then apply it${again}.`,
    );
  }
  return texts.map((text) => (
    <p className="text-muted-foreground" key={text}>
      {text}
    </p>
  ));
}

// The words under each field that the last attempt was refused for, by limit.
export const refusedFields = (
  { drafted, next, task, unreadable }: Drafting,
  isShown: (system: Scope) => boolean,
): ReadonlyMap<string, string> => {
  const { refusal } = task;
  if (refusal?.kind === 'unreadable') {
    return new Map(unreadable.map((key) => [key, 'Give a number.']));
  }
  if (refusal?.kind === 'locked') {
    return new Map(
      refusal.locked
        .map(({ field, manager, system }) => [limitKey(system, field), manager] as const)
        .filter(([key]) => drafted.has(key))
        .map(([key, manager]) => [key, `Managed by ${manager}`]),
    );
  }
  return refusal?.kind === 'invalid'
    ? refusalMarks(refusal.problems, next, isShown)
    : new Map<string, string>();
};
