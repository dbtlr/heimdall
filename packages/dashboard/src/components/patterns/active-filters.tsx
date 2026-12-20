import type { RefObject } from 'react';

import { cn } from '../../lib/utils.ts';
import { BUTTON_LOOKS } from '../ui/button-look.ts';
import { FilterPillLabel } from './filter-pill.tsx';

export type FilterPill = { key: string; label: string; remove: () => void };

// Keyboard removal moves focus to the next filter or back to the previous one at the end.
// The last removal and Clear all return focus to the control in filterRef.
export function ActiveFilters({
  filterRef,
  onClear,
  pills,
}: {
  filterRef?: RefObject<HTMLElement | null> | undefined;
  onClear: () => void;
  pills: FilterPill[];
}) {
  if (pills.length === 0) {
    return null;
  }
  return (
    <div aria-label="Active filters" className="flex flex-wrap items-center pb-4" role="group">
      {pills.map(({ key, label, remove }, index) => (
        <button
          aria-label={`Remove ${label} filter`}
          className={cn(
            BUTTON_LOOKS.quiet,
            'group flex max-w-full items-center border-0 bg-transparent pr-2 pl-0 text-xs',
          )}
          key={key}
          onClick={({ currentTarget }) => {
            // Move focus before the router removes the button. A later refresh must leave it alone.
            if (currentTarget.matches(':focus')) {
              const neighbor =
                index + 1 < pills.length
                  ? currentTarget.nextElementSibling
                  : currentTarget.previousElementSibling;
              if (neighbor instanceof HTMLElement) {
                neighbor.focus();
              } else {
                filterRef?.current?.focus();
              }
            }
            remove();
          }}
          type="button"
        >
          <FilterPillLabel>{label}</FilterPillLabel>
        </button>
      ))}
      {pills.length > 1 && (
        <button
          className={BUTTON_LOOKS.text}
          onClick={({ currentTarget }) => {
            if (currentTarget.matches(':focus')) {
              filterRef?.current?.focus();
            }
            onClear();
          }}
          type="button"
        >
          Clear all
        </button>
      )}
    </div>
  );
}
