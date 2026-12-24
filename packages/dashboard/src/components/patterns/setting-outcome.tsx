import type { ReactNode } from 'react';

import { cn } from '../../lib/utils.ts';
import { DateTime, InZone } from '../date-time.tsx';
import type { Outcome } from './outcome-line.tsx';

// What an outcome line says of a change to a Hub setting that is not in use: that the
// running Hub has not recorded it yet, or that it was refused.

const PendingSince = ({ at, now }: { at: number | undefined; now: number }) => (
  <b className="font-semibold">
    Pending
    {at !== undefined && (
      <InZone>
        {() => (
          <>
            {' '}
            since <DateTime at={at} format="when" now={now} />
          </>
        )}
      </InZone>
    )}
    .
  </b>
);

// A stored change the running Hub has not recorded. `inUse` says what the Hub
// goes by until then, as in "the Hub judges by the active values". `problem` is
// why the Hub could not load it.
export const pendingOutcome = ({
  inUse,
  now,
  problem,
  since,
}: {
  inUse: string;
  now: number;
  problem: string | undefined;
  since: number | undefined;
}): Outcome =>
  problem === undefined
    ? {
        detail: `Until it does, ${inUse}. This line changes when the Hub answers.`,
        kind: 'working',
        text: (
          <span>
            <PendingSince at={since} now={now} /> The Hub has not confirmed this change.
          </span>
        ),
      }
    : {
        detail: `Until it can, ${inUse}. Change it again to replace what it could not load.`,
        kind: 'failed',
        text: (
          <>
            <PendingSince at={since} now={now} /> The Hub could not load this change: {problem}
          </>
        ),
      };

// What somebody else changed under an open draft: who, when, from what, and that the
// draft is kept. Keep it rendered while the form is open, with no `children` until
// then: a screen reader hears only what changes inside it. Empty, it takes no room.
export const DraftNotice = ({
  children,
  className,
}: {
  children?: ReactNode;
  className?: string;
}) => (
  <p className={cn('empty:m-0', className)} role="status">
    {children}
  </p>
);

// Why the Hub did not make a change, or may have. `text` follows "Not applied."
export const refusedOutcome = (text: ReactNode): Outcome => ({
  kind: 'failed',
  text: (
    <>
      <b className="font-semibold">Not applied.</b> <span className="text-foreground">{text}</span>
    </>
  ),
});
