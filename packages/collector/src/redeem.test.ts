import { expect, spyOn, test } from 'bun:test';

import { redeemCode } from './redeem.ts';
import { fakeHub, stalledBody } from './testing/fake-hub.ts';

// Stands in for the clock behind `AbortSignal.timeout`: the deadline passes only
// once `fetch` has the response headers, so it always ends the body read,
// however slow the machine is.
const deadlineAfterHeaders = () => {
  const deadline = new AbortController();
  const realFetch = globalThis.fetch;
  const timeout = spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
  const fetching = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(
      async (...request: Parameters<typeof fetch>) => {
        const response = await realFetch(...request);
        // A timer task, so the body read is already waiting when the deadline passes.
        setTimeout(() => deadline.abort(new DOMException('deadline passed', 'TimeoutError')), 0);
        return response;
      },
      { preconnect: realFetch.preconnect },
    ),
  );
  return {
    timeout,
    [Symbol.dispose]: () => {
      fetching.mockRestore();
      timeout.mockRestore();
    },
  };
};

test('an answer whose body stalls past the timeout is a dropped connection, not a malformed answer', async () => {
  await using hub = fakeHub(
    () =>
      new Response(stalledBody('{"system":"desktop-1",'), {
        headers: { 'content-type': 'application/json' },
      }),
  );
  using deadline = deadlineAfterHeaders();

  const outcome = await redeemCode({ code: '7K3M-Q9XA', hub: new URL(hub.url), timeoutMs: 20 });

  expect(deadline.timeout).toHaveBeenCalledWith(20);
  expect(outcome).toEqual({ kind: 'dropped', reason: expect.stringContaining('deadline passed') });
});

test('an answer streamed past 4 KiB is too large, however it is sent', async () => {
  await using hub = fakeHub(
    () =>
      new Response(
        new ReadableStream({
          pull: (controller) => controller.enqueue(new TextEncoder().encode(' '.repeat(1024))),
        }),
      ),
  );

  const outcome = await redeemCode({ code: '7K3M-Q9XA', hub: new URL(hub.url), timeoutMs: 5000 });

  expect(outcome).toEqual({ kind: 'oversized' });
});
