import { afterEach, expect, test } from 'bun:test';

import {
  deliveryTask,
  deliveryTasks,
  draftingOf,
  isFound,
  leftOf,
  typeAddress,
  typeSecret,
  updateDelivery,
} from './delivery-draft.ts';
import { deliveryOf, NOW } from './delivery-testing.ts';

afterEach(() => deliveryTasks.clear());

const READ = deliveryOf();
const drafting = (read = READ) => draftingOf(read, deliveryTask());

test('text that says what is stored is no draft, whatever its closing slash', () => {
  typeAddress(READ, 'channel.server', 'https://ntfy.example/');
  expect(deliveryTask().draft).toBeUndefined();
  typeAddress(READ, 'dashboard', 'https://other.example');
  expect(drafting()).toMatchObject({
    drafted: ['dashboard'],
    input: { dashboard: 'https://other.example' },
    toEnter: [],
  });
});

test('a new server asks for each stored secret, and for none kept in a local file', () => {
  typeAddress(READ, 'channel.server', 'https://b.example');
  expect(drafting().toEnter).toEqual(['topic', 'token']);
  typeSecret(READ, 'topic', 'new-topic');
  typeSecret(READ, 'token', null);
  expect(drafting()).toMatchObject({
    input: { channel: { server: 'https://b.example', token: null, topic: 'new-topic' } },
    toEnter: [],
  });
  const local = deliveryOf({ token: 'not_set', topic: 'local_file' });
  expect(drafting(local).toEnter).toEqual([]);
});

test('a secret entered for one server is not sent once somebody else has changed the server', () => {
  typeSecret(READ, 'topic', 'new-topic');
  const moved = deliveryOf({ server: 'https://b.example', setAt: NOW });
  expect(drafting(moved)).toMatchObject({ drafted: [], input: {}, outdated: ['topic'] });
  expect(drafting(moved).changes.map(({ field }) => field)).toContain('channel.server');
  // One whose path alone changed reads the same.
  const rerouted = deliveryOf({ setAt: NOW });
  expect(drafting(rerouted)).toMatchObject({ drafted: [], input: {}, outdated: ['topic'] });
});

test('what was typed while the Hub answered stays in the draft', () => {
  typeSecret(READ, 'token', 'first');
  const sent = deliveryTask().draft;
  typeSecret(READ, 'token', 'second');
  typeAddress(READ, 'dashboard', 'https://other.example');
  const left = leftOf(deliveryTask().draft, sent, READ.stored);
  expect(left?.secrets.token?.text).toBe('second');
  expect(left?.typed).toEqual({ dashboard: 'https://other.example' });
  expect(leftOf(sent, sent, READ.stored)).toBeUndefined();
});

const lose = () =>
  updateDelivery({ refusal: { error: 'No answer.', kind: 'lost', sent: deliveryTask().draft } });

test('a lost change counts as made once the address it sent is stored, and never while it holds a secret', () => {
  typeAddress(READ, 'dashboard', 'https://other.example/');
  lose();
  expect(isFound(READ, deliveryTask())).toBe(false);
  const after = deliveryOf({ dashboard: 'https://other.example', setAt: NOW });
  expect(isFound(after, deliveryTask())).toBe(true);
  typeSecret(READ, 'token', 'first');
  lose();
  expect(isFound(after, deliveryTask())).toBe(false);
});
