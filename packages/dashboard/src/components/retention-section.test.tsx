import { afterEach, expect, test } from 'bun:test';

import type { HubSettingsRead, RetentionPreview, StoredRetention } from '@heimdall/schema';
import type { UserEvent } from '@testing-library/user-event';

import { DESK, NOW, pageOf, PHONE } from '../lib/limit-testing.ts';
import { DAY_MS, retentionTasks } from '../lib/retention-draft.ts';
import type { RetentionRead } from '../lib/retention-draft.ts';
import type { RetentionReach } from '../server/retention.ts';
import { HubSettingsContent } from './hub-settings.tsx';
import { approvedAs, fill, reader, record, refusal } from './routed-dom.tsx';
import type { Answer } from './routed-dom.tsx';
import {
  dialog,
  dialogs,
  inspector,
  isHeld,
  notices,
  openSettings,
  press,
  shownControl,
  words,
} from './settings-dom.tsx';
import { settle, useDocument } from './ui/test-dom.ts';

useDocument();
afterEach(() => retentionTasks.clear());

const approved = approvedAs('Desk browser', DESK.id);
const AT = Date.parse(NOW);

const windowOf = (value: number | null, over: Partial<StoredRetention> = {}): StoredRetention => ({
  field: 'rawVitalsDays',
  manager: null,
  origin: 'set',
  setAt: NOW,
  setBy: DESK,
  value,
  ...over,
});

// Retention as the page reads it: raw Vitals that the Hub keeps `active` days, stored as
// `stored`.
const retentionOf = (
  active = 14,
  {
    stored = [],
    ...version
  }: { stored?: StoredRetention[] } & Partial<RetentionRead['version']> = {},
): RetentionRead => ({
  ...pageOf([]).read.retention,
  rawVitalsDays: { source: active === 14 ? 'builtin' : 'stored', value: active },
  stored,
  version: {
    activeSince: NOW,
    activeVersion: 1,
    problem: null,
    startupIgnored: false,
    state: 'active',
    storedVersion: 1,
    ...version,
  },
});

const heldFor = (days: number): RetentionReach => ({
  raw: {
    bars: Array.from({ length: days }, () => 1000),
    bytes: 1_000_000,
    oldestAt: new Date(AT - days * DAY_MS).toISOString(),
    widthMs: DAY_MS,
  },
  rollups: {
    bars: Array.from({ length: 10 }, () => 2000),
    bytes: 1_000_000,
    oldestAt: new Date(AT - 70 * DAY_MS).toISOString(),
    widthMs: 7 * DAY_MS,
  },
});

const previewOf = (days: number, over: Partial<RetentionPreview> = {}): RetentionPreview => ({
  nextPruneBy: null,
  problems: [],
  rawVitals: {
    cutoff: new Date(AT - days * DAY_MS).toISOString(),
    days,
    processReadings: 45_415,
    samples: 193_609,
    systems: 6,
  },
  reviewedAt: NOW,
  rollups: {
    cutoff: new Date(AT - 365 * DAY_MS).toISOString(),
    days: 365,
    disk: 0,
    processes: 0,
    systems: 0,
    vitals: 0,
  },
  sessions: 0,
  shortens: true,
  version: 1,
  ...over,
});
const SHORT = {
  kind: 'window',
  leastDays: 5,
  limit: 'cpu.warningWindowMinutes',
  minutes: 5760,
  system: 'server-1',
} as const;

const open = async (
  first: RetentionRead = retentionOf(),
  {
    change = () => refusal(500, 'unavailable'),
    preview = (days: number): RetentionPreview | undefined => previewOf(days),
    wait = () => undefined,
    reach: held = heldFor(14),
    self = approved,
  }: {
    change?: Answer;
    preview?: (days: number) => RetentionPreview | undefined;
    reach?: RetentionReach;
    self?: () => Response;
    wait?: () => Promise<void> | undefined;
  } = {},
) => {
  const page = pageOf([]);
  const p = await openSettings(
    ({ reach, read }, { item }) => {
      const whole: HubSettingsRead = { ...page.read, retention: read };
      return (
        <HubSettingsContent
          item={item}
          page={{ ...page, reach, read: whole }}
          section="retention"
        />
      );
    },
    { reach: held, read: first },
    {
      answer: async (asked) => {
        if (!asked.path.startsWith('/retention-preview')) {
          return change(asked);
        }
        const body = preview(Number(asked.path.split('=')[1]));
        await wait();
        return body === undefined ? refusal(503, 'unavailable') : Response.json(body);
      },
      path: '/hub/settings/retention?item=raw',
      self,
    },
  );
  return {
    ...p,
    // What was sent, without the previews.
    changes: () => p.asked.filter(({ method }) => method !== 'GET'),
    read: (read: RetentionRead, reach = held) => p.read({ reach, read }),
  };
};

