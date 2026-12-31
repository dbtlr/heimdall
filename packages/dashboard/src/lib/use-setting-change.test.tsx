import { expect, test } from 'bun:test';

import { ConditionLimitsChangedSchema } from '@heimdall/schema';
import { useLoaderData } from '@tanstack/react-router';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';

import { approvedAs, control, record, refusal, showRouted } from '../components/routed-dom.tsx';
import { settle, useDocument } from '../components/ui/test-dom.ts';
import { refreshFailures } from './kept-readings.ts';
import { useSettingChange } from './use-setting-change.ts';

useDocument();

const approved = approvedAs('Desk browser');
const SLOW_MS = 300;

// An editor over what the page read, which closes on any answer to its change.
function Editor() {
  const days: unknown = useLoaderData({ strict: false });
  const [isOpen, setOpen] = useState(true);
  const change = useSettingChange<number>();
  const apply = async () => {
    await change(30, {
      answers: ConditionLimitsChangedSchema,
      method: 'PUT',
      path: '/condition-limits',
    });
    setOpen(false);
  };
  return (
    <>
      <p>{`${isOpen ? 'Open' : 'Closed'} over ${String(days)} days`}</p>
      <button onClick={() => void apply()} type="button">
        Apply
      </button>
    </>
  );
}

const made = () =>
  Response.json({
    change: record('change_condition_limits'),
    conditionLimits: { active: true, problem: null, version: 2 },
  });

// The editor over a page whose every read after the first is slow. `reread` is what those
// reads find. `shown` is each state that the page passed through.
const open = async ({
  answer = made,
  reread = () => 30,
}: { answer?: () => Response; reread?: () => number } = {}) => {
  let reads = 0;
  const { container, router } = await showRouted(<Editor />, {
    answer: ({ path }) => (path === '/self' ? approved() : answer()),
    load: async () => {
      reads += 1;
      if (reads === 1) {
        return 14;
      }
      await Bun.sleep(SLOW_MS);
      return reread();
    },
  });
  const said = () => container.querySelector('p')?.textContent ?? '';
  const shown = [said()];
  const watch = new MutationObserver(() => shown.push(said()));
  watch.observe(container, { characterData: true, childList: true, subtree: true });
  await userEvent.setup({ document }).click(control('Apply'));
  await settle();
  return {
    // Waits until the editor has closed and a read still out has shown what it found.
    closed: async () => {
      const until = Date.now() + 4000;
      while (!said().startsWith('Closed') && Date.now() < until) {
        // oxlint-disable-next-line no-await-in-loop -- one look after the other.
        await Bun.sleep(20);
      }
      await Bun.sleep(SLOW_MS + 100);
    },
    router,
    shown,
  };
};

test.each([
  ['stored', made],
  ['refused', () => refusal(409, 'stale_version')],
])(
  'an editor whose change was %s closes onto what the Hub holds, however slow the read',
  async (_, answer) => {
    const { closed, shown } = await open({ answer });
    await closed();
    expect(shown).toEqual(['Open over 14 days', 'Open over 30 days', 'Closed over 30 days']);
  },
);

test('another read of the page that takes over keeps the editor waiting for the new value', async () => {
  const { closed, router, shown } = await open();
  await router.invalidate();
  await closed();
  expect(shown).toEqual(['Open over 14 days', 'Open over 30 days', 'Closed over 30 days']);
});

test('a read that fails after the change ends the wait, and the page says that it kept its readings', async () => {
  const earlier = refreshFailures.snapshot().size;
  const { closed, shown } = await open({
    reread: () => {
      throw new Error('gone');
    },
  });
  await closed();
  expect(shown).toEqual(['Open over 14 days', 'Closed over 14 days']);
  expect(refreshFailures.snapshot().size).toBe(earlier + 1);
});
