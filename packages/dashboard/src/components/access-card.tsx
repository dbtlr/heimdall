import { useState } from 'react';
import type { ReactNode, RefObject } from 'react';

import { ACCESS_SECTIONS } from '../lib/access.ts';
import type { AccessSection } from '../lib/access.ts';
import { cn } from '../lib/utils.ts';
import { useConfirmation } from './patterns/confirmation.tsx';
import { BUTTON_LOOKS } from './ui/button-look.ts';

// A row's own command, narrower than one that stands alone.
export const ROW_BUTTON = cn(BUTTON_LOOKS.quiet, 'px-3');

// A dialog about one row, held above the rows: a change can take its row off the page
// while the dialog still has something to say. `opening` tells one opening from the
// next, for a form that starts afresh.
export const useRowTask = <T,>() => {
  const asked = useConfirmation();
  const [{ opening, subject }, setTask] = useState<{ opening: number; subject?: T }>({
    opening: 0,
  });
  return {
    asked,
    open: (next: T, button: HTMLButtonElement) => {
      asked.trigger.ref.current = button;
      setTask({ opening: opening + 1, subject: next });
      asked.open();
    },
    opening,
    subject,
  };
};

export type RowTask<T> = ReturnType<typeof useRowTask<T>>;

// The first of `places` that this width shows, to take the focus of a removed button.
export const firstShown = (
  ...places: readonly RefObject<HTMLElement | null>[]
): RefObject<HTMLElement | null> => ({
  get current() {
    return places.find(({ current }) => current?.checkVisibility() === true)?.current ?? null;
  },
});

// One section of Access: its heading, which takes focus after a change removes
// what held it, and what it offers.
export function AccessCard({
  aside,
  children,
  className,
  heading,
  section,
}: {
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
  heading?: RefObject<HTMLHeadingElement | null>;
  section: AccessSection;
}) {
  return (
    <section
      aria-labelledby={`access-${section}`}
      className={cn('scroll-mt-4 overflow-hidden rounded-xl border card-surface', className)}
      id={section}
    >
      <header className="flex min-h-[68px] flex-wrap items-center justify-between gap-x-3 px-4 py-3">
        <h2
          className="rounded-sm text-base font-semibold focus-visible:outline-2 focus-visible:outline-offset-4"
          id={`access-${section}`}
          ref={heading}
          tabIndex={-1}
        >
          {ACCESS_SECTIONS.find(({ key }) => key === section)?.label}
        </h2>
        {aside}
      </header>
      {children}
    </section>
  );
}
