import { afterEach, expect, test } from 'bun:test';

import type { PricesRead } from '@heimdall/schema';
import type { UserEvent } from '@testing-library/user-event';

import { DESK, NOW, PHONE } from '../lib/limit-testing.ts';
import { modelTasks, sourceTasks } from '../lib/price-draft.ts';
import { modelItem, unlistedItem } from '../lib/price-items.ts';
import { at, MODEL, overrideOf, pricesOf, pricesPage } from '../lib/price-testing.ts';
import { HubSettingsContent } from './hub-settings.tsx';
import { approvedAs, control, fill, reader, record, refusal } from './routed-dom.tsx';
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
afterEach(() => {
  modelTasks.clear();
  sourceTasks.clear();
});

const approved = approvedAs('Office desktop', DESK.id);
const addressOf = (item: string) =>
  `/hub/settings/prices?${new URLSearchParams({ item }).toString()}`;

// The prices section over a Hub that answers with `answer`.
const open = (
  first: PricesRead = pricesOf(),
  {
    item = modelItem(MODEL),
    self = approved,
    ...rest
  }: { answer?: Answer; item?: string; self?: () => Response } = {},
) =>
  openSettings(
    (read, { item: chosen }) => (
      <HubSettingsContent item={chosen} page={pricesPage(read)} section="prices" />
    ),
    first,
    { path: addressOf(item), self, ...rest },
  );

const card = () => document.querySelector('section[aria-label="Prices"]')!;
const rowOf = (name: string) =>
  words([...card().querySelectorAll('li')].find((each) => words(each).startsWith(name)));
const field = (part: string) => {
  const found = document.querySelector<HTMLInputElement>(`[data-price="${part}"]`);
  if (found === null) {
    throw new Error(`No field for ${part}.`);
  }
  return found;
};
const under = (part: string) => words(field(part).closest('[data-slot="field"]'));
const bars = () =>
  [...dialog().querySelectorAll('[data-bar]')].map((bar) => bar.getAttribute('data-bar'));
const stored = (version: number) =>
  Response.json({
    change: record('change_prices'),
    prices: { active: true, problem: null, version },
  });

const PENDING = at(4, { activeVersion: 3, state: 'pending' });
const OWN_LIST = { kind: 'list' as const, url: 'https://prices.example/l.json' };
const TIER = { input: 9.6, output: 36, promptOver: 200_000, validFrom: '2026-12-22' };
const typeTier = async (user: UserEvent) => {
  await press(user, 'Add an override');
  await fill(user, field('promptOver'), '200,000');
  await fill(user, field('input'), '9.60');
  await fill(user, field('output'), '$36');
};

test('a browser that is not approved sees prices, origins and locks, and no control', async () => {
  await open(pricesOf([overrideOf({ manager: 'provisioner' })]), { self: reader });
  expect(words(card())).toContain('$4.80 in, $24.00 out1 overrideManaged by provisioner');
  expect(words(card())).toContain('Unpriced96 requests have no price from any source.');
  expect(words(card())).toContain('LiteLLM’s public list');
  expect(words(inspector())).toContain('From 1 Dec 2026, all prompts');
  expect(document.querySelectorAll('section button, section input')).toHaveLength(0);
});

