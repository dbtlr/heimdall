import { expect, test } from 'bun:test';

import {
  ChangeDeliverySettingsInputSchema,
  readAddress,
  secretsToEnter,
  shownAddress,
} from './delivery-settings.ts';

test('an address is http or https without a credential, and is stored with a closing slash', () => {
  expect(readAddress(' https://ntfy.example ')).toBe('https://ntfy.example/');
  expect(readAddress('http://hub.example/heimdall')).toBe('http://hub.example/heimdall/');
  for (const refused of [
    'ftp://ntfy.example',
    'ntfy.example',
    'https://user:pass@ntfy.example',
    'https://ntfy.example/?auth=abc',
    'https://ntfy.example/#abc',
  ]) {
    expect(readAddress(refused)).toBeUndefined();
  }
});

test('a server is shown without a credential or its path, where a topic is often pasted', () => {
  expect(shownAddress('channel.server', 'https://user:pass@ntfy.example/')).toBe(
    'https://ntfy.example',
  );
  expect(shownAddress('channel.server', 'https://ntfy.example/my-topic/')).toBe(
    'https://ntfy.example/…',
  );
  expect(shownAddress('dashboard', 'https://hub.example/heimdall/')).toBe(
    'https://hub.example/heimdall',
  );
  expect(shownAddress('channel.server', 'my-topic')).toBe('not an address');
});

test('a new server needs each secret the channel has, and the same one needs none', () => {
  const from = 'https://a.example/';
  const held = ['topic', 'token'] as const;
  expect(secretsToEnter({ from, given: [], held, to: 'https://b.example/' })).toEqual([...held]);
  expect(secretsToEnter({ from, given: ['topic'], held, to: 'https://b.example/' })).toEqual([
    'token',
  ]);
  expect(secretsToEnter({ from, given: [], held, to: from })).toEqual([]);
  expect(secretsToEnter({ from: null, given: [], held: [], to: from })).toEqual([]);
});

test('a malformed change is refused without what was typed, key or value', () => {
  for (const input of [
    { channel: { tk_s3cret: 1 }, version: 1 },
    { channel: { token: { tk_s3cret: true } }, version: 1 },
    { channel: { token: ['tk_s3cret'] }, version: 1 },
    { tk_s3cret: 'x', version: 1 },
    { channel: 'tk_s3cret', version: 'tk_s3cret' },
  ]) {
    const messages = ChangeDeliverySettingsInputSchema.safeParse(input).error?.issues.map(
      ({ message, path }) => `${path.join('.')}: ${message}`,
    );
    expect(messages?.length).toBeGreaterThan(0);
    expect(messages?.join(' ')).not.toContain('tk_s3cret');
  }
});
