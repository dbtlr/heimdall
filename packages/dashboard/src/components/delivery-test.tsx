import type { HubSettingsRead } from '@heimdall/schema';
import { useRouter } from '@tanstack/react-router';
import { useEffect, useId, useRef, useSyncExternalStore } from 'react';

import { deliveryTest, testOutcome } from '../lib/delivery-test.ts';
import type { DeliveryTestState } from '../lib/delivery-test.ts';
import { controlState } from '../lib/operator.ts';
import { useTimeZone } from '../lib/use-time-zone.ts';
import { OperatorControl, useOperator } from './operator.tsx';
import { OutcomeLine } from './patterns/outcome-line.tsx';
import type { Outcome } from './patterns/outcome-line.tsx';
import { BUTTON_LOOKS } from './ui/button-look.ts';

const FOOT = 'border-t px-4 py-3 text-[13px]';

const READY: Outcome = {
  kind: 'done',
  text: (
    <span className="text-muted-foreground">
      Sends one real, low-priority message to everyone who receives these alerts.
    </span>
  ),
};

// What the last test came to, or what one does. The result stays until the page
// is left, and speaks of the test alone: the card's status is about alerts.
function Result({ test }: { test: DeliveryTestState }) {
  const timeZone = useTimeZone();
  let outcome = READY;
  if (test === 'sending') {
    outcome = { kind: 'working', text: 'Sending a test message…' };
  } else if (test !== 'ready' && timeZone !== undefined) {
    outcome = testOutcome(test.sent, timeZone);
  }
  return <OutcomeLine outcome={outcome} reserve />;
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
      <Result test={test} />
    </div>
  );
}

// The foot of the Delivery card, for a browser that can test delivery: a slot
// of two lines for what a test does or came to, and its button.
export function DeliveryTest({ channel }: { channel: HubSettingsRead['delivery']['channel'] }) {
  const { access, send } = useOperator();
  const router = useRouter();
  const blockedId = useId();
  const test = useSyncExternalStore(
    deliveryTest.subscribe,
    deliveryTest.current,
    () => 'ready' as const,
  );
  if (channel.kind === 'off') {
    return (
      <OperatorControl operation="test_delivery">
        {() => (
          <p className={`${FOOT} text-muted-foreground`}>
            No channel to test. Set an ntfy channel in <span className="font-mono">hub.toml</span>{' '}
            and restart the Hub.
          </p>
        )}
      </OperatorControl>
    );
  }
  if (controlState(access, 'test_delivery') === 'hidden') {
    return typeof test === 'string' ? null : <LastResult test={test} />;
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
        <div className={FOOT}>
          <Result test={test} />
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
            <button
              aria-describedby={blocked === undefined ? undefined : blockedId}
              aria-disabled={test === 'sending' || blocked !== undefined}
              className={BUTTON_LOOKS.quiet}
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
