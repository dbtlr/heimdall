import {
  Dialog as SdkDialog,
  DialogBackdrop as SdkDialogBackdrop,
  DialogClose as SdkDialogClose,
  DialogContent as SdkDialogContent,
  DialogTitle as SdkDialogTitle,
  DialogTrigger as SdkDialogTrigger,
} from '@ui-sdk/react/dialog';
import type { ComponentProps } from 'react';

import { cn } from '../../lib/utils.ts';
import { BUTTON_LOOKS } from './button-look.ts';
import type { ButtonLook } from './button-look.ts';

// A modal task over the page. On a small touch screen it opens as a sheet
// from the bottom that a swipe dismisses; elsewhere it sits at the bottom of a
// narrow window and in the middle of a wide one. Escape and a press outside
// dismiss it, and focus returns to the trigger.
export function Dialog(props: ComponentProps<typeof SdkDialog>) {
  return <SdkDialog presentation="auto" {...props} />;
}

export function DialogTrigger({
  className,
  look = 'quiet',
  ...props
}: ComponentProps<typeof SdkDialogTrigger> & { look?: ButtonLook }) {
  return <SdkDialogTrigger className={cn(BUTTON_LOOKS[look], className)} {...props} />;
}

export function DialogBackdrop({ className, ...props }: ComponentProps<typeof SdkDialogBackdrop>) {
  return <SdkDialogBackdrop className={cn('fixed inset-0 bg-black/60', className)} {...props} />;
}

// The content's three rows: a header, a body that scrolls, and actions that
// stay in reach. Safe areas pad the sides and the bottom. A sheet has a handle at its
// top, which says that it can be swiped away. With `placement="side"`
// it is a panel down the right side from 1024 px. It renders into <body>, so a
// trigger in a part of the page that is hidden at this width still opens it.
export function DialogContent({
  className,
  placement = 'center',
  ...props
}: ComponentProps<typeof SdkDialogContent> & { placement?: 'center' | 'side' }) {
  return (
    <SdkDialogContent
      container={typeof document === 'undefined' ? null : document.body}
      className={cn(
        'grid max-h-[min(85dvh,var(--available-height,85dvh))] w-full grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden border bg-card p-0 pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] text-foreground shadow-[var(--float-shadow)] outline-none',
        'rounded-t-2xl data-[presentation=dialog]:fixed data-[presentation=dialog]:inset-x-0 data-[presentation=dialog]:top-auto data-[presentation=dialog]:bottom-0 data-[presentation=dialog]:m-0',
        "data-[presentation=sheet]:before:absolute data-[presentation=sheet]:before:top-[7px] data-[presentation=sheet]:before:left-1/2 data-[presentation=sheet]:before:h-1 data-[presentation=sheet]:before:w-9 data-[presentation=sheet]:before:-translate-x-1/2 data-[presentation=sheet]:before:rounded-full data-[presentation=sheet]:before:bg-dim data-[presentation=sheet]:before:content-['']",
        'sm:data-[presentation=dialog]:inset-0 sm:data-[presentation=dialog]:m-auto sm:data-[presentation=dialog]:h-fit sm:data-[presentation=dialog]:max-w-[27.5rem] sm:data-[presentation=dialog]:rounded-2xl',
        placement === 'side' &&
          'sm:data-[presentation=dialog]:max-w-[35rem] lg:data-[presentation=dialog]:inset-y-0 lg:data-[presentation=dialog]:right-0 lg:data-[presentation=dialog]:left-auto lg:data-[presentation=dialog]:m-0 lg:data-[presentation=dialog]:h-dvh lg:data-[presentation=dialog]:max-h-none lg:data-[presentation=dialog]:max-w-[27.5rem] lg:data-[presentation=dialog]:rounded-none lg:data-[presentation=dialog]:border-y-0 lg:data-[presentation=dialog]:border-r-0',
        className,
      )}
      {...props}
    />
  );
}

export function DialogTitle({ className, ...props }: ComponentProps<typeof SdkDialogTitle>) {
  return <SdkDialogTitle className={cn('text-base font-semibold', className)} {...props} />;
}

export function DialogClose({
  className,
  look = 'quiet',
  ...props
}: ComponentProps<typeof SdkDialogClose> & { look?: ButtonLook }) {
  return <SdkDialogClose className={cn(BUTTON_LOOKS[look], className)} {...props} />;
}
