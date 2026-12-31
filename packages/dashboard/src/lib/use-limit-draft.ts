import { useMemo } from 'react';

import { useOperator } from '../components/operator.tsx';
import {
  changesSince,
  draftEdits,
  limitConflicts,
  limitKey,
  scopeOfKey,
  withEdits,
} from './limit-config.ts';
import type {
  GapProblem,
  LimitChange,
  LimitConfig,
  LimitEdit,
  LimitsView,
} from './limit-config.ts';
import type { LimitKindSpec } from './limit-kinds.ts';
import { limitTasks, NO_TASK } from './limit-task.ts';
import type { LimitTask } from './limit-task.ts';
import { controlState } from './operator.ts';
import { useHeld } from './use-held.ts';

export const CHANGE_LIMITS = 'change_condition_limits';

// What a draft of one kind comes to against the page as last read.
export type Drafting = {
  // What somebody else changed since the draft began. None while this draft is out, when
  // the page can already show what it stored.
  changes: readonly LimitChange[];
  conflicts: readonly GapProblem[];
  // Every limit whose text differs from what is stored, by key.
  drafted: ReadonlySet<string>;
  edits: readonly LimitEdit[];
  isFleetDrafted: boolean;
  kind: LimitKindSpec;
  // The limits as the draft would leave them.
  next: LimitConfig;
  task: LimitTask;
  typed: Readonly<Record<string, string>>;
  // The limits whose text is not a number.
  unreadable: readonly string[];
  view: LimitsView;
};

const draftingOf = (kind: LimitKindSpec, view: LimitsView, task: LimitTask): Drafting => {
  const typed = task.draft?.typed ?? {};
  const { edits, unreadable } = draftEdits(view, typed);
  const next = withEdits(view.stored, edits);
  const drafted = new Set([
    ...edits.map(({ field, system }) => limitKey(system, field)),
    ...unreadable,
  ]);
  return {
    changes:
      task.draft === undefined || task.isPending
        ? []
        : changesSince(kind.key, view, task.draft.base),
    conflicts: edits.length === 0 ? [] : limitConflicts(kind.key, next),
    drafted,
    edits,
    isFleetDrafted: [...drafted].some((key) => scopeOfKey(key).system === null),
    kind,
    next,
    task,
    typed,
    unreadable,
    view,
  };
};

export const useLimitDraft = (kind: LimitKindSpec, view: LimitsView): Drafting => {
  const task = limitTasks.useTasks().get(kind.key) ?? NO_TASK;
  return useMemo(() => draftingOf(kind, view, task), [kind, task, view]);
};

// How many limits of `kind` this browser has drafted and can still apply, as the page
// says it: an open editor counts its own.
export const useDraftCount = (kind: LimitKindSpec, view: LimitsView): number => {
  const { access } = useOperator();
  const { drafted, task } = useLimitDraft(kind, view);
  const count = controlState(access, CHANGE_LIMITS) === 'hidden' ? 0 : drafted.size;
  return useHeld(count, task.isEditing);
};