test('a tiered override is drawn on the history before it is sent, and goes out as one change', async () => {
  const p = await open(pricesOf(), { answer: () => stored(4) });
  await typeTier(p.user);

  expect(bars()).toContain('draft');
  expect(words(dialog())).toContain('Draft: $9.60 in, $36 out');
  expect(words(dialog())).toContain('No fetched price at this tier. All-prompt prices apply.');
  expect(words(dialog())).toContain('1 new override not applied');
  await press(p.user, 'Add override from 22 Dec');
  expect(p.asked).toEqual([
    {
      body: { add: [{ ...TIER, contextWindow: 1_000_000, model: MODEL }], version: 3 },
      method: 'PUT',
      path: '/prices',
    },
  ]);

  await p.read(
    pricesOf([overrideOf(), overrideOf(TIER)], {
      ...at(4),
      latest: {
        at: '2026-12-22T14:36:00.000Z',
        fields: [overrideOf(TIER).field],
        removed: [],
        setBy: DESK,
      },
      recalculation: { failed: 0, sessions: 9800, waiting: 9490 },
    }),
  );
  expect(notices()).toContain('Override from 22 Dec 2026 for prompts over 200,000 tokens.');
  expect(dialogs()).toEqual([]);
  expect(document.querySelector('[data-bar="draft"]')).toBeNull();
  // The change is active, and apart from that the totals still follow.
  expect(words(card())).toContain('Active');
  expect(words(card())).toContain('Session totals recalculating310 of 9,800 Sessions.');
});

test('an override where another starts is refused on both fields before it is sent, and leads to that one', async () => {
  const p = await open();
  await press(p.user, 'Add an override');
  await fill(p.user, field('validFrom'), '2026-12-01');
  await fill(p.user, field('input'), '4');
  await fill(p.user, field('output'), '20');
  await press(p.user, 'Add override from 1 Dec');

  expect(p.asked).toEqual([]);
  expect(words(dialog())).toContain(
    `Not applied. ${MODEL} already has an override from 1 Dec 2026 for all prompts.`,
  );
  expect(under('validFrom')).toContain('Same day as an existing override');
  expect(under('promptOver')).toContain('Same tier as that override');
  await press(p.user, 'Change the existing override');
  expect(field('input').value).toBe('$4.80');
  expect(dialogs()).toEqual(['Change the override from 1 Dec 2026 for all prompts']);
  await press(p.user, 'Close');
  expect(words(card())).toContain('1 new override not applied');
});

test('a price that is not one is marked where it stands, and so is what the Hub names', async () => {
  const p = await open(pricesOf(), {
    answer: () =>
      Response.json(
        {
          code: 'invalid_settings',
          error: 'x',
          problems: [
            {
              field: 'f',
              kind: 'value',
              message: 'The Hub says so.',
              part: 'output',
              system: null,
            },
          ],
        },
        { status: 400 },
      ),
  });
  await press(p.user, 'Add an override');
  expect(isHeld('Add override from 22 Dec')).toBe(true);
  await fill(p.user, field('input'), '-2');
  expect(words(dialog())).toContain('Give the output price.');
  await fill(p.user, field('output'), '9');
  await press(p.user, 'Add override from 22 Dec');
  expect(p.asked).toEqual([]);
  expect(words(dialog())).toContain('Not applied. Check the input price.');
  expect(under('input')).toContain('Give a price of 0 or more.');
  await fill(p.user, field('input'), '2');
  await press(p.user, 'Add override from 22 Dec');
  expect(under('output')).toContain('The Hub says so.');
  expect(field('input').value).toBe('2');
});

test('removing an override is a draft on the history, and sent as a removal', async () => {
  const p = await open(pricesOf(), { answer: () => stored(4) });
  await press(p.user, 'Change the override from 1 Dec 2026 for all prompts');
  await press(p.user, 'Remove this override');
  expect(words(dialog())).toContain('Removed, once this applies.');
  expect(document.activeElement?.textContent).toBe('Keep the override');
  await press(p.user, 'Keep the override');
  expect(document.activeElement?.textContent).toBe('Remove this override');
  await press(p.user, 'Remove this override');
  expect(words(dialog())).toContain('1 change not applied');
  await press(p.user, 'Remove override from 1 Dec');
  expect(p.asked[0]?.body).toEqual({
    remove: [{ model: MODEL, validFrom: '2026-12-01' }],
    version: 3,
  });
  await p.read(pricesOf([], at(4)));
  expect(notices()).toContain('The override from 1 Dec 2026 for all prompts is removed.');
  expect(words(card())).toContain('$5.00 in, $25.00 outFetched');
});

