import {
  Toggle as SdkToggle,
  ToggleGroup as SdkToggleGroup,
  ToggleIcon,
} from '@ui-sdk/react/toggle';
import { Check } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';

import { cn } from '../../lib/utils.ts';

// Several independent choices, such as filter values, with one tab stop and
// arrow keys between them. The feature owns the pressed values.
export function ToggleGroup({
  className,
  label,
  ...props
}: Omit<ComponentProps<typeof SdkToggleGroup>, 'aria-label' | 'multiple'> & { label: string }) {
  return (
    <SdkToggleGroup
      aria-label={label}
      className={cn('flex flex-wrap', className)}
      multiple
      {...props}
    />
  );
}

// A chip: a 44 px target around a 26 px outline. Pressed, it shows a check,
// semibold ink and the selection edge, so it reads without color.
export function Toggle({
  children,
  className,
  ...props
}: Omit<ComponentProps<typeof SdkToggle>, 'children'> & { children: ReactNode }) {
  return (
    <SdkToggle
      className={cn(
        'group flex min-h-11 max-w-full items-center pr-2 text-xs text-foreground outline-none data-pressed:font-semibold',
        className,
      )}
      {...props}
    >
      <span className="flex min-h-[26px] max-w-full items-center gap-1 rounded-full border bg-secondary px-2.5 py-0.5 wrap-anywhere group-focus-visible:outline-2 group-focus-visible:outline-offset-1 group-focus-visible:outline-ring group-data-pressed:border-select">
        <ToggleIcon className="hidden group-data-pressed:inline">
          <Check className="size-3 text-select" strokeWidth={3} />
        </ToggleIcon>
        {children}
      </span>
    </SdkToggle>
  );
}
