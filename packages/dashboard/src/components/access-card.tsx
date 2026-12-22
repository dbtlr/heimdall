import type { ReactNode, RefObject } from 'react';

import { ACCESS_SECTIONS } from '../lib/access.ts';
import type { AccessSection } from '../lib/access.ts';
import type { Sent } from '../lib/operator.ts';
import { cn } from '../lib/utils.ts';
import { OutcomeLine } from './patterns/outcome-line.tsx';
import type { Outcome } from './patterns/outcome-line.tsx';
import { BUTTON_LOOKS } from './ui/button-look.ts';

// A row's own command, narrower than one that stands alone.
export const ROW_BUTTON = cn(BUTTON_LOOKS.quiet, 'px-3');

// Ends a question about something that leaves the page with its answer. What
// came of it goes to `say`, for a line that stays: `done`, or that `lost` may be
// true when the Hub did not answer. Only a refusal stays in the question.
export const settleWith = (
  sent: Sent<unknown>,
  { done, lost, say }: { done: string; lost: string; say: (outcome: Outcome) => void },
): Sent<unknown> => {
  if (sent.kind === 'refused') {
    return sent;
  }
  say(
    sent.kind === 'done'
      ? { kind: 'done', text: done }
      : {
          detail: 'Check what the page shows now before you try again.',
          kind: 'unknown',
          text: `The Hub did not answer, so ${lost}.`,
        },
  );
  return { answer: undefined, kind: 'done' };
};

// One section of Access: its heading, which takes focus after a change removes
// what held it, what it offers, and the line that says what came of a change.
export function AccessCard({
  aside,
  children,
  className,
  heading,
  outcome,
  section,
}: {
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
  heading?: RefObject<HTMLHeadingElement | null>;
  outcome?: Outcome | undefined;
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
      <OutcomeLine className="px-4 not-empty:pb-3" keepsFocus outcome={outcome} />
      {children}
    </section>
  );
}