test('what is typed while the Hub answers stays, as a change of the override it stored', async () => {
  const answer = Promise.withResolvers<Response>();
  const p = await open(pricesOf(), { answer: () => answer.promise });
  await typeTier(p.user);
  await press(p.user, 'Add override from 22 Dec');
  await fill(p.user, field('cacheRead'), '0.96');
  answer.resolve(stored(4));
  await settle();
  await p.read(pricesOf([overrideOf(), overrideOf(TIER)], at(4)));

  expect(words(dialog())).toContain('1 change not applied');
  expect(field('cacheRead').value).toBe('0.96');
  expect(notices()[0]).toStartWith('Override from 22 Dec 2026');
  await press(p.user, 'Change override from 22 Dec');
  expect(p.asked.at(-1)?.body).toMatchObject({
    change: [{ cacheRead: 0.96, input: 9.6 }],
    version: 4,
  });
});

test('a lost answer keeps the draft until the page shows the very price that was sent', async () => {
  const p = await open(pricesOf(), {
    answer: () => {
      throw new TypeError('network');
    },
  });
  await typeTier(p.user);
  await press(p.user, 'Add override from 22 Dec');
  await p.read(pricesOf([overrideOf(), overrideOf({ ...TIER, input: 9 })], at(4)));
  expect(words(dialog())).toContain('1 new override not applied');
  await p.read(pricesOf([overrideOf(), overrideOf(TIER)], at(4)));
  expect(notices()).toContain('The answer was lost, but the Hub has the change.');
  expect(dialogs()).toEqual([]);
  expect(words(card())).not.toContain('not applied');
});

test('another person’s change of the override being edited says who, when and from what', async () => {
  const p = await open(pricesOf(), {
    answer: () =>
      Response.json({ code: 'stale_version', error: 'x', storedVersion: 5 }, { status: 409 }),
  });
  await press(p.user, 'Change the override from 1 Dec 2026 for all prompts');
  await fill(p.user, field('input'), '4.50');
  const theirs = overrideOf({ input: 4.2, setAt: NOW, setBy: PHONE });
  await p.read(
    pricesOf([theirs], {
      ...at(4),
      latest: { at: NOW, fields: [theirs.field], removed: [], setBy: PHONE },
    }),
  );
  expect(words(dialog())).toMatch(
    /Phone changed this override at .*, from \$4\.80 in, \$24\.00 out to \$4\.20 in, \$24\.00 out\. Your draft is kept\./u,
  );
  expect(field('input').value).toBe('4.50');
  await press(p.user, 'Change override from 1 Dec');
  expect(p.asked[0]?.body).toMatchObject({ change: [{ input: 4.5 }], version: 4 });
  // The page showed Phone's change before this went out, so another one refused it.
  expect(words(dialog())).toContain('Not applied. Prices changed after this page read them.');
  await p.read(
    pricesOf([theirs], {
      ...at(5),
      latest: { at: '2026-12-22T14:45:00.000Z', fields: ['source'], removed: [], setBy: PHONE },
    }),
  );
  expect(words(dialog())).toMatch(/Not applied\. Phone changed prices at .*: The price source\./u);
});

test('an override removed under its open form says who and when, in a line that was there to hear it from', async () => {
  const p = await open();
  await press(p.user, 'Change the override from 1 Dec 2026 for all prompts');
  await fill(p.user, field('input'), '4.50');
  const notice = dialog().querySelector('p[role="status"]')!;
  expect(notice.textContent).toBe('');
  field('input').focus();
  const { field: gone } = overrideOf();
  await p.read(
    pricesOf([], { ...at(4), latest: { at: NOW, fields: [], removed: [gone], setBy: PHONE } }),
  );
  expect(notice.isConnected).toBe(true);
  expect(words(notice)).toMatch(/^Phone removed this override at \d\d:\d\d, after you began\./u);
  expect(document.activeElement === field('input')).toBe(true);
});

