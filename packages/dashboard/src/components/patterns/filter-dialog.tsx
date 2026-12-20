import { SlidersHorizontal } from 'lucide-react';
import type { RefObject } from 'react';

import { BUTTON_LOOKS } from '../ui/button-look.ts';
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from '../ui/dialog.tsx';
import { Toggle, ToggleGroup } from '../ui/toggle.tsx';

export type FilterChoice = { count: number; label: string; value: string };
export type FilterGroup = {
  choices: FilterChoice[];
  key: string;
  selected: string[];
  title: string;
};
export type FilterNoun = { one: string; other: string };

export const nounFor = (noun: FilterNoun, count: number) => (count === 1 ? noun.one : noun.other);

// Filter and its dialog. The feature owns the draft: it resets the draft when
// the dialog opens, changes it as choices change, and commits it on Apply.
// Cancel, Escape, a press outside and a swipe down leave the URL alone.
export function FilterDialog({
  activeCount,
  filterRef,
  groups,
  noun,
  onApply,
  onClear,
  onGroupChange,
  onOpen,
  shown,
  title,
}: {
  activeCount: number;
  filterRef?: RefObject<HTMLButtonElement | null> | undefined;
  groups: FilterGroup[];
  noun: FilterNoun;
  onApply: () => void;
  onClear: () => void;
  onGroupChange: (group: string, values: string[]) => void;
  onOpen: () => void;
  shown: number;
  title: string;
}) {
  return (
    <Dialog
      onOpenChange={(open) => {
        if (open) {
          onOpen();
        }
      }}
    >
      <DialogTrigger
        ref={filterRef}
        aria-label={activeCount > 0 ? `Filter, ${String(activeCount)} active` : 'Filter'}
        className="inline-flex items-center gap-2 px-3"
      >
        <SlidersHorizontal aria-hidden="true" className="size-4" /> Filter
        {activeCount > 0 && (
          <span className="rounded-full border border-select px-1.5 text-xs font-semibold tabular-nums">
            {activeCount}
          </span>
        )}
      </DialogTrigger>
      <DialogBackdrop />
      <DialogContent>
        <header className="flex min-h-14 items-center border-b px-4">
          <DialogTitle>{title}</DialogTitle>
        </header>
        <div className="space-y-5 overflow-y-auto overscroll-contain px-4 py-4">
          {groups.map((group) => (
            <section key={group.key}>
              <h3
                aria-hidden="true"
                className="mb-1 text-[13px] font-semibold text-muted-foreground"
              >
                {group.title}
              </h3>
              <ToggleGroup
                label={group.title}
                onValueChange={(values) => onGroupChange(group.key, values)}
                value={group.selected}
              >
                {group.choices.map((choice) => (
                  <Toggle key={choice.value} value={choice.value}>
                    {choice.label}{' '}
                    <span className="font-normal text-muted-foreground tabular-nums">
                      {choice.count}
                    </span>
                  </Toggle>
                ))}
              </ToggleGroup>
            </section>
          ))}
        </div>
        <footer className="flex flex-wrap items-center justify-between gap-2 border-t px-4 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <button className={`-ml-2 ${BUTTON_LOOKS.text}`} onClick={onClear} type="button">
            Clear all
          </button>
          <div className="flex gap-2">
            <DialogClose>Cancel</DialogClose>
            <DialogClose action={onApply} look="primary" value="apply">
              Show {shown} {nounFor(noun, shown)}
            </DialogClose>
          </div>
        </footer>
      </DialogContent>
    </Dialog>
  );
}
