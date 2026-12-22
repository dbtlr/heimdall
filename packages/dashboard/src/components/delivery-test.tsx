import { useRouter } from '@tanstack/react-router';
import { useEffect, useId, useRef, useSyncExternalStore } from 'react';

import type { DeliveryRead } from '../lib/delivery-draft.ts';
import { deliveryTest, testOutcome } from '../lib/delivery-test.ts';
import type { DeliveryTestState } from '../lib/delivery-test.ts';
import { controlState } from '../lib/operator.ts';
import { useTimeZone } from '../lib/use-time-zone.ts';
import { cn } from '../lib/utils.ts';
import { OperatorControl, useOperator } from './operator.tsx';
import { OutcomeLine } from './patterns/outcome-line.tsx';
import type { Outcome } from './patterns/outcome-line.tsx';
import { BUTTON_LOOKS } from './ui/button-look.ts';

const FOOT = 'border-t px-4 py-3 text-[13px]';

const ready = (isDrafting: boolean): Outcome => ({
  kind: 'done',
  text: (
    <span className="text-muted-foreground">
      Sends one real, low-priority message to everyone who receives these alerts.
      {isDrafting && ' It uses the active channel, not your draft.'}
    </span>
  ),
});

// What the last test came to, or what one does. The result stays until the page
// is left, and speaks of the test alone: the card's status is about alerts.
function Result({ before, test }: { before: Outcome | undefined; test: DeliveryTestState }) {
  const timeZone = useTimeZone();
  let outcome = before;
  if (test === 'sending') {
    outcome = { kind: 'working', text: 'Sending a test message…' };
  } else if (test !== 'ready' && timeZone !== undefined) {
    outcome = testOutcome(test.sent, timeZone);
  }
  return <OutcomeLine outcome={outcome} reserve={before !== undefined} />;
}

// A result whose button left with this browser's approval. It takes the focus
// that the button held.
function LastResult({ test }: { test: DeliveryTestState }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (document.activeElement === document.body) {
      ref.current?.focus();
    }
  }, []);
  return (
    <div className={FOOT} ref={ref} tabIndex={-1}>
      <Result before={undefined} test={test} />
    </div>
  );
}

// Why there is nothing to send a test through, or undefined when there is.
const NO_TEST: Partial<Record<DeliveryRead['state'], string>> = {
  cannot_send: 'The Hub cannot send a test until the secret it cannot read is entered again.',
  off: 'Turn delivery on to send a test message.',
};

// Sends a test and says what came of it: in the foot of the Delivery card, where
// it first says what a test does, or `isNext` beside the outcome of a change, which
// has said it. `isDrafting` is whether a change is typed that a test would not use.
export function DeliveryTest({
  className,
  delivery: { state },
  isDrafting = false,
  isNext = false,
}: {
  className?: string;
  delivery: Pick<DeliveryRead, 'state'>;
  isDrafting?: boolean;
  isNext?: boolean;
}) {
  const { access, send } = useOperator();
  const router = useRouter();
  const blockedId = useId();
  const test = useSyncExternalStore(
    deliveryTest.subscribe,
    deliveryTest.current,
    () => 'ready' as const,
  );
  const why = NO_TEST[state];
  if (state === 'not_set_up') {
    return null;
  }
  if (why !== undefined) {
    return (
      <OperatorControl operation="test_delivery">
        {() => <p className={cn(FOOT, 'text-muted-foreground', className)}>{why}</p>}
      </OperatorControl>
    );
  }
  if (controlState(access, 'test_delivery') === 'hidden') {
    return typeof test === 'string' || isNext ? null : <LastResult test={test} />;
  }
  const run = async () => {
    const sent = await deliveryTest.send(send);
    if (sent?.kind === 'refused') {
      // The Hub can deliver nothing where this page still shows a channel.
      void router.invalidate();
    }
  };
  return (
    <OperatorControl operation="test_delivery">
      {(blocked) => (
        <div className={cn(isNext ? 'min-w-0 flex-1 text-[13px]' : FOOT, className)}>
          <Result before={isNext ? undefined : ready(isDrafting)} test={test} />
          <div className={cn('flex flex-wrap items-center gap-x-3 gap-y-1', !isNext && 'mt-2')}>
            <button
              aria-describedby={blocked === undefined ? undefined : blockedId}
              aria-disabled={test === 'sending' || blocked !== undefined}
              className={cn(BUTTON_LOOKS.quiet, 'max-sm:flex-1')}
              onClick={() => {
                if (blocked === undefined) {
                  void run();
                }
              }}
              type="button"
            >
              Send test message
            </button>
            {blocked !== undefined && (
              <span className="text-muted-foreground" id={blockedId}>
                {blocked}
              </span>
            )}
          </div>
        </div>
      )}
    </OperatorControl>
  );
}