test('what somebody else made of an override stays said while the draft is out', async () => {
  const p = await open(pricesOf(), { answer: () => Promise.withResolvers<Response>().promise });
  await press(p.user, 'Change the override from 1 Dec 2026 for all prompts');
  await fill(p.user, field('input'), '4.50');
  await p.read(pricesOf([], at(4)));
  expect(words(dialog())).toContain('Somebody else removed this override');
  await press(p.user, 'Change override from 1 Dec');
  expect(words(dialog())).toContain('Waiting for the Hub');
  expect(words(dialog())).toContain('Somebody else removed this override');
});

test('a removal that the page shows before its editor closes is not put down to somebody else', async () => {
  const p = await open(pricesOf(), { answer: () => Promise.withResolvers<Response>().promise });
  await press(p.user, 'Change the override from 1 Dec 2026 for all prompts');
  await press(p.user, 'Remove this override');
  await press(p.user, 'Remove override from 1 Dec');
  await p.read(pricesOf([], at(4)));
  expect(words(dialog())).toContain('Waiting for the Hub');
  expect(words(dialog())).not.toContain('Somebody else removed this override');
});

test('a closed draft of an override that somebody removed is listed with who did, and can be taken out', async () => {
  const p = await open();
  await press(p.user, 'Change the override from 1 Dec 2026 for all prompts');
  await fill(p.user, field('input'), '4.50');
  await press(p.user, 'Close');
  await p.read(pricesOf([], at(4)));
  expect(words(inspector())).toContain('Somebody else removed this override.');
  expect(words(inspector())).toContain('Your draft of $4.50 in, $24 out cannot apply');
  await press(p.user, 'Take it out');
  expect(words()).not.toContain('not applied');
  expect(document.activeElement === document.querySelector('h2[tabindex="-1"]')).toBe(true);
});

test.each(['closed', 'open'])(
  'a drafted removal, its form %s, goes with the override once somebody else removed it',
  async (form) => {
    const p = await open();
    await press(p.user, 'Change the override from 1 Dec 2026 for all prompts');
    await press(p.user, 'Remove this override');
    if (form === 'closed') {
      await press(p.user, 'Close');
    }
    await p.read(pricesOf([], at(4)));
    expect(words()).not.toContain('not applied');
    expect(modelTasks.get(MODEL)?.drafts).toEqual({});
    expect(dialogs()).toEqual([]);
    if (form === 'open') {
      expect(notices()).toContain('Somebody else has removed this override already.');
    }
  },
);

test('a decimal comma is refused on its field, and no price is drafted from it', async () => {
  const p = await open();
  await press(p.user, 'Add an override');
  await fill(p.user, field('input'), '2,50');
  await fill(p.user, field('output'), '12,5');
  expect(words(dialog())).toContain('Draft: New price');
  expect(words(dialog())).not.toMatch(/\$250|\$125/u);
  await press(p.user, 'Add override from 22 Dec');
  expect(p.asked).toEqual([]);
  expect(under('input')).toContain('Give a price of 0 or more.');
  expect(under('output')).toContain('Give a price of 0 or more.');
});

test('an override marks a draft that was left, and none once the price was typed back', async () => {
  const p = await open();
  await press(p.user, 'Change the override from 1 Dec 2026 for all prompts');
  await fill(p.user, field('input'), '4.50');
  await press(p.user, 'Close');
  expect(words(inspector())).toContain('1 change not applied');
  await press(p.user, 'Change the override from 1 Dec 2026 for all prompts');
  await fill(p.user, field('input'), '4.80');
  await press(p.user, 'Close');
  expect(words(inspector())).not.toContain('not applied');
});

test('a drafted price names the active value under it, and the stored one while a change is pending', async () => {
  const p = await open();
  await press(p.user, 'Change the override from 1 Dec 2026 for all prompts');
  await fill(p.user, field('input'), '4.50');
  expect(under('input')).toContain('Active: $4.80');
  await p.read(
    pricesOf([overrideOf({ input: 4.6 })], {
      ...at(4, { activeVersion: 3, state: 'pending' }),
      used: [overrideOf()],
    }),
  );
  expect(under('input')).toContain('Stored: $4.60');
});

