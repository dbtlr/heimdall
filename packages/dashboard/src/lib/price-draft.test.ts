import { expect, test } from 'bun:test';

import type { StoredOverride } from '@heimdall/schema';

import {
  draftAfter,
  draftingOf,
  isOverrideFound,
  isSourceFound,
  newTexts,
  sourceDraftingOf,
  sourceDraftOf,
  textsOf,
} from './price-draft.ts';

const stored = (over: Partial<StoredOverride> = {}): StoredOverride => ({
  cacheRead: 0.4,
  contextWindow: 400_000,
  field: 'override.m@2026-11-15',
  input: 2.5,
  manager: null,
  model: 'm',
  origin: 'set',
  output: 15,
  promptOver: null,
  setAt: '2026-12-02T09:00:00.000Z',
  setBy: { id: '4', kind: 'device', name: 'Office desktop' },
  validFrom: '2026-11-15',
  ...over,
});
const NEW = {
  ...newTexts('2026-12-22', 400_000),
  input: '$9.60',
  output: '36',
  promptOver: '200,000',
};
const added = { base: null, isRemoved: false, texts: NEW };

test('a new override reads numbers as people type them, and says what is still missing', () => {
  const { input, missing, problems } = draftingOf('m', added, [stored()]);
  expect(input).toEqual({
    add: [
      {
        contextWindow: 400_000,
        input: 9.6,
        model: 'm',
        output: 36,
        promptOver: 200_000,
        validFrom: '2026-12-22',
      },
    ],
  });
  expect([missing, problems]).toEqual([[], []]);
  const half = { ...added, texts: { ...NEW, cacheRead: 'free', input: '' } };
  const drafting = draftingOf('m', half, []);
  expect(drafting.missing).toEqual(['input']);
  expect(drafting.problems).toMatchObject([
    { message: 'Give a price of 0 or more.', part: 'cacheRead' },
  ]);
});

const priced = (input: string) => draftingOf('m', { ...added, texts: { ...NEW, input } }, []);

test('a comma separates thousands, and any other use of one is refused', () => {
  expect(priced('1,250.50').entry.input).toBe(1250.5);
  expect(priced('$1,250,000').entry.input).toBe(1_250_000);
  for (const text of ['2,50', '12,5', '0,250', '1250,000', '1,2500', ',250']) {
    expect(priced(text).entry.input).toBeNaN();
    expect(priced(text).problems).toMatchObject([
      { message: 'Give a price of 0 or more.', part: 'input' },
    ]);
  }
});

test('one that starts where another does names it, and a change keeps, moves, or removes its own', () => {
  const texts = { ...NEW, promptOver: '', validFrom: '2026-11-15' };
  expect(draftingOf('m', { ...added, texts }, [stored()]).duplicate?.field).toBe(
    'override.m@2026-11-15',
  );
  const change = { base: stored(), isRemoved: false, texts: { ...textsOf(stored()), input: '3' } };
  expect(draftingOf('m', change, [stored()])).toMatchObject({
    duplicate: undefined,
    input: { change: [{ input: 3, validFrom: '2026-11-15' }] },
    isDrafted: true,
  });
  const moved = { ...change, texts: { ...change.texts, validFrom: '2026-12-01' } };
  expect(draftingOf('m', moved, [stored()]).input).toMatchObject({
    add: [{ validFrom: '2026-12-01' }],
    remove: [{ model: 'm', validFrom: '2026-11-15' }],
  });
  expect(draftingOf('m', { ...change, isRemoved: true }, [stored()]).input).toEqual({
    remove: [{ model: 'm', validFrom: '2026-11-15' }],
  });
  expect(draftingOf('m', { ...change, texts: textsOf(stored()) }, [stored()]).isDrafted).toBe(
    false,
  );
});

test('what somebody else made of an override since is told, and this browser’s own change is not', () => {
  const draft = { base: stored(), isRemoved: false, texts: { ...textsOf(stored()), input: '3' } };
  const theirs = stored({ input: 2, setBy: { id: '5', kind: 'device', name: 'Phone' } });
  expect(draftingOf('m', draft, [theirs], '4').changed).toEqual(theirs);
  expect(draftingOf('m', draft, [stored({ input: 2 })], '4').changed).toBeUndefined();
  expect(draftingOf('m', draft, [], '4').changed).toBeNull();
});

test('a lost change is found only once the stored value is the one that was sent', () => {
  const now = stored({
    cacheRead: undefined,
    field: 'override.m@2026-12-22@200000',
    input: 9.6,
    output: 36,
    promptOver: 200_000,
    validFrom: '2026-12-22',
  });
  expect(isOverrideFound('m', added, [now])).toBe(true);
  expect(isOverrideFound('m', added, [{ ...now, output: 35 }])).toBe(false);
  const removal = { base: stored(), isRemoved: true, texts: textsOf(stored()) };
  expect(isOverrideFound('m', removal, [stored()])).toBe(false);
  expect(isOverrideFound('m', removal, [])).toBe(true);
});

test('what was typed after a change went out stays, as a change of what is stored now', () => {
  expect(draftAfter(added, added, stored())).toBeUndefined();
  const more = { ...added, texts: { ...NEW, cacheRead: '1' } };
  expect(draftAfter(more, added, stored())).toEqual({ ...more, base: stored() });
});

const sourceAt = (url: string): Parameters<typeof sourceDraftingOf>[0] => ({
  source: {
    active: null,
    fetchedModels: 0,
    lastFetchAt: null,
    origin: 'stored',
    pass: 'ok',
    stored: {
      manager: null,
      origin: 'set',
      setAt: '2026-12-02T09:00:00.000Z',
      setBy: null,
      value: { kind: 'list', url },
    },
  },
});

test('a source is a draft once it differs, and an address with a hidden query is typed anew', () => {
  const read = sourceAt('https://prices.example/l.json?…');
  const draft = sourceDraftOf(read.source.stored);
  expect(draft).toMatchObject({ address: '', choice: 'list' });
  const task = { isEditing: true, isPending: false };
  expect(sourceDraftingOf(read, { ...task, draft }).isDrafted).toBe(false);
  expect(sourceDraftingOf(read, { ...task, draft: { ...draft, choice: 'off' } })).toMatchObject({
    isDrafted: true,
    source: 'off',
  });
  const typed = { ...draft, address: 'https://u:p@prices.example/' };
  expect(sourceDraftingOf(read, { ...task, draft: typed }).problems).toHaveLength(1);
  for (const address of ['off', 'litellm', 'prices.example']) {
    const word = sourceDraftingOf(read, { ...task, draft: { ...draft, address } });
    expect(word.problems).toHaveLength(1);
  }
  const sent = { ...draft, address: 'https://b.example/l.json' };
  expect(isSourceFound(read, sent)).toBe(false);
  expect(isSourceFound(sourceAt('https://b.example/l.json'), sent)).toBe(true);
});