const card = () => document.querySelector('section[aria-label="Retention and storage"]')!;
const field = () => document.querySelector<HTMLInputElement>('[data-retention]')!;
const rested = async () => {
  await Bun.sleep(300);
  await settle();
};
const draft = async (user: UserEvent, days: string) => {
  await press(user, 'Change');
  await fill(user, field(), days);
  await rested();
};
// Past the moment in which a second press of one tap is ignored.
const read = () => Bun.sleep(450);
const stored = (version: number) =>
  Response.json({
    change: record('change_retention'),
    retention: { active: true, problem: null, version },
  });

test('a browser that is not approved reads both windows, the fixed ones and the storage, and gets no control', async () => {
  await open(retentionOf(), { self: reader });
  const list = words(card());
  expect(list).toContain('Raw Vitals');
  expect(list).toContain('14 daysSource: Built-in');
  expect(list).toContain('Job runs90 daysEach job’s latest 14 always stay');
  expect(words(inspector())).toContain('Kept for 14 days');
  expect(words(inspector())).toContain('14,000 readings, back to');
  expect(document.querySelectorAll('section button, section input')).toHaveLength(0);
});

test('a shorter window says what goes and what stays, asks, and sends what was reviewed once', async () => {
  const p = await open(retentionOf(), { change: () => stored(2) });
  await draft(p.user, '7');
  const said = words(dialog());
  expect(said).toContain('1 change not applied');
  expect(said).toContain('193,609 Vitals readings from 6 Systems');
  expect(said).toContain('45,415 Harness process readings');
  expect(said).toContain('Active: 14 days, built-in. From 2 to 90.');
  expect(said).toContain('A longer window later does not bring them back.');

  await press(p.user, 'Keep 7 days…');
  expect(p.changes()).toEqual([]);
  expect(dialogs()).toEqual(['Raw Vitals', expect.stringContaining('Delete raw Vitals before')]);
  // The second press of a double tap lands where the question's button appeared.
  await press(p.user, 'Delete and keep 7 days');
  expect(p.changes()).toEqual([]);
  await read();
  await press(p.user, 'Delete and keep 7 days');
  expect(p.changes()).toEqual([
    {
      body: { edits: [{ field: 'rawVitalsDays', value: 7 }], reviewedAt: NOW, version: 1 },
      method: 'PUT',
      path: '/retention',
    },
  ]);

  await p.read(retentionOf(7, { activeVersion: 2, stored: [windowOf(7)], storedVersion: 2 }));
  expect(dialogs()).toEqual([]);
  expect(notices()).toContain(
    'Raw Vitals are now kept for 7 days.The next prune deletes what is older than 7 days. Until then, setting 14 days again keeps it.',
  );
  const after = words(inspector());
  expect(after).toContain(
    'deletes what is older than 7 days. Until then, a longer window keeps it.',
  );
  expect(after).toContain('Goes at the next prune');
  expect(words(card())).not.toContain('not applied');
});

test('Cancel and Escape leave the question with nothing sent and the draft kept', async () => {
  const p = await open();
  await draft(p.user, '7');
  for (const leave of [() => press(p.user, 'Cancel'), () => p.user.keyboard('{Escape}')]) {
    // oxlint-disable-next-line no-await-in-loop -- one way out after the other.
    await press(p.user, 'Keep 7 days…');
    // oxlint-disable-next-line no-await-in-loop -- as above.
    await leave();
    // oxlint-disable-next-line no-await-in-loop -- as above.
    await settle();
    expect(field().value).toBe('7');
    expect(dialogs()).toEqual(['Raw Vitals']);
  }
  expect(p.changes()).toEqual([]);
});

