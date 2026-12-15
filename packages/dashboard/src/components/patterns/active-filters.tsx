import { cn } from '../../lib/utils.ts';
import { BUTTON_LOOKS } from '../ui/button-look.ts';
import { FilterPillLabel } from './filter-pill.tsx';

export type FilterPill = { key: string; label: string; remove: () => void };

// The filters in force, each removable on its own. Two or more add Clear all.
export function ActiveFilters({ onClear, pills }: { onClear: () => void; pills: FilterPill[] }) {
  if (pills.length === 0) {
    return null;
  }
  return (
    <div aria-label="Active filters" className="flex flex-wrap items-center pb-4" role="group">
      {pills.map(({ key, label, remove }) => (
        <button
          aria-label={`Remove ${label} filter`}
          className={cn(
            BUTTON_LOOKS.quiet,
            'group flex max-w-full items-center border-0 bg-transparent pr-2 pl-0 text-xs',
          )}
          key={key}
          onClick={remove}
          type="button"
        >
          <FilterPillLabel>{label}</FilterPillLabel>
        </button>
      ))}
      {pills.length > 1 && (
        <button className={BUTTON_LOOKS.text} onClick={onClear} type="button">
          Clear all
        </button>
      )}
    </div>
  );
}
