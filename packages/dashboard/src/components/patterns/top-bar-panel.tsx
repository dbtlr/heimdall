import type { ReactNode } from 'react';

import { cn } from '../../lib/utils.ts';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover.tsx';

// An icon-only button in the top bar that opens a panel of settings and links
// beside it, leaving the page usable. Escape, a press outside and focus
// leaving close the panel, and focus returns to the trigger. `current` marks
// the trigger, for sight and for assistive technology, while the open page is
// one the panel leads to. The feature owns `open` and closes the panel when a
// link in it is followed.
export function TopBarPanel({
  children,
  className,
  current,
  icon,
  label,
  onOpenChange,
  open,
}: {
  children: ReactNode;
  className?: string;
  current: boolean;
  icon: ReactNode;
  label: string;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  return (
    <Popover onOpenChange={onOpenChange} open={open}>
      <PopoverTrigger
        aria-current={current ? 'page' : undefined}
        aria-label={label}
        className={cn('group flex size-11 items-center justify-center outline-none', className)}
        data-current={current ? '' : undefined}
      >
        <span className="flex size-9 items-center justify-center rounded-lg text-muted-foreground group-hover:text-foreground group-focus-visible:outline-2 group-focus-visible:outline-ring group-data-current:bg-secondary group-data-current:text-foreground group-data-current:inset-ring-1 group-data-current:inset-ring-bar-wordmark/16 group-data-open:bg-secondary group-data-open:text-foreground">
          {icon}
        </span>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={6}>
        {children}
      </PopoverContent>
    </Popover>
  );
}