test('a day in another year says which', async () => {
  const p = await open(retentionOf(), {
    preview: (days) => {
      const body = previewOf(days);
      const cutoff = new Date(AT - 400 * DAY_MS).toISOString();
      return { ...body, rawVitals: { ...body.rawVitals, cutoff } };
    },
  });
  await draft(p.user, '7');
  await press(p.user, 'Keep 7 days…');
  const year = String(new Date(AT - 400 * DAY_MS).getUTCFullYear());
  expect(dialogs().at(-1)).toMatch(new RegExp(`^Delete raw Vitals before .+ ${year} `, 'u'));
});

test.each(['5', ''])(
  'a length typed over with "%s" while the Hub counts is not asked about',
  async (next) => {
    let held: PromiseWithResolvers<void> | undefined;
    const p = await open(retentionOf(), { wait: () => held?.promise });
    await draft(p.user, '7');
    held = Promise.withResolvers<void>();
    await press(p.user, 'Keep 7 days…');
    await fill(p.user, field(), next);
    held.resolve();
    held = undefined;
    await rested();
    expect(dialogs()).toEqual(['Raw Vitals']);
    expect(words(dialog())).toContain('1 change not applied');
  },
);

test('a longer window asks nothing, and says when it is full', async () => {
  const p = await open(retentionOf(), { change: () => stored(2) });
  await draft(p.user, '30');
  expect(words(dialog())).toContain('Nothing is deleted. The window is full on');
  expect(words(dialog())).toContain('does not come back.');
  await press(p.user, 'Keep 30 days');
  expect(p.changes()[0]?.body).toEqual({
    edits: [{ field: 'rawVitalsDays', value: 30 }],
    version: 1,
  });
});

test('a second change of a window replaces the notice of the first', async () => {
  let version = 1;
  const p = await open(retentionOf(), {
    change: () => {
      version += 1;
      return stored(version);
    },
  });
  const keep = async (days: number) => {
    await draft(p.user, String(days));
    await press(p.user, `Keep ${String(days)} days`);
    await p.read(
      retentionOf(days, {
        activeVersion: version,
        stored: [windowOf(days)],
        storedVersion: version,
      }),
    );
  };
  await keep(20);
  expect(notices()).toEqual(['Raw Vitals are now kept for 20 days.']);
  await keep(30);
  expect(notices()).toEqual(['Raw Vitals are now kept for 30 days.']);
});

test('a length that is none, or that is too short for a limit, holds the button and says why', async () => {
  const p = await open(retentionOf(), {
    preview: (days) => previewOf(days, { problems: [SHORT] }),
  });
  await draft(p.user, '200');
  expect(words(dialog())).toContain('Use a whole number of days from 2 to 90.');
  expect(isHeld('Keep it')).toBe(true);

  await fill(p.user, field(), '3');
  await rested();
  expect(words(dialog())).toContain('Too short for server-1’s CPU limit. Keep 5 days or more.');
  expect(words(dialog())).toContain(
    'Not applied. 3 days is too short: server-1 judges CPU over 4 days, so raw Vitals must stay for 5 days or more.',
  );
  expect(shownControl('Condition limits').getAttribute('href')).toContain('/hub/settings/limits');
  expect(isHeld('Keep 3 days…')).toBe(true);
});

test('a change by somebody else is refused, named, and leaves the draft on new counts', async () => {
  const p = await open(retentionOf(), {
    change: () =>
      Response.json({ code: 'stale_version', error: 'x', storedVersion: 2 }, { status: 409 }),
  });
  await draft(p.user, '7');
  await press(p.user, 'Keep 7 days…');
  await read();
  await press(p.user, 'Delete and keep 7 days');
  await p.read(
    retentionOf(10, {
      activeVersion: 2,
      stored: [windowOf(10, { setBy: PHONE })],
      storedVersion: 2,
    }),
  );
  await rested();
  const said = words(dialog());
  expect(said).toContain('Not applied.');
  expect(said).toContain('changed this from 14 to 10 days');
  expect(said).toContain('The counts above are new. Your 7 days is still here.');
  expect(field().value).toBe('7');
  expect(p.asked.filter(({ path }) => path.startsWith('/retention-preview')).length).toBe(3);
});

