import {
  Popover as SdkPopover,
  PopoverContent as SdkPopoverContent,
  PopoverTrigger as SdkPopoverTrigger,
} from '@ui-sdk/react/popover';
import type { ComponentProps } from 'react';

import { cn } from '../../lib/utils.ts';

// A small panel beside its trigger that leaves the page usable. Escape, a
// press outside and focus leaving close it, and focus returns to the trigger.
export function Popover(props: ComponentProps<typeof SdkPopover>) {
  return <SdkPopover {...props} />;
}

export function PopoverTrigger(props: ComponentProps<typeof SdkPopoverTrigger>) {
  return <SdkPopoverTrigger {...props} />;
}

// The panel on the page's own surface. It renders into <body> so a trigger in
// the plum header does not lend the panel the header's ink; keyboard order
// still follows the trigger.
export function PopoverContent({
  className,
  ...props
}: Omit<ComponentProps<typeof SdkPopoverContent>, 'container'>) {
  return (
    <SdkPopoverContent
      className={cn(
        'z-50 w-80 max-w-[calc(100vw-1rem)] overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-(--float-shadow) outline-none',
        className,
      )}
      container={typeof document === 'undefined' ? null : document.body}
      {...props}
    />
  );
}
