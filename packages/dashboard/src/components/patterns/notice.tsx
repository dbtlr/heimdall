import { CircleCheck } from 'lucide-react';
import { useEffect } from 'react';

import { BUTTON_LOOKS } from '../ui/button-look.ts';
import { createToaster, Toast, ToastClose, ToastRegion, ToastTitle } from '../ui/toast.tsx';
import { OutcomeText } from './outcome-line.tsx';
import type { Outcome } from './outcome-line.tsx';

const LEAVES_AFTER_MS = 6000;

const toaster = createToaster();

const needsAction = ({ detail, kind }: Outcome) => detail !== undefined || kind !== 'done';

// Says over the page what came of a change, from anywhere. One that only confirms
// it leaves by itself. One with a `detail`, which is what to do next, and one that
// failed or may have, stay until they are dismissed. A later one `about` the same
// subject takes its place. The page itself must show what holds now.
export const notify = (
  outcome: Outcome,
  { about, leavesAfterMs = LEAVES_AFTER_MS }: { about?: string; leavesAfterMs?: number } = {},
) => {
  toaster({
    data: outcome,
    duration: needsAction(outcome) ? Number.POSITIVE_INFINITY : leavesAfterMs,
    ...(about !== undefined && { id: about }),
    priority: outcome.kind === 'done' ? 'polite' : 'assertive',
  });
};

const isOutcome = (data: unknown): data is Outcome =>
  typeof data === 'object' && data !== null && 'kind' in data && 'text' in data;

// The one place notices show, in the page's layout. Those still waiting leave with it.
export function NoticeRegion() {
  useEffect(
    () => () => {
      toaster.dismiss();
    },
    [],
  );
  return (
    <ToastRegion toaster={toaster}>
      {({ data }) =>
        isOutcome(data) && (
          <Toast>
            {data.kind === 'done' && (
              <CircleCheck
                aria-hidden="true"
                className="mt-px size-[18px] flex-none text-status-good"
              />
            )}
            <ToastTitle>
              <OutcomeText {...data} />
              {data.detail !== undefined && (
                <span className="mt-1 block text-[13px] text-muted-foreground">{data.detail}</span>
              )}
            </ToastTitle>
            {needsAction(data) && (
              <ToastClose className={`${BUTTON_LOOKS.text} -my-3 -mr-2 flex-none underline`}>
                Dismiss
              </ToastClose>
            )}
          </Toast>
        )
      }
    </ToastRegion>
  );
}