// One that comes to the length drafted, and one that does not.
test.each([7, 10])(
  'a change to %i days under the open question closes it, is named, and never brings it back',
  async (days) => {
    const p = await open();
    await draft(p.user, '7');
    await press(p.user, 'Keep 7 days…');
    await p.read(
      retentionOf(days, {
        activeVersion: 2,
        stored: [windowOf(days, { setBy: PHONE })],
        storedVersion: 2,
      }),
    );
    const named = `changed this from 14 to ${String(days)} days at`;
    expect(words(dialog())).toContain(named);
    expect(dialogs()).toEqual(['Raw Vitals']);
    await rested();
    expect(dialogs()).toEqual(['Raw Vitals']);
    await fill(p.user, field(), '5');
    await rested();
    expect(dialogs()).toEqual(['Raw Vitals']);
    expect(words(dialog())).toContain(named);
    await press(p.user, 'Keep 5 days…');
    expect(dialogs()).toHaveLength(2);
    expect(p.changes()).toEqual([]);
  },
);

test.each([true, false])(
  'a preview the Hub finds too old is asked for again, and only a new one is called new (%p)',
  async (answers) => {
    let asked = 0;
    const p = await open(retentionOf(), {
      change: () => refusal(409, 'review_required'),
      preview: (days) => {
        asked += 1;
        const { rawVitals } = previewOf(days);
        return asked < 3 || answers
          ? previewOf(days, { rawVitals: { ...rawVitals, samples: asked * 1000 } })
          : undefined;
      },
    });
    await draft(p.user, '7');
    await press(p.user, 'Keep 7 days…');
    await read();
    await press(p.user, 'Delete and keep 7 days');
    const said = words(dialog());
    expect(asked).toBe(3);
    expect(said).toContain('The counts were more than 10 minutes old.');
    expect(said.includes('The ones above are new.')).toBe(answers);
    expect(said.includes('3,000 Vitals readings')).toBe(answers);
    expect(isHeld('Keep 7 days…')).toBe(!answers);
  },
);

test('once the prune has run, the page no longer says that a longer window keeps the history', async () => {
  const p = await open(retentionOf(), { change: () => stored(2) });
  await draft(p.user, '7');
  await press(p.user, 'Keep 7 days…');
  await read();
  await press(p.user, 'Delete and keep 7 days');
  const active = retentionOf(7, { activeVersion: 2, stored: [windowOf(7)], storedVersion: 2 });
  await p.read(active);
  expect(words(inspector())).toContain('a longer window keeps it');

  await p.read({ ...active }, heldFor(7));

  expect(words(inspector())).toContain('Kept for 7 days');
  expect(words(inspector())).not.toContain('a longer window keeps it');
});

test('a lost answer says so, and the page then finds the change', async () => {
  const p = await open(retentionOf(), { change: () => Promise.reject(new Error('gone')) });
  await draft(p.user, '30');
  await press(p.user, 'Keep 30 days');
  expect(words(dialog())).toContain('may or may not have happened');
  await p.read(retentionOf(30, { activeVersion: 2, stored: [windowOf(30)], storedVersion: 2 }));
  expect(notices()).toContain('The answer was lost, but the Hub has the change.');
  expect(dialogs()).toEqual([]);
});

test('a length typed while a change is out stays a draft of what that change stored', async () => {
  const answer = Promise.withResolvers<Response>();
  const p = await open(retentionOf(), { change: () => answer.promise });
  await draft(p.user, '30');
  await press(p.user, 'Keep 30 days');
  await fill(p.user, field(), '31');
  answer.resolve(stored(2));
  await settle();
  // The page still shows what it read before the change, which nobody else made.
  expect(words(dialog())).not.toContain('Somebody else');
  await press(p.user, 'Keep 31 days');
  expect(p.changes()).toHaveLength(1);
  await p.read(retentionOf(30, { activeVersion: 2, stored: [windowOf(30)], storedVersion: 2 }));
  await rested();
  expect(notices()).toEqual(['Raw Vitals are now kept for 30 days.']);
  expect(dialogs()).toEqual(['Raw Vitals']);
  expect(field().value).toBe('31');
  expect(words(dialog())).toContain('1 change not applied');
  expect(words(dialog())).toContain('Active: 30 days');
  expect(words(dialog())).not.toContain('after you read it');
  await press(p.user, 'Keep 31 days');
  expect(p.changes().map(({ body }) => body)).toEqual([
    { edits: [{ field: 'rawVitalsDays', value: 30 }], version: 1 },
    { edits: [{ field: 'rawVitalsDays', value: 31 }], version: 2 },
  ]);
});

