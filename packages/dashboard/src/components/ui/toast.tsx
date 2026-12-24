import {
  Toast as SdkToast,
  ToastClose as SdkToastClose,
  ToastRegion as SdkToastRegion,
  ToastTitle as SdkToastTitle,
} from '@ui-sdk/react/toast';
import type { ComponentProps } from 'react';

import { cn } from '../../lib/utils.ts';

export { createToaster } from '@ui-sdk/react/toast';

// Where messages over the page show: at the bottom, above the phone's tab bar.
// Each keeps its own height, the newest at the foot. The region is a landmark, F6
// reaches it, and what it says is announced without taking focus.
export function ToastRegion({ className, ...props }: ComponentProps<typeof SdkToastRegion>) {
  return (
    <SdkToastRegion
      align="center"
      className={cn(
        'pointer-events-none fixed inset-x-0 top-auto translate-none bottom-[calc(var(--tab-space,0px)+0.875rem)] z-40 m-0 flex w-full flex-col-reverse items-center gap-2 border-0 bg-transparent px-3.5 lg:bottom-6',
        className,
      )}
      expanded
      side="bottom"
      {...props}
    />
  );
}

export function Toast({ className, ...props }: ComponentProps<typeof SdkToast>) {
  return (
    <SdkToast
      className={cn(
        'pointer-events-auto flex w-full max-w-[26rem] items-start gap-2.5 rounded-[10px] border border-dim bg-secondary px-4 py-3 text-sm text-foreground shadow-(--float-shadow) outline-none focus-visible:outline-2 focus-visible:outline-offset-2',
        'translate-x-(--toast-swipe-x) translate-y-(--toast-swipe-y) transition-[opacity,translate] duration-200 data-ending-style:opacity-0 data-starting-style:translate-y-2 data-starting-style:opacity-0 data-swiping:transition-none motion-reduce:transition-none lg:w-fit',
        className,
      )}
      {...props}
    />
  );
}

export function ToastTitle({ className, ...props }: ComponentProps<typeof SdkToastTitle>) {
  return <SdkToastTitle className={cn('min-w-0 flex-1 wrap-anywhere', className)} {...props} />;
}

export function ToastClose(props: ComponentProps<typeof SdkToastClose>) {
  return <SdkToastClose {...props} />;
}