test('a tier under which another one is in use says that that one’s price applies', async () => {
  const p = await open(pricesOf([overrideOf({ promptOver: 200_000 })]));
  await press(p.user, 'Add an override');
  await fill(p.user, field('promptOver'), '272,000');
  expect(words(dialog())).toContain(
    'No fetched price at this tier. Prices for prompts over 200,000 tokens apply.',
  );
});

test('a tier that nothing prices says so', async () => {
  const p = await open(pricesOf(), { item: modelItem('local-coder-30b') });
  await press(p.user, 'Add an override');
  await fill(p.user, field('promptOver'), '200000');
  expect(words(dialog())).toContain('No fetched price at this tier. No source prices it today.');
});

test('the source is chosen from three, and an address is asked for only by another list', async () => {
  const p = await open(pricesOf(), { answer: () => stored(4), item: 'source' });
  await press(p.user, 'Change price source');
  expect(document.querySelector('[data-price="source"]')).toBeNull();
  await p.user.click(document.querySelectorAll('[role="radio"]')[1]!);
  await settle();
  expect(isHeld('Set price source')).toBe(true);
  await fill(p.user, field('source'), 'https://u:p@prices.example/l.json');
  await press(p.user, 'Set price source');
  expect(p.asked).toEqual([]);
  expect(under('source')).toContain('without a user name or password');
  await fill(p.user, field('source'), 'off');
  await press(p.user, 'Set price source');
  expect(p.asked).toEqual([]);
  expect(under('source')).toContain('Give an http or https address');
  await fill(p.user, field('source'), 'https://prices.example/l.json');
  await press(p.user, 'Set price source');
  expect(p.asked[0]?.body).toEqual({ source: 'https://prices.example/l.json', version: 3 });
  const { source } = pricesOf();
  const value = { kind: 'list' as const, url: 'https://prices.example/l.json' };
  await p.read(
    pricesOf(undefined, {
      ...at(4),
      source: {
        ...source,
        active: value,
        origin: 'stored',
        stored: { manager: null, origin: 'set', setAt: NOW, setBy: DESK, value },
      },
    }),
  );
  expect(notices()).toContain('The Hub fetches prices.example.');
  expect(words(card())).toContain('https://prices.example/l.json');
});

test('a managed override has no Change, its neighbor does, and a release names that one', async () => {
  const held = overrideOf({ manager: 'provisioner' });
  const p = await open(pricesOf([held, overrideOf(TIER)]), {
    answer: () =>
      Response.json({
        change: record('release_setting'),
        prices: { active: true, problem: null, version: 4 },
      }),
  });
  expect(() => control('Change the override from 1 Dec 2026 for all prompts')).toThrow();
  expect(
    control('Change the override from 22 Dec 2026 for prompts over 200,000 tokens'),
  ).toBeDefined();
  await press(p.user, 'Release the override from 1 Dec 2026 for all prompts');
  await press(p.user, 'Release the lock');
  expect(p.asked[0]?.body).toEqual({ area: 'prices', field: held.field, system: null, version: 3 });
});

test('an override locked while its form is open shows its value and manager and no field, and its draft can be taken out', async () => {
  const p = await open();
  await press(p.user, 'Change the override from 1 Dec 2026 for all prompts');
  await fill(p.user, field('input'), '4.50');
  await p.read(pricesOf([overrideOf({ manager: 'provisioner' })], at(4)));
  expect(dialog().querySelectorAll('input')).toHaveLength(0);
  expect(words(dialog())).toContain('$4.80 in, $24.00 out Managed by provisioner');
  expect(words(dialog())).toContain('Your draft of $4.50 in, $24 out cannot apply');
  await press(p.user, 'Take it out');
  expect(words()).not.toContain('not applied');
  expect(words()).not.toContain('cannot apply');
});