test('a length typed while a change is out is not told of that change once the page shows it', async () => {
  const p = await open(retentionOf(), { change: () => Promise.withResolvers<Response>().promise });
  await draft(p.user, '30');
  await press(p.user, 'Keep 30 days');
  await fill(p.user, field(), '31');
  await p.read(retentionOf(30, { activeVersion: 2, stored: [windowOf(30)], storedVersion: 2 }));
  expect(words(dialog())).toContain('Waiting for the Hub');
  expect(words(dialog())).not.toContain('after you read it');
});

test('what somebody else made of a window stays said while the draft is out', async () => {
  const p = await open(retentionOf(), { change: () => Promise.withResolvers<Response>().promise });
  await draft(p.user, '30');
  await p.read(
    retentionOf(21, {
      activeVersion: 2,
      stored: [windowOf(21, { setBy: PHONE })],
      storedVersion: 2,
    }),
  );
  const said = /Phone changed this from 14 to 21 days at .+, after you read it\./u;
  expect(words(dialog())).toMatch(said);
  await press(p.user, 'Keep 30 days');
  await p.read(retentionOf(30, { activeVersion: 3, stored: [windowOf(30)], storedVersion: 3 }));
  expect(words(dialog())).toContain('Waiting for the Hub');
  expect(words(dialog())).toMatch(said);
});

test('a length typed while an answer was being lost outlives the change that the page then finds', async () => {
  const answer = Promise.withResolvers<Response>();
  const p = await open(retentionOf(), { change: () => answer.promise });
  await draft(p.user, '30');
  await press(p.user, 'Keep 30 days');
  await fill(p.user, field(), '31');
  answer.reject(new Error('gone'));
  await settle();
  await p.read(retentionOf(30, { activeVersion: 2, stored: [windowOf(30)], storedVersion: 2 }));
  expect(notices()).toContain('The answer was lost, but the Hub has the change.');
  expect(dialogs()).toEqual(['Raw Vitals']);
  expect(field().value).toBe('31');
});

test('a shorter window cannot be sent while the Hub gives no preview', async () => {
  const p = await open(retentionOf(), { preview: () => undefined });
  await draft(p.user, '7');
  expect(words(dialog())).toContain('The Hub could not say what this would delete');
  expect(isHeld('Keep 7 days…')).toBe(true);
});

test('a stored window that the Hub does not use yet reads as pending', async () => {
  await open(
    retentionOf(14, {
      activeVersion: 1,
      state: 'pending',
      stored: [windowOf(30)],
      storedVersion: 2,
    }),
  );
  expect(words(card())).toContain('14 days');
  expect(words(card())).toContain('A change is pending');
  expect(words(inspector())).toContain('the Hub prunes by the active 14 days, not the stored 30');
});

test('a managed window has no field, says how far it is from full, and is released after a question', async () => {
  const managed = retentionOf(21, { stored: [windowOf(21, { manager: 'fleet-1' })] });
  const p = await open(managed, { change: () => stored(2) });
  expect(field()).toBeNull();
  expect(words(card())).toContain('21 daysManaged by fleet-1');
  expect(words(inspector())).toContain('No readings kept');
  expect(words(inspector())).toContain('The window is full on');

  await press(p.user, 'Release raw Vitals');
  await press(p.user, 'Release the lock');
  expect(p.changes()[0]?.body).toEqual({
    area: 'retention',
    field: 'rawVitalsDays',
    system: null,
    version: 1,
  });
});

test('a Hub that holds nothing yet draws no bars', async () => {
  const none = { bars: [], bytes: 0, oldestAt: null, widthMs: DAY_MS };
  await open(retentionOf(), { reach: { raw: none, rollups: none } });
  expect(words(inspector())).toContain('The Hub holds no readings yet.');
});

test('a browser revoked by its confirmed deletion returns to the editor with the reason and the draft, without the button', async () => {
  let self = approved;
  const p = await open(retentionOf(), {
    change: () => {
      self = () => refusal(401, 'unauthorized');
      return refusal(401, 'unauthorized');
    },
    self: () => self(),
  });
  await draft(p.user, '7');
  await press(p.user, 'Keep 7 days…');
  await read();
  await press(p.user, 'Delete and keep 7 days');
  expect(dialogs()).toEqual(['Raw Vitals']);
  expect(words(dialog())).toContain('This browser is no longer approved, so nothing changed.');
  expect(field().value).toBe('7');
  expect(() => shownControl('Keep 7 days…')).toThrow();
});
