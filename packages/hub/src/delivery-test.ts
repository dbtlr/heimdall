import type { ChangeRecord } from '@heimdall/schema';
import type { SQL } from 'bun';

import { recordAttempt, settleAttempt } from './change-records.ts';
import type { Actor } from './change-records.ts';
import type { DeliveryChannel } from './delivery-config.ts';
import { clearFailingRun } from './delivery.ts';
import { describeError } from './errors.ts';
import { ntfySender, SEND_TIMEOUT_MS, SendError } from './ntfy.ts';

// A delivery test: one low-priority message through the channel alerts use.
// The CLI and the operator API share these steps, in this order:
// `startDeliveryTest` commits an `unknown` record, `sendTest` sends with no
// transaction or lock held, and `finishDeliveryTest` records what came of it.

// What the record says until its result replaces it, which is still true when
// the sender stops in between. It also marks the test that is being sent.
const NO_RESULT = 'No result was recorded, so the message may or may not have arrived.';

// How long a test without a result counts as being sent: the longest send, and
// time to record it. One whose sender stopped blocks others no longer than this.
export const SENDING_MS = SEND_TIMEOUT_MS + 5000;

// Makes the starts of two tests take turns, whichever process makes them. Its
// place in the lock order is in silences.ts.
export const DELIVERY_TEST_LOCK = 'heimdall-delivery-test';

export const lockDeliveryTest = async (tx: SQL): Promise<void> => {
  await tx`SELECT pg_advisory_xact_lock(hashtext(${DELIVERY_TEST_LOCK}))`;
};

export type StartedTest = { change: ChangeRecord; kind: 'started' } | { kind: 'busy' };

// Records that `actor` is about to send a test, or answers `busy` while another
// is being sent. `tx` holds `lockDeliveryTest`, and must commit before the send.
export const startDeliveryTest = async (
  tx: SQL,
  { actor, now }: { actor: Actor; now: number },
): Promise<StartedTest> => {
  // Bounded on both sides, so a clock set back cannot block tests for long.
  const sending: unknown[] = await tx`
    SELECT 1 FROM change_records
    WHERE last_at > ${new Date(now - SENDING_MS)} AND last_at < ${new Date(now + SENDING_MS)}
      AND operation = 'test_delivery' AND outcome = 'unknown' AND reason = ${NO_RESULT}
    LIMIT 1
  `;
  if (sending.length > 0) {
    return { kind: 'busy' };
  }
  const change = await recordAttempt(tx, {
    actor,
    now,
    operation: 'test_delivery',
    reason: NO_RESULT,
    target: { id: null, kind: 'delivery_channel', name: null },
  });
  return { change, kind: 'started' };
};

// What came of a send. `reason` is for the change record, and `error` is what
// stopped it as the sender words it. Neither holds the topic or the token, and
// only `error` can name the server's host.
export type TestResult =
  | { error: string; outcome: 'failed' | 'unknown'; reason: string }
  | { outcome: 'applied'; reason: null };

export const sendTest = async (channel: DeliveryChannel): Promise<TestResult> => {
  try {
    await ntfySender(channel)({
      click: channel.dashboard.href,
      message: 'Alert delivery works. This message is only a test.',
      priority: 'low',
      title: 'Heimdall test',
    });
    return { outcome: 'applied', reason: null };
  } catch (error) {
    const { outcome, reason } =
      error instanceof SendError ? error : { outcome: 'unknown' as const, reason: NO_RESULT };
    return { error: describeError(error), outcome, reason };
  }
};

// Records the result of the test `change` started. A message that got through
// also ends the stored run of failed sends, even before an alert sends. Any
// other result leaves that run as it is, neither started nor restarted.
export const finishDeliveryTest = (
  sql: SQL,
  change: ChangeRecord,
  { outcome, reason }: Pick<TestResult, 'outcome' | 'reason'>,
): Promise<ChangeRecord> =>
  sql.begin(async (tx) => {
    if (outcome === 'applied') {
      await clearFailingRun(tx);
    }
    return settleAttempt(tx, change, { outcome, reason });
  });
