import { DeliveryTestedSchema } from '@heimdall/schema';
import type { z } from 'zod';

import type { Outcome } from '../components/patterns/outcome-line.tsx';
import type { OperatorSession, Sent } from './operator.ts';
import { formatClock } from './time.ts';

// A test of alert delivery from Hub settings: what came of it, in words that
// say nothing of the alerts themselves, and where the page keeps it.

export type TestSent = Sent<z.infer<typeof DeliveryTestedSchema>>;

export const testOutcome = (sent: TestSent, timeZone: string): Outcome => {
  if (sent.kind === 'refused') {
    return { detail: sent.error, kind: 'failed', text: 'Test not sent.' };
  }
  if (sent.kind === 'unknown') {
    return {
      detail: 'The Hub did not confirm it. Check your ntfy app before you send another.',
      kind: 'unknown',
      text: 'The test may or may not have been sent.',
    };
  }
  const { lastAt, outcome, reason } = sent.answer.change;
  const at = formatClock(Date.parse(lastAt), timeZone);
  if (outcome === 'applied') {
    return { detail: 'Check your ntfy app for it.', kind: 'done', text: `Test sent at ${at}.` };
  }
  const isFailed = outcome === 'failed' || outcome === 'refused';
  return {
    detail: reason ?? 'The Hub gave no reason.',
    kind: isFailed ? 'failed' : 'unknown',
    text: isFailed ? `The test at ${at} was not sent.` : `The test at ${at} may have been sent.`,
  };
};

// Whether ntfy took the message.
export const isAccepted = (sent: TestSent) =>
  sent.kind === 'done' && sent.answer.change.outcome === 'applied';

export type DeliveryTestState = 'ready' | 'sending' | { sent: TestSent };

// One test for the page, however many cards show it: a phone and a desktop
// layout share it, and it survives a move between sections, which are routes of
// their own. The last card to leave drops it, with any answer still to come.
let test: DeliveryTestState = 'ready';
let cards = 0;
let visit = 0;
const listeners = new Set<() => void>();
const show = (next: DeliveryTestState) => {
  test = next;
  for (const listener of listeners) {
    listener();
  }
};

export const deliveryTest = {
  current: (): DeliveryTestState => test,
  // Sends one message. A second call waits for nothing and sends nothing.
  send: async (send: OperatorSession['send']): Promise<TestSent | undefined> => {
    if (test === 'sending') {
      return undefined;
    }
    const mine = visit;
    show('sending');
    const sent = await send({
      answers: DeliveryTestedSchema,
      body: {},
      method: 'POST',
      path: '/delivery-tests',
    });
    if (mine === visit) {
      show(isAccepted(sent) ? { sent } : 'ready');
    }
    return sent;
  },
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    cards += 1;
    return () => {
      listeners.delete(listener);
      cards -= 1;
      // After the next section, if there is one, has shown its card.
      setTimeout(() => {
        if (cards === 0 && test !== 'ready') {
          visit += 1;
          show('ready');
        }
      }, 0);
    };
  },
};
