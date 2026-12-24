import { useRouter } from '@tanstack/react-router';
import { useId, useSyncExternalStore } from 'react';
import type { RefObject } from 'react';

import type { DeliveryRead } from '../lib/delivery-draft.ts';
import { deliveryTest, isAccepted, testOutcome } from '../lib/delivery-test.ts';
import type { DeliveryTestState } from '../lib/delivery-test.ts';
import { focusShown } from '../lib/focus-shown.ts';
import { controlState } from '../lib/operator.ts';
import { useTimeZone } from '../lib/use-time-zone.ts';
import { cn } from '../lib/utils.ts';
import { OperatorControl, useOperator } from './operator.tsx';
import { notify } from './patterns/notice.tsx';
import { OutcomeLine } from './patterns/outcome-line.tsx';
import type { Outcome } from './patterns/outcome-line.tsx';
import { BUTTON_LOOKS } from './ui/button-look.ts';

const FOOT = 'border-t px-4 py-3 text-[13px]';

const Ready = ({ isDrafting }: { isDrafting: boolean }) => (
  <span className="text-muted-foreground">
    Sends one real, low-priority message to everyone who receives these alerts.
    {isDrafting && ' It uses the active channel, not your draft.'}
  </span>
);

// What a test does, or what became of one: that it is on its way, or that ntfy took it,
// which stays until the page is left. It speaks of the test alone: the card's status is
// about alerts. It keeps the height of the first, so the button below stays put.
function Result({ isDrafting, test }: { isDrafting: boolean; test: DeliveryTestState }) {
  const timeZone = useTimeZone();
  let outcome: Outcome = { kind: 'done', text: <Ready isDrafting={isDrafting} /> };
  if (test === 'sending') {
    outcome = { kind: 'working', text: 'Sending a test message…' };
  } else if (test !== 'ready' && timeZone !== undefined) {
    outcome = testOutcome(test.sent, timeZone);
  }
  return (
    <div className="grid min-h-10 *:[grid-area:1/1]">
      <OutcomeLine outcome={outcome} />
      <p aria-hidden="true" className="invisible">
        <Ready isDrafting={isDrafting} />
      </p>
    </div>
  );
}

// Why there is nothing to send a test through, or undefined when there is.
const NO_TEST: Partial<Record<DeliveryRead['state'], string>> = {
  cannot_send: 'The Hub cannot send a test until the secret it cannot read is entered again.',
  off: 'Turn delivery on to send a test message.',
};

// Sends a test, in the foot of the Delivery card, where it first says what a test does.
// One that was refused, failed or lost its answer says so in a notice. `card` takes the
// focus when this browser's approval, and the button with it, turns out to be gone.
// `isDrafting` is whether a change is typed that a test would not use.
export function DeliveryTest({
  card,
  delivery: { state },
  isDrafting = false,
}: {
  card: RefObject<HTMLElement | null>;
  delivery: Pick<DeliveryRead, 'state'>;
  isDrafting?: boolean;
}) {
  const { access, send } = useOperator();
  const router = useRouter();
  const blockedId = useId();
  const timeZone = useTimeZone() ?? 'UTC';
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
        {() => <p className={cn(FOOT, 'text-muted-foreground')}>{why}</p>}
      </OperatorControl>
    );
  }
  if (controlState(access, 'test_delivery') === 'hidden') {
    return null;
  }
  const run = async () => {
    const sent = await deliveryTest.send(send);
    if (sent !== undefined && !isAccepted(sent)) {
      notify(testOutcome(sent, timeZone), { about: 'delivery-test' });
    }
    if (sent?.kind === 'refused') {
      if (sent.code === 'unauthorized') {
        focusShown(card);
      }
      // The Hub can deliver nothing where this page still shows a channel.
      void router.invalidate();
    }
  };
  return (
    <OperatorControl operation="test_delivery">
      {(blocked) => (
        <div className={FOOT}>
          <Result isDrafting={isDrafting} test={test} />
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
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
