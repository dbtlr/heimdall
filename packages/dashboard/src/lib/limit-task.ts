import type { LimitKind } from '@heimdall/schema';

import { limitKey, restingText, scopeOfKey } from './limit-config.ts';
import type { LimitDraft, LimitsView, Scope } from './limit-config.ts';
import { taskStore } from './setting-drafts.ts';
import type { SettingRefusal } from './setting-refusal.ts';

// What this browser has started on each kind of Condition limit.

export type LimitRefusal =
  | SettingRefusal<LimitDraft['typed']>
  // Some text is not a number, so nothing was sent.
  | { kind: 'unreadable' };

export type LimitTask = {
  draft?: LimitDraft | undefined;
  isEditing: boolean;
  isPending: boolean;
  // The last change this browser made here, as the store's `version`.
  made?: { text: string; version: number } | undefined;
  // Systems opened by hand.
  opened: readonly string[];
  refusal?: LimitRefusal | undefined;
};

export const NO_TASK: LimitTask = { isEditing: false, isPending: false, opened: [] };

export const limitTasks = taskStore<LimitTask>();

export const updateTask = (kind: LimitKind, change: Partial<LimitTask>) =>
  limitTasks.set(kind, { ...(limitTasks.get(kind) ?? NO_TASK), ...change });

// Puts `texts` in the draft, by limit. Text that says what is stored leaves it,
// but not while a change is out that may be about to store something else.
export const typeLimits = (
  kind: LimitKind,
  view: LimitsView,
  texts: readonly { field: string; system: Scope; text: string }[],
) => {
  const task = limitTasks.get(kind) ?? NO_TASK;
  const typed = new Map(Object.entries(task.draft?.typed ?? {}));
  for (const { field, system, text } of texts) {
    const key = limitKey(system, field);
    if (text === restingText(view, system, field) && !task.isPending) {
      typed.delete(key);
    } else {
      typed.set(key, text);
    }
  }
  updateTask(kind, {
    draft:
      typed.size === 0
        ? undefined
        : {
            base: task.draft?.base ?? view.stored.own,
            typed: Object.fromEntries(typed),
          },
    made: undefined,
    refusal: undefined,
  });
};

// What is left of the draft once the Hub stores the texts in `sent`, as `view` has
// it: whatever was typed after they went out.
export const draftAfter = (
  kind: LimitKind,
  sent: LimitDraft['typed'],
  view: Pick<LimitsView, 'stored'>,
): LimitTask['draft'] => {
  const typed = Object.entries(limitTasks.get(kind)?.draft?.typed ?? {}).filter(([key, text]) => {
    const { field, system } = scopeOfKey(key);
    return text !== sent[key] && text !== restingText(view, system, field);
  });
  return typed.length === 0
    ? undefined
    : { base: view.stored.own, typed: Object.fromEntries(typed) };
};
