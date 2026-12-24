// The purge of an unpaired System on the Collectors page, driven by keyboard and pointer
// against a Hub the test answers for.
import { expect, test } from 'bun:test';

import type { SystemPurgePreview } from '@heimdall/schema';
import { useLocation } from '@tanstack/react-router';
import userEvent from '@testing-library/user-event';
import { useSyncExternalStore } from 'react';

import type {
  CollectorRow,
  CollectorsRead,
  PurgedSystem,
  SystemPurge,
} from '../server/collectors-types.ts';
import { CollectorsContent } from './collectors.tsx';
import { control, reader, record, refusal, showRouted } from './routed-dom.tsx';
import type { Answer } from './routed-dom.tsx';
import { settle, useDocument } from './ui/test-dom.ts';

useDocument();

const NOW = Date.now();
const DAY = 86_400_000;
const DESK = { kind: 'device', name: 'desk browser' } as const;

const approved = (operations = ['purge_system', 'issue_pairing_code', 'withdraw_pairing_code']) =>
  Response.json({ caller: { id: '1', kind: 'device', name: 'desk browser' }, operations });

const row: CollectorRow = {
  arch: undefined,
  clockOffsetAt: undefined,
  clockOffsetMs: undefined,
  firstReport: undefined,
  lastReportAt: NOW - 39 * DAY,
  lastSeenAt: NOW - 39 * DAY,
  name: 'build-2',
  pairedAt: undefined,
  pairingId: undefined,
  platform: undefined,
  rejected: undefined,
  replacementExpiresAt: undefined,
  replacementId: undefined,
  silencedUntil: undefined,
  sleeps: false,
  spool: undefined,
  stale: undefined,
  version: '0.19.0',
};
const UNPAIRED: CollectorsRead = {
  collectors: [row],
  newSystemCodes: [],
  now: NOW,
  purged: [],
  purges: [],
  retired: [
    {
      history: { from: NOW - 290 * DAY, to: NOW - 39 * DAY },
      name: 'build-2',
      unpaired: { at: NOW - 39 * DAY, by: DESK },
    },
  ],
};
const kept: PurgedSystem = {
  bytes: 402 * 1024 * 1024,
  files: 318,
  name: 'build-2',
  purged: { at: NOW, by: DESK },
  sessions: 96,
};
const purge = (over: Partial<SystemPurge> = {}): SystemPurge => ({
  at: NOW,
  by: DESK,
  id: '9',
  outcome: 'applied',
  reason: undefined,
  system: 'build-2',
  ...over,
});
const PURGED: CollectorsRead = {
  ...UNPAIRED,
  collectors: [],
  purged: [kept],
  purges: [purge()],
  retired: [],
};
const RUNNING = { ...UNPAIRED, purges: [purge({ outcome: 'running' })] };

const PREVIEW: SystemPurgePreview = {
  at: new Date(NOW).toISOString(),
  monitoring: {
    conditions: 38,
    from: new Date(NOW - 290 * DAY).toISOString(),
    harnessProcesses: 0,
    jobRuns: 1204,
    rawVitals: { processReadings: 0, samples: 600_000 },
    records: 12,
    rollups: { disk: 0, processes: 0, vitals: 12_480 },
    serviceStops: 17,
    settings: [{ area: 'conditions', field: 'disk.alert', manager: null, value: 95 }],
    to: new Date(NOW - 39 * DAY).toISOString(),
  },
  refusal: null,
  review: 'one.two',
  system: 'build-2',
  transcripts: {
    bytes: 402 * 1024 * 1024,
    costUsd: 214.8,
    files: 318,
    sessions: 96,
    unpricedRequests: 0,
  },
};
const LATER = { ...PREVIEW, monitoring: null, review: 'none.two' };

const startedPurge = () =>
  Response.json({
    change: { ...record('purge_system'), outcome: 'unknown', reason: 'It has not finished.' },
  });

