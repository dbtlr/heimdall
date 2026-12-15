import {
  SegmentedControl as SdkSegmentedControl,
  SegmentedControlItem as SdkSegmentedControlItem,
} from '@ui-sdk/react/segmented-control';
import type { ComponentProps, ReactNode } from 'react';

import { cn } from '../../lib/utils.ts';
import { SEGMENT, SEGMENT_SELECTION } from './segment-look.ts';

type RootProps = ComponentProps<typeof SdkSegmentedControl>;

// One exclusive choice, as a radio group with a single tab stop. Its name is
// the label; the feature owns the value.
export function SegmentedControl({
  className,
  label,
  ...props
}: Omit<RootProps, 'aria-label'> & { label: string }) {
  return (
    <SdkSegmentedControl
      aria-label={label}
      className={cn('inline-flex flex-wrap items-center', className)}
      {...props}
    />
  );
}

// One option, in the compact choice look (see segment-look.ts).
export function SegmentedControlItem({
  children,
  className,
  ...props
}: Omit<ComponentProps<typeof SdkSegmentedControlItem>, 'children'> & { children: ReactNode }) {
  return (
    <SdkSegmentedControlItem className={cn(SEGMENT, className)} {...props}>
      <span className={SEGMENT_SELECTION} data-selection>
        {children}
      </span>
    </SdkSegmentedControlItem>
  );
}