const sourceAt = (
  value: NonNullable<PricesRead['source']['stored']>['value'],
  { active = value, manager = null }: { active?: typeof value; manager?: string | null } = {},
) => ({
  source: {
    ...pricesOf().source,
    active,
    origin: 'stored' as const,
    stored: { manager, origin: 'set' as const, setAt: NOW, setBy: DESK, value },
  },
});

test('a price source locked while it is edited shows no choice, and its draft can be taken out', async () => {
  const p = await open(pricesOf(), { item: 'source' });
  await press(p.user, 'Change price source');
  await p.user.click(document.querySelectorAll('[role="radio"]')[2]!);
  await settle();
  await p.read(
    pricesOf(undefined, { ...at(4), ...sourceAt(OWN_LIST, { manager: 'provisioner' }) }),
  );
  expect(dialog().querySelectorAll('[role="radio"], input')).toHaveLength(0);
  expect(words(dialog())).toContain('https://prices.example/l.json Managed by provisioner');
  expect(words(dialog())).toContain('Your draft of Off cannot apply');
  await press(p.user, 'Take it out');
  expect(words()).not.toContain('not applied');
});

test('a source or an override that is not the active one is marked on its row, and its setter is not credited with the active one', async () => {
  await open(
    pricesOf([overrideOf({ cacheRead: 0.6 })], {
      ...PENDING,
      ...sourceAt({ kind: 'off' }, { active: OWN_LIST }),
      used: [overrideOf({ cacheRead: 0.48 })],
    }),
  );
  for (const name of ['Price source', MODEL]) {
    expect(rowOf(name)).toContain('A change is pending');
    expect(rowOf(name)).not.toContain('Office desktop');
  }
  expect(rowOf('Price source')).toContain('l.jsonSource: Stored');
  expect(rowOf(MODEL)).toContain('1 overrideSource: Stored');
});

const HIDDEN = { kind: 'list' as const, url: 'https://prices.example/l.json?…' };
const rotated = (setAt: string, setBy: typeof DESK | typeof PHONE) => {
  const { source } = sourceAt(HIDDEN);
  return { source: { ...source, stored: { ...source.stored, setAt, setBy } } };
};

test('a pending list address that differs only in its hidden query is marked, and its setter not credited', async () => {
  await open(pricesOf(undefined, { ...PENDING, ...rotated(NOW, PHONE) }), { item: 'source' });
  expect(rowOf('Price source')).toContain('A change is pending');
  expect(rowOf('Price source')).toContain('Source: Stored');
  expect(words()).not.toContain('Set by Phone');
});

test('a list address with a hidden query that the Hub uses keeps its setter while another setting is pending', async () => {
  await open(pricesOf(undefined, { ...PENDING, ...rotated('2026-12-02T09:00:00.000Z', DESK) }));
  expect(rowOf('Price source')).not.toContain('A change is pending');
  expect(rowOf('Price source')).toContain('Set by Office desktop');
});

test('another person’s change of only the hidden query is told under an open draft of the source', async () => {
  const p = await open(pricesOf(undefined, rotated('2026-12-02T09:00:00.000Z', DESK)), {
    item: 'source',
  });
  await press(p.user, 'Change price source');
  await p.user.click(document.querySelectorAll('[role="radio"]')[2]!);
  await settle();
  const notice = dialog().querySelector('p[role="status"]')!;
  expect(notice.textContent).toBe('');
  await p.read(pricesOf(undefined, { ...at(4), ...rotated(NOW, PHONE) }));
  expect(notice.isConnected).toBe(true);
  expect(words(notice)).toMatch(
    /^Phone changed the price source at .*, to another query of https:\/\/prices\.example\/l\.json\?…\. Your draft is kept\./u,
  );
});

