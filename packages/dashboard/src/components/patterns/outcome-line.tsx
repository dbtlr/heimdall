import { LoaderCircle } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';

import type { Sent } from '../../lib/operator.ts';
import { cn } from '../../lib/utils.ts';
import { StatusLabel } from './status-label.tsx';

// What a command is doing or came to. `failed` changed nothing. `unknown` may
// have, so `text` or `detail` says what to check.
export type Outcome = {
  detail?: ReactNode;
  kind: 'done' | 'failed' | 'unknown' | 'working';
  text: ReactNode;
};

// The outcome of a change that was not made, or may not have been; undefined
// for one the Hub made, whose words are the feature's.
export const outcomeOf = (sent: Sent<unknown>): Outcome | undefined =>
  sent.kind === 'done'
    ? undefined
    : { kind: sent.kind === 'refused' ? 'failed' : 'unknown', text: sent.error };

export function OutcomeText({ kind, text }: Outcome) {
  switch (kind) {
    case 'done': {
      return <span>{text}</span>;
    }
    case 'working': {
      return (
        <span className="inline-flex items-center gap-1.5">
          <LoaderCircle
            aria-hidden="true"
            className="size-3.5 flex-none animate-spin text-muted-foreground motion-reduce:animate-none"
          />
          {text}
        </span>
      );
    }
    default: {
      return <StatusLabel mark={kind === 'failed' ? 'warning' : 'unknown'}>{text}</StatusLabel>;
    }
  }
}

// The line beside a command that says what came of it. Keep it rendered, with
// no outcome, before the command runs: a screen reader hears only what changes
// inside it. `reserve` holds two lines open, so the button below stays put.
// With `keepsFocus`, an outcome that took the pressed button off the page takes
// the focus it held.
export function OutcomeLine({
  className,
  keepsFocus = false,
  outcome,
  reserve = false,
}: {
  className?: string;
  keepsFocus?: boolean;
  outcome: Outcome | undefined;
  reserve?: boolean;
}) {
  const line = useRef<HTMLDivElement>(null);
  const takesFocus = keepsFocus && (outcome?.kind === 'failed' || outcome?.kind === 'unknown');
  useEffect(() => {
    if (takesFocus && document.activeElement === document.body) {
      line.current?.focus();
    }
  }, [takesFocus]);
  return (
    <div
      className={cn(
        'text-[13px]',
        keepsFocus && 'rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2',
        reserve && 'min-h-10',
        className,
      )}
      ref={line}
      role="status"
      tabIndex={keepsFocus ? -1 : undefined}
    >
      {outcome !== undefined && (
        <>
          <OutcomeText {...outcome} />
          {outcome.detail !== undefined && (
            <span className="block text-muted-foreground">{outcome.detail}</span>
          )}
        </>
      )}
    </div>
  );
}