const open = async (
  first: CollectorsRead = UNPAIRED,
  {
    change = startedPurge,
    preview = () => PREVIEW,
    self = () => approved(),
  }: {
    change?: Answer;
    preview?: () => SystemPurgePreview | undefined;
    self?: () => Response;
  } = {},
) => {
  let read = first;
  const listeners = new Set<() => void>();
  function Page() {
    const shown = useSyncExternalStore(
      (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      () => read,
    );
    const { system } = useLocation().search as { system?: string };
    return <CollectorsContent read={shown} selected={system ?? 'build-2'} />;
  }
  const answer: Answer = (asked) => {
    if (asked.path === '/self') {
      return self();
    }
    if (asked.path.startsWith('/system-purge-preview')) {
      const body = preview();
      return body === undefined ? refusal(503, 'unavailable') : Response.json(body);
    }
    return change(asked);
  };
  const at = await showRouted(<Page />, { answer, everywhere: true });
  return {
    ...at,
    changes: () => at.asked.filter(({ method }) => method !== 'GET'),
    reads: async (next: CollectorsRead) => {
      read = next;
      for (const listener of listeners) {
        listener();
      }
      await settle();
    },
  };
};

const press = async (name: string) => {
  await userEvent.setup({ document }).click(control(name));
  await settle();
};
// Past the time in which a press cannot be an answer to the question.
const confirm = async (name: string) => {
  await Bun.sleep(410);
  await press(name);
};
const has = (name: string) =>
  [...document.querySelectorAll('button')].some((each) => each.textContent === name);
const text = () => document.body.textContent ?? '';
const said = () =>
  [...document.querySelectorAll('[role="status"]')].map((each) => each.textContent).join('');
const lists = () =>
  [...document.querySelectorAll('[role="group"] ul')].map((list) =>
    [...list.querySelectorAll('li')].map((item) =>
      item.textContent?.replace(/, [^,]+ to .+$/u, ''),
    ),
  );
const focused = () => document.activeElement?.textContent;

test('it asks once what goes and what stays, and cancelling sends nothing', async () => {
  const at = await open();
  expect(text()).toContain('by desk browser');
  await press('Purge build-2…');
  expect(focused()).toBe('Purge build-2?');
  expect(text()).toContain('This cannot be undone.');
  expect(lists()).toEqual([
    [
      '612,480 Vitals readings and averages',
      '38 Conditions and their history',
      '1,204 job runs and 17 Service stops',
      'Its records and 1 Condition limit of its own',
    ],
    [
      '318 transcripts, 402 MiB',
      '96 Sessions and their $214.80 list-price cost',
      'Hub capacity history',
      'The record of this change',
    ],
  ]);
  await userEvent.setup({ document }).keyboard('{Escape}');
  await settle();
  expect(document.querySelector('[role="group"]')).toBeNull();
  expect(focused()).toBe('Purge build-2…');
  expect(at.changes()).toEqual([]);
});

test('transcripts go only when chosen, and the question then says so', async () => {
  const at = await open();
  await press('Purge build-2…');
  await userEvent.setup({ document }).click(document.querySelector('[role="checkbox"]')!);
  await settle();
  expect(text()).toContain('Purge build-2 and its transcripts?');
  expect(lists()[1]).toEqual(['Hub capacity history', 'The record of this change']);
  await confirm('Purge build-2 and transcripts');
  expect(at.changes()).toEqual([
    {
      body: { review: 'one.two', scope: ['monitoring', 'transcripts'], system: 'build-2' },
      method: 'POST',
      path: '/system-purges',
    },
  ]);
});

test('a second press that comes with the question is no answer to it', async () => {
  const at = await open();
  await press('Purge build-2…');
  await press('Purge build-2');
  expect(at.changes()).toEqual([]);
});

test('a purge that started is told until the Hub records its end, and then what stays', async () => {
  const at = await open();
  await press('Purge build-2…');
  await confirm('Purge build-2');
  expect(at.changes()[0]?.body).toEqual({
    review: 'one.two',
    scope: ['monitoring'],
    system: 'build-2',
  });
  // The page has not read the record yet.
  expect(said()).toContain('Purging build-2…');
  expect(has('Purge build-2…')).toBe(false);
  await at.reads(RUNNING);
  expect(said()).toContain('Purging build-2…');

  await at.reads(PURGED);
  expect(said()).toContain('build-2 is purged.Its 96 Sessions stay on Agents.');
  expect(text()).toContain('Purged, transcripts kept');
  expect(text()).toContain('96 Sessions still count on Agents');
  expect(has('Delete its transcripts…')).toBe(true);
});

test('a page loaded while a purge runs tells it, and then how it ended', async () => {
  const at = await open(RUNNING);
  expect(said()).toContain('Purging build-2…');
  const reason = 'The purge stopped before it finished, so nothing was deleted.';
  await at.reads({ ...UNPAIRED, purges: [purge({ outcome: 'failed', reason })] });
  expect(said()).toContain(`Not purged.${reason}`);
  expect(has('Purge build-2…')).toBe(true);
});

test('a purge that failed before the page was opened is told and takes no focus', async () => {
  const reason = 'The purge failed, so nothing was deleted. The Hub’s log says why.';
  await open({ ...UNPAIRED, purges: [purge({ outcome: 'failed', reason })] });
  expect(said()).toContain(`Not purged.${reason}`);
  expect(document.activeElement).toBe(document.body);
});

test('later, only the transcripts are left to delete, and then the page says that nothing is', async () => {
  const at = await open(PURGED, { preview: () => LATER });
  expect(said()).toBe('');
  await press('Delete its transcripts…');
  expect(document.querySelector('[role="checkbox"]')).toBeNull();
  expect(text()).toContain('Delete build-2’s transcripts?');
  await confirm('Delete build-2’s transcripts');
  expect(at.changes()[0]?.body).toEqual({
    review: 'none.two',
    scope: ['transcripts'],
    system: 'build-2',
  });
  await at.reads({ ...PURGED, purged: [], purges: [purge({ id: '10' })] });
  expect(said()).toContain(
    'build-2 is purged.The Hub holds no monitoring history or transcripts of it.',
  );
  expect(has('Delete its transcripts…')).toBe(false);
});

test('a System without transcripts is offered no choice, and what the Hub keeps of deleted ones goes too', async () => {
  const at = await open(UNPAIRED, { preview: () => ({ ...PREVIEW, transcripts: null }) });
  await press('Purge build-2…');
  expect(document.querySelector('[role="checkbox"]')).toBeNull();
  expect(text()).not.toContain('these Sessions belong to it');
  expect(lists()[1]).toEqual(['Hub capacity history', 'The record of this change']);
  await confirm('Purge build-2');
  expect(at.changes()[0]?.body).toMatchObject({ scope: ['monitoring', 'transcripts'] });
});

test('a System that a purge left only transcripts of is not new while its code waits', async () => {
  const code = { expiresAt: NOW + 60_000, id: '4', system: 'build-2' };
  await open({ ...PURGED, newSystemCodes: [code] });
  expect(text()).toContain('Purged, transcripts kept');
  expect(text()).not.toContain('New System');
});

test('a waiting code is named with who issued it, and leads to the button that withdraws it', async () => {
  const waiting: SystemPurgePreview = {
    ...PREVIEW,
    refusal: {
      issued: {
        at: new Date(NOW).toISOString(),
        by: { id: '2', kind: 'device', name: 'workstation browser' },
      },
      kind: 'code_waiting',
      pairingCodeId: '5',
    },
  };
  let shown = PREVIEW;
  const at = await open(UNPAIRED, {
    change: () => {
      shown = waiting;
      return refusal(409, 'conflict');
    },
    preview: () => shown,
  });
  await press('Purge build-2…');
  await confirm('Purge build-2');
  expect(said()).toContain('Not purged.workstation browser issued a Pairing code for build-2 at');
  await at.reads({
    ...UNPAIRED,
    newSystemCodes: [{ expiresAt: NOW + 600_000, id: '5', system: 'build-2' }],
  });
  await press('Withdraw it');
  await Bun.sleep(30);
  expect(focused()).toBe('Withdraw code');
});

test('a review that went stale shows what is there now before it asks again', async () => {
  let shown = PREVIEW;
  const at = await open(UNPAIRED, {
    change: () => {
      shown = { ...PREVIEW, review: 'three.two', transcripts: null };
      return refusal(409, 'review_required');
    },
    preview: () => shown,
  });
  await press('Purge build-2…');
  await confirm('Purge build-2');
  expect(said()).toContain('build-2 holds something that was not there when you reviewed it.');
  expect(lists()[1]).toHaveLength(2);
  await confirm('Purge build-2');
  expect(at.changes()[1]?.body).toMatchObject({ review: 'three.two' });
});

test('a lost answer says so, and the record that the page then reads settles it', async () => {
  const at = await open(UNPAIRED, { change: () => refusal(503, 'unavailable') });
  await press('Purge build-2…');
  await confirm('Purge build-2');
  expect(said()).toContain('may or may not have happened');
  await at.reads(RUNNING);
  expect(said()).toContain('Purging build-2…');
  expect(document.querySelector('[role="group"]')).toBeNull();
});

test('a purge that ends while the question is open answers it, whoever asked for it', async () => {
  const at = await open(UNPAIRED);
  await press('Purge build-2…');
  await at.reads(RUNNING);
  await at.reads(PURGED);
  expect(document.querySelector('[role="group"]')).toBeNull();
  expect(said()).toContain('build-2 is purged.');
  expect(focused()).toBe('build-2');
});

test('a lost answer is settled by a purge that was over before the page read it', async () => {
  const at = await open(UNPAIRED, { change: () => refusal(503, 'unavailable') });
  await press('Purge build-2…');
  await confirm('Purge build-2');
  await at.reads(PURGED);
  expect(document.querySelector('[role="group"]')).toBeNull();
  expect(said()).toContain('build-2 is purged.');
  expect(said()).not.toContain('may or may not');
});

test('a Hub that gives no preview is no reason to ask', async () => {
  await open(UNPAIRED, { preview: () => undefined });
  await press('Purge build-2…');
  expect(said()).toContain('The Hub could not say what a purge would delete.');
  expect(document.querySelector('[role="group"]')).toBeNull();
});

test('a browser that cannot purge reads what is left and sees no control', async () => {
  await open(UNPAIRED, { self: reader });
  expect(text()).toContain('by desk browser');
  expect(has('Purge build-2…')).toBe(false);
});

test('a browser revoked at the question is told, and keeps no way to purge', async () => {
  let isKnown = true;
  await open(UNPAIRED, {
    change: () => {
      isKnown = false;
      return refusal(401, 'unauthorized');
    },
    self: () => (isKnown ? approved() : refusal(401, 'unauthorized')),
  });
  await press('Purge build-2…');
  await confirm('Purge build-2');
  expect(said()).toContain('This browser is no longer approved, so nothing changed.');
  expect(has('Purge build-2')).toBe(false);
  expect(has('Purge build-2…')).toBe(false);
});

test('a System paired again at the question takes it away and keeps focus on its name', async () => {
  const at = await open();
  await press('Purge build-2…');
  await at.reads({
    ...UNPAIRED,
    collectors: [{ ...row, firstReport: { kind: 'pending' }, pairedAt: NOW, pairingId: '7' }],
    retired: [],
  });
  expect(document.querySelector('[role="group"]')).toBeNull();
  expect(focused()).toBe('build-2');
});