const sourceBy = (
  value: PricesRead['source']['active'] & object,
  setBy: typeof DESK | typeof PHONE,
) => {
  const { source } = sourceAt(value);
  return { source: { ...source, stored: { ...source.stored, setBy } } };
};
const choose = async (user: UserEvent, choice: number) => {
  await user.click(document.querySelectorAll('[role="radio"]')[choice]!);
  await settle();
};

test('another person’s change from the built-in list says that it was that list', async () => {
  const p = await open(pricesOf(), { item: 'source' });
  await press(p.user, 'Change price source');
  await choose(p.user, 1);
  await p.read(pricesOf(undefined, { ...at(4), ...sourceBy({ kind: 'off' }, PHONE) }));
  expect(words(dialog())).toMatch(
    /Phone changed the price source at .*, from LiteLLM’s public list to Off, no list is fetched\./u,
  );
});

test('after this browser’s own save, another person’s change is told from what it saved', async () => {
  const answer = Promise.withResolvers<Response>();
  const p = await open(pricesOf(), { answer: () => answer.promise, item: 'source' });
  await press(p.user, 'Change price source');
  await choose(p.user, 1);
  await fill(p.user, field('source'), 'https://prices.example/l.json?key=example');
  await press(p.user, 'Set price source');
  await fill(p.user, field('source'), 'https://prices.example/next.json');
  answer.resolve(stored(4));
  await settle();
  await p.read(pricesOf(undefined, { ...at(4), ...sourceBy(HIDDEN, DESK) }));
  expect(words(dialog())).not.toContain('Your draft is kept');
  await p.read(pricesOf(undefined, { ...at(5), ...sourceBy({ kind: 'off' }, PHONE) }));
  expect(words(dialog())).toMatch(
    /Phone changed the price source at .*, from https:\/\/prices\.example\/l\.json\?… to Off, no list is fetched\./u,
  );
});

test('an address typed while the answer was lost stays, with its form, once the page shows the change', async () => {
  const answer = Promise.withResolvers<Response>();
  const p = await open(pricesOf(), { answer: () => answer.promise, item: 'source' });
  await press(p.user, 'Change price source');
  await choose(p.user, 2);
  await press(p.user, 'Turn fetching off');
  await choose(p.user, 1);
  await fill(p.user, field('source'), OWN_LIST.url);
  answer.reject(new TypeError('network'));
  await settle();
  await p.read(pricesOf(undefined, { ...at(4), ...sourceBy({ kind: 'off' }, DESK) }));
  expect(notices()).toContain('The answer was lost, but the Hub has the change.');
  expect(field('source').value).toBe(OWN_LIST.url);
  expect(words(dialog())).toContain('1 change not applied');
});

test('a refusal after a lock alone does not blame whoever set a price before it', async () => {
  const setAt = '2026-12-02T09:00:00.000Z';
  const latest = { at: setAt, fields: ['source'], removed: [], setBy: DESK };
  const p = await open(pricesOf([overrideOf({ setAt })], { latest }), {
    answer: () =>
      Response.json({ code: 'stale_version', error: 'x', storedVersion: 4 }, { status: 409 }),
    item: 'source',
  });
  await press(p.user, 'Change price source');
  await p.user.click(document.querySelectorAll('[role="radio"]')[2]!);
  await settle();
  await press(p.user, 'Turn fetching off');
  await p.read(pricesOf([overrideOf({ manager: 'provisioner', setAt })], { ...at(4), latest }));
  expect(words(dialog())).toContain('Not applied. Prices changed after this page read them.');
});

test('while another setting is pending, one that is active keeps its setter and has no mark', async () => {
  await open(pricesOf([overrideOf({ cacheRead: 0.6 })], { ...PENDING, ...sourceAt(OWN_LIST) }));
  for (const name of ['Price source', MODEL]) {
    expect(rowOf(name)).not.toContain('A change is pending');
    expect(rowOf(name)).toContain('Set by Office desktop');
  }
});

