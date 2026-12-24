import type { ReactNode, RefObject } from 'react';

import { cn } from '../../lib/utils.ts';
import { Dialog, DialogBackdrop, DialogContent, DialogTitle } from '../ui/dialog.tsx';

type Focus = RefObject<HTMLElement | null>;

// One question or one editor over a page that stays still. Below 640 px it is a
// sheet as tall as its content. From there it is a small dialog in the middle, and
// from 1024 px one with `placement="side"`, an editor, is a panel on the right. The
// title and `foot`, which holds what decides, stay in view while the rest scrolls.
// Escape and a press outside call `onClose`, unless `isHeld`, while a change is out.
// `isKept` leaves out the press outside and the swipe, for a value that is shown once. Focus goes
// back to what opened it, or to the first of `returnTo` that is on the page. It starts on
// the dialog itself, or with `startsInField` in the first field, except by touch.
export function TaskDialog({
  children,
  foot,
  isHeld = false,
  isKept = false,
  isOpen,
  onClose,
  placement = 'center',
  returnTo,
  startsInField = false,
  title,
}: {
  children: ReactNode;
  foot: ReactNode;
  isHeld?: boolean;
  isKept?: boolean;
  isOpen: boolean;
  onClose: () => void;
  placement?: 'center' | 'side';
  returnTo?: readonly Focus[];
  startsInField?: boolean;
  title: ReactNode;
}) {
  return (
    <Dialog
      dismissible={!isHeld && !isKept}
      onDismissAttempt={({ reason }) => {
        if (isKept && !isHeld && reason === 'escape-key') {
          onClose();
        }
      }}
      onOpenChange={(next) => {
        if (!next) {
          onClose();
        }
      }}
      open={isOpen}
    >
      <DialogBackdrop className={cn(placement === 'side' && 'lg:bg-black/30')} />
      <DialogContent
        initialFocus={startsInField ? 'auto' : 'content'}
        placement={placement}
        {...(returnTo !== undefined && {
          finalFocus: () =>
            returnTo.find(({ current }) => current?.isConnected === true)?.current ?? null,
        })}
      >
        <header
          className={cn(
            'flex items-center px-4 pt-5 sm:px-5',
            placement === 'side' && 'min-h-14 border-b pb-3 sm:pt-3',
          )}
        >
          <DialogTitle className="min-w-0 wrap-anywhere">{title}</DialogTitle>
        </header>
        <div
          className={cn(
            'overflow-y-auto overscroll-contain px-4 pb-4 text-sm sm:px-5',
            placement === 'side' ? 'space-y-4 pt-4' : 'space-y-3 pt-2.5',
          )}
        >
          {children}
        </div>
        <footer
          className={cn(
            'px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-5',
            placement === 'side' && 'border-t',
          )}
        >
          {foot}
        </footer>
      </DialogContent>
    </Dialog>
  );
}

// The buttons at the foot: the way out first, then the one primary button, which
// fills the rest of a phone's width.
export function TaskButtons({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-stretch justify-end gap-2 *:last:min-w-0 *:last:py-2 *:last:wrap-anywhere max-sm:flex-nowrap max-sm:*:last:flex-1">
      {children}
    </div>
  );
}
