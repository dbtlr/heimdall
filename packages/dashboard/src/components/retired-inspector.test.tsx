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
import { NoticeRegion, notify } from './patterns/notice.tsx';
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

const startedPurge = (id = '9') =>
  Response.json({
    change: { ...record('purge_system'), id, outcome: 'unknown', reason: 'It has not finished.' },
  });

const open = async (
  first: CollectorsRead = UNPAIRED,
  {
    change = () => startedPurge(),
    preview = () => PREVIEW,
    self = () => approved(),
  }: {
    change?: Answer;
    preview?: () => Promise<SystemPurgePreview> | SystemPurgePreview | undefined;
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
    return (
      <>
        <div id="page">
          <CollectorsContent read={shown} selected={system ?? 'build-2'} />
        </div>
        <NoticeRegion />
      </>
    );
  }
  const answer: Answer = async (asked) => {
    if (asked.path === '/self') {
      return self();
    }
    if (asked.path.startsWith('/system-purge-preview')) {
      const body = await preview();
      return body === undefined ? refusal(503, 'unavailable') : Response.json(body);
    }
    return change(asked);
  };
  // Takes the place of what an earlier test left.
  notify({ kind: 'done', text: 'Nothing yet.' }, { about: 'build-2' });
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
const page = () => document.querySelector('#page')?.textContent ?? '';
const dialog = () => document.querySelector('[role="dialog"][data-open]');
const saidIn = (part: Element | null) =>
  [...(part?.querySelectorAll('[role="status"]') ?? [])].map((each) => each.textContent).join('');
// What stands in the open question's line, and in the page's own.
const refused = () => saidIn(dialog());
const said = () => saidIn(document.querySelector('#page'));
const notices = () =>
  [...document.querySelectorAll('[data-slot="toast"]')].map((each) => each.textContent).join('');
// Each row of the question's list, without the dates, and what becomes of it.
const rows = () =>
  [...(dialog()?.querySelectorAll('li') ?? [])].map((item) =>
    [...item.children].map((part) => part.textContent?.replace(/, [^,]+ to .+$/u, '')).join(': '),
  );
const focused = () => document.activeElement?.textContent;

const MONITORING = [
  '612,480 Vitals readings and averages: Deleted',
  '38 Conditions and their history: Deleted',
  '1,204 job runs and 17 Service stops: Deleted',
  'Its records and 1 Condition limit of its own: Deleted',
];
const ALWAYS = ['Hub capacity history: Kept', 'The record of this change: Kept'];

test('it asks once what is deleted and what is kept, over a page that stays as it was', async () => {
  const at = await open();
  const before = page();
  expect(before).toContain('by desk browser');
  await press('Purge build-2…');
  expect(dialog()?.textContent).toStartWith('Purge build-2?This cannot be undone.');
  expect(rows()).toEqual([
    ...MONITORING,
    '318 transcripts, 402 MiB: Kept',
    '96 Sessions and their $214.80 list-price cost: Kept',
    ...ALWAYS,
  ]);
  expect(page()).toBe(before);
  await userEvent.setup({ document }).keyboard('{Escape}');
  await settle();
  expect(dialog()).toBeNull();
  expect(page()).toBe(before);
  expect(at.changes()).toEqual([]);
});

test('choosing the transcripts changes only words, in the list and on the button', async () => {
  const at = await open();
  await press('Purge build-2…');
  const asked = dialog()?.textContent ?? '';
  await userEvent.setup({ document }).click(document.querySelector('[role="checkbox"]')!);
  await settle();
  expect(rows()).toEqual([
    ...MONITORING,
    '318 transcripts, 402 MiB: Deleted',
    '96 Sessions and their $214.80 list-price cost: Deleted',
    ...ALWAYS,
  ]);
  expect(dialog()?.textContent).toBe(
    asked
      .replace('402 MiBKept', '402 MiBDeleted')
      .replace('list-price costKept', 'list-price costDeleted')
      .replace(/Purge build-2$/u, 'Purge with transcripts'),
  );
  await confirm('Purge with transcripts');
  expect(at.changes()).toEqual([
    {
      body: { review: 'one.two', scope: ['monitoring', 'transcripts'], system: 'build-2' },
      method: 'POST',
      path: '/system-purges',
    },
  ]);
});

test('while the Hub counts, the button waits where it is and the page says nothing new', async () => {
  const counted = Promise.withResolvers<SystemPurgePreview>();
  await open(UNPAIRED, { preview: () => counted.promise });
  const before = page();
  await press('Purge build-2…');
  expect(control('Purge build-2…').getAttribute('aria-disabled')).toBe('true');
  expect(page()).toBe(before);
  expect(dialog()).toBeNull();
  counted.resolve(PREVIEW);
  await settle();
  expect(dialog()).not.toBeNull();
  expect(control('Purge build-2…').getAttribute('aria-disabled')).toBe('false');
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
  expect(dialog()).toBeNull();
  expect(notices()).toContain('Purging build-2. This goes on if you leave.');
  // The page has not read the record yet.
  expect(said()).toContain('Purging build-2…');
  expect(has('Purge build-2…')).toBe(false);
  await at.reads(RUNNING);
  expect(said()).toContain('Purging build-2…');

  await at.reads(PURGED);
  expect(said()).toBe('');
  expect(notices()).toContain('build-2 is purged. Its 96 Sessions stay on Agents.');
  expect(text()).toContain('Purged, transcripts kept');
  expect(text()).toContain('96 Sessions still count on Agents');
  expect(has('Delete its transcripts…')).toBe(true);
});

test('a purge that ended before its answer came is not told as running', async () => {
  const answer = Promise.withResolvers<Response>();
  const at = await open(UNPAIRED, { change: () => answer.promise });
  await press('Purge build-2…');
  await confirm('Purge build-2');
  await at.reads(PURGED);
  answer.resolve(startedPurge());
  await settle();
  expect(notices()).toBe('build-2 is purged. Its 96 Sessions stay on Agents.');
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
  const at = await open(PURGED, { change: () => startedPurge('10'), preview: () => LATER });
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
  expect(notices()).toContain('build-2 is purged. The Hub holds nothing more of it.');
  expect(page()).toContain('No history or transcripts');
  expect(has('Delete its transcripts…')).toBe(false);
});

test('a System without transcripts is offered no choice, and what the Hub keeps of deleted ones goes too', async () => {
  const at = await open(UNPAIRED, { preview: () => ({ ...PREVIEW, transcripts: null }) });
  await press('Purge build-2…');
  expect(document.querySelector('[role="checkbox"]')).toBeNull();
  expect(rows()).toEqual([...MONITORING, ...ALWAYS]);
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
  expect(refused()).toContain(
    'Not purged.workstation browser issued a Pairing code for build-2 at',
  );
  await at.reads({
    ...UNPAIRED,
    newSystemCodes: [{ expiresAt: NOW + 600_000, id: '5', system: 'build-2' }],
  });
  await press('Withdraw it');
  expect(dialog()).toBeNull();
  expect(has('Withdraw code')).toBe(true);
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
  expect(refused()).toContain('build-2 holds something that was not there when you reviewed it.');
  expect(rows()).toEqual([...MONITORING, ...ALWAYS]);
  await confirm('Purge build-2');
  expect(at.changes()[1]?.body).toMatchObject({ review: 'three.two' });
});

test('a lost answer says so, and the record that the page then reads settles it', async () => {
  const at = await open(UNPAIRED, { change: () => refusal(503, 'unavailable') });
  await press('Purge build-2…');
  await confirm('Purge build-2');
  expect(refused()).toContain('may or may not have happened');
  await at.reads(RUNNING);
  expect(said()).toContain('Purging build-2…');
  expect(dialog()).toBeNull();
});

test('a purge that ends while the question is open answers it, whoever asked for it', async () => {
  const at = await open(UNPAIRED);
  await press('Purge build-2…');
  await at.reads(RUNNING);
  await at.reads(PURGED);
  expect(dialog()).toBeNull();
  expect(notices()).toContain('build-2 is purged.');
});

test('a lost answer is settled by a purge that was over before the page read it', async () => {
  const at = await open(UNPAIRED, { change: () => refusal(503, 'unavailable') });
  await press('Purge build-2…');
  await confirm('Purge build-2');
  await at.reads(PURGED);
  expect(dialog()).toBeNull();
  expect(notices()).toContain('build-2 is purged.');
});

test('a Hub that gives no preview is no reason to ask', async () => {
  await open(UNPAIRED, { preview: () => undefined });
  await press('Purge build-2…');
  expect(notices()).toContain('The Hub could not say what a purge of build-2 would delete.');
  expect(dialog()).toBeNull();
});

test('a browser that cannot purge reads what is left and sees no control', async () => {
  await open(UNPAIRED, { self: reader });
  expect(text()).toContain('by desk browser');
  expect(has('Purge build-2…')).toBe(false);
});

test('a browser revoked at the question keeps it with the reason, and no way to purge', async () => {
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
  expect(refused()).toContain('This browser is no longer approved, so nothing changed.');
  expect(rows()).toHaveLength(8);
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
  expect(dialog()).toBeNull();
  expect(focused()).toBe('build-2');
});