test('a model that the page has not read is read by its own address, and never called unpriced before that', async () => {
  const p = await open(pricesOf(), { item: modelItem('gpt-5') });
  expect((p.router.state.location.search as { item?: string }).item).toBe(unlistedItem('gpt-5'));
  expect(words(inspector())).not.toContain('No source prices this model');
  const read = pricesOf();
  const gpt = { ...read.models[0]!, history: read.models[0]!.current, model: 'gpt-5' };
  await p.read({ ...read, models: [...read.models, gpt] });
  expect(words(inspector())).toContain('$4.80 in, $24 out, in use');
});

test('a model that no Session used is asked for in a dialog, and opens its editor in an address that keeps its dots and slashes', async () => {
  const p = await open();
  await press(p.user, 'Price another model');
  expect(dialogs()).toEqual(['Price another model']);
  await fill(p.user, field('model'), 'vendor/coder.30b-20261201');
  await press(p.user, 'Price this model');
  expect(under('model')).toContain('Name the model without a date suffix.');
  await fill(p.user, field('model'), 'vendor/coder.30b');
  await press(p.user, 'Price this model');
  expect((p.router.state.location.search as { item?: string }).item).toBe(
    unlistedItem('vendor/coder.30b'),
  );
  expect(dialogs()).toEqual(['New override for vendor/coder.30b']);
  const read = pricesOf();
  const unused = { ...read.models[1]!, model: 'vendor/coder.30b', requests: 0 };
  await p.read({ ...read, models: [...read.models, unused] });
  expect(words(inspector())).toContain('No source prices this model');
  expect(field('validFrom').value).toBe('2026-12-22');
});

test('a browser revoked while it names a model reads why, and loses the button', async () => {
  const p = await open();
  await press(p.user, 'Price another model');
  p.hub.self = () => refusal(401, 'unauthorized');
  await p.askAgain();
  await settle();
  expect(words(dialog())).toContain('This browser is no longer approved');
  expect(() => shownControl('Price this model')).toThrow();
});

test('a browser revoked while it edits keeps what it typed and the reason, without the button that applies', async () => {
  let self = approved;
  const p = await open(pricesOf(), {
    answer: () => refusal(401, 'unauthorized'),
    self: () => self(),
  });
  await press(p.user, 'Change the override from 1 Dec 2026 for all prompts');
  await fill(p.user, field('input'), '4.20');
  self = () => refusal(401, 'unauthorized');
  await press(p.user, 'Change override from 1 Dec');
  expect(words(dialog())).toContain('This browser is no longer approved, so nothing changed.');
  expect(field('input').value).toBe('4.20');
  expect(() => shownControl('Change override from 1 Dec')).toThrow();
  await press(p.user, 'Close');
  expect(inspector().querySelectorAll('button, input')).toHaveLength(0);
  expect(words(card())).not.toContain('not applied');
});

test('a browser revoked while it changes the source hears why too', async () => {
  let self = approved;
  const p = await open(pricesOf(), {
    answer: () => refusal(401, 'unauthorized'),
    item: 'source',
    self: () => self(),
  });
  await press(p.user, 'Change price source');
  const off = [...document.querySelectorAll<HTMLElement>('[role="radio"]')].at(-1);
  await p.user.click(off ?? document.body);
  await settle();
  self = () => refusal(401, 'unauthorized');
  await press(p.user, 'Turn fetching off');
  expect(() => shownControl('Turn fetching off')).toThrow();
  expect(words(dialog())).toContain('This browser is no longer approved, so nothing changed.');
});

test('a pending change says so apart from the prices still in use, and holds the next one back', async () => {
  await open(
    pricesOf([overrideOf(), overrideOf(TIER)], {
      ...at(4, { activeVersion: 3, state: 'pending' }),
      used: [overrideOf()],
    }),
  );
  expect(words(card())).toContain('The Hub has not confirmed this change.');
  expect(words(card())).toContain('A change is pending');
  expect(words(card())).not.toContain('$9.60');
  expect(() => control('Add an override')).toThrow();
});
