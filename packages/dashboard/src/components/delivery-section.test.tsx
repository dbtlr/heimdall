import { afterEach, expect, test } from 'bun:test';

import type { DeliveryRead } from '../lib/delivery-draft.ts';
import { deliveryTasks } from '../lib/delivery-draft.ts';
import { deliveryOf, deliveryPage, notSetUp, NOW } from '../lib/delivery-testing.ts';
import { DESK, PHONE } from '../lib/limit-testing.ts';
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
  words,
} from './settings-dom.tsx';
import { settle, useDocument } from './ui/test-dom.ts';

useDocument();
afterEach(() => deliveryTasks.clear());

const approved = approvedAs('Office desktop', DESK.id);
const TOKEN = 'tk_s3cret';
const TOPIC = 'phone-Zq81';

// The delivery section over a Hub that answers with `answer`.
const open = (
  first: DeliveryRead = deliveryOf(),
  {
    path = '/hub/settings/delivery?item=channel',
    self = approved,
    ...rest
  }: { answer?: Answer; path?: string; self?: () => Response } = {},
) =>
  openSettings(
    (read, { item, pathname }) =>
      pathname.endsWith('delivery') ? (
        <HubSettingsContent item={item} page={deliveryPage(read)} section="delivery" />
      ) : (
        <p>Elsewhere</p>
      ),
    first,
    { path, self, ...rest },
  );

const card = () => document.querySelector('section[aria-label="Delivery"]')!;
const field = (key: string) => {
  const found = document.querySelector<HTMLInputElement>(`[data-delivery="${key}"]`);
  if (found === null) {
    throw new Error(`No field for ${key}.`);
  }
  return found;
};
const under = (key: string) => words(field(key).closest('[data-slot="field"]'));
const stored = (version: number, isActive = true) =>
  Response.json({
    change: record('change_delivery_settings'),
    delivery: { active: isActive, problem: null, version },
  });
const at = (version: number, over: Partial<DeliveryRead['version']> = {}) => ({
  version: { ...deliveryOf().version, activeVersion: version, storedVersion: version, ...over },
});
// `read` after `by` stored `fields` of `over` as version 4.
const changedBy = (
  by: typeof DESK | typeof PHONE,
  fields: readonly DeliveryRead['stored'][number]['field'][],
  over: Parameters<typeof deliveryOf>[0] = {},
) => {
  const next = deliveryOf(over, at(4));
  return {
    ...next,
    stored: next.stored.map((each) =>
      fields.includes(each.field) ? Object.assign(each, { setAt: NOW, setBy: by }) : each,
    ),
  };
};
test('a browser that is not approved sees what is set and who set it, and no control', async () => {
  await open(deliveryOf({ manager: 'provisioner' }), { self: reader });
  expect(words(card())).toContain('Server https://ntfy.example Managed by provisioner');
  expect(words(card())).toContain('Topic Set Managed by provisioner');
  expect(words(card())).toContain('Set by Office desktop');
  expect(document.querySelectorAll('section button, section input')).toHaveLength(0);
});

test('setting delivery up asks for what is missing, turns it on as one change, and says to send a test', async () => {
  const p = await open(notSetUp(), { answer: () => stored(2) });
  expect(words(card())).toContain('Not set up');
  await press(p.user, 'Set up delivery');
  expect(words(dialog())).not.toContain('again');
  await fill(p.user, field('channel.server'), 'https://ntfy.example');
  expect(words(dialog())).toContain('Give the topic and dashboard address to turn delivery on.');
  expect(isHeld('Turn delivery on')).toBe(true);
  await fill(p.user, field('channel.topic'), TOPIC);
  await fill(p.user, field('dashboard'), 'https://heimdall.example');
  await press(p.user, 'Turn delivery on');
  expect(p.asked.map(({ body }) => body)).toEqual([
    {
      channel: { server: 'https://ntfy.example', topic: TOPIC },
      dashboard: 'https://heimdall.example',
      on: true,
      version: 1,
    },
  ]);
  await p.read(deliveryOf({ token: 'not_set' }, at(2)));
  expect(dialogs()).toEqual([]);
  expect(notices()[0]).toStartWith(
    'Alerts go to ntfy.example.Send a test message from the Delivery card',
  );
});

test('a new token is typed unseen, reaches no markup or address, and is gone from the page once it is sent', async () => {
  const p = await open(deliveryOf(), { answer: () => stored(4) });
  await press(p.user, 'Change channel');
  const token = field('channel.token');
  expect(token.type).toBe('password');
  expect(under('channel.token')).toContain('A token is set. Leave this empty to keep it.');
  await fill(p.user, token, TOKEN);
  expect(document.documentElement.outerHTML).not.toContain(TOKEN);
  expect(words(dialog())).toContain('Signs in withthe new token, once this applies');
  expect(p.router.state.location.href).not.toContain(TOKEN);

  await press(p.user, 'Replace access token');
  expect(p.asked[0]).toEqual({
    body: { channel: { token: TOKEN }, version: 3 },
    method: 'PUT',
    path: '/delivery-settings',
  });
  await p.read(deliveryOf({ setAt: NOW }, at(4)));
  expect(notices()[0]).toStartWith('The new access token replaced the old one.');
  expect(JSON.stringify(deliveryTasks.get('channel'))).not.toContain(TOKEN);
  await press(p.user, 'Change channel');
  expect(field('channel.token').value).toBe('');
});

test('a secret typed before the page was left is said to be entered, and never shown again', async () => {
  const p = await open();
  await press(p.user, 'Change channel');
  await fill(p.user, field('channel.topic'), TOPIC);
  await p.router.navigate({ href: '/elsewhere' });
  await settle();
  expect(document.body.textContent).toContain('Elsewhere');
  await p.router.navigate({ href: '/hub/settings/delivery?item=channel' });
  await settle();
  expect(dialogs()).toEqual([]);
  expect(words(card())).toContain('1 change not applied');
  expect(words(card())).toContain('It uses the active channel, not your draft.');
  await press(p.user, 'Change channel');
  expect(field('channel.topic').value).toBe('');
  expect(under('channel.topic')).toContain('A new topic is entered and not applied.');
  await fill(p.user, field('channel.topic'), 'another');
  expect(under('channel.topic')).not.toContain('is entered and not applied');
});

test('a new server asks for the topic and token before it can be sent, and a removed token will do', async () => {
  const p = await open(deliveryOf(), { answer: () => stored(4) });
  await press(p.user, 'Change channel');
  await fill(p.user, field('channel.server'), 'https://b.example');
  expect(under('channel.server')).toContain('Active: https://ntfy.example');
  expect(under('channel.topic')).toContain('Enter the topic again.');
  expect(words(dialog())).toContain('Enter the topic and access token again.');
  expect(isHeld('Change ntfy server')).toBe(true);
  await fill(p.user, field('channel.topic'), TOPIC);
  await press(p.user, 'Remove the token');
  expect(words(dialog())).toContain('Will be removed, once this applies');
  expect(isHeld('Change ntfy server')).toBe(false);
  await press(p.user, 'Change ntfy server');
  expect(p.asked[0]?.body).toEqual({
    channel: { server: 'https://b.example', token: null, topic: TOPIC },
    version: 3,
  });
});

test('an address that is not one is refused in words before it is sent, and the Hub’s own refusal marks the field it names', async () => {
  const p = await open(deliveryOf({ token: 'not_set' }), {
    answer: () =>
      Response.json(
        {
          code: 'invalid_settings',
          error: 'x',
          problems: [
            {
              field: 'channel.topic',
              kind: 'value',
              message: 'Enter the topic again.',
              system: null,
            },
          ],
        },
        { status: 400 },
      ),
  });
  await press(p.user, 'Change channel');
  await fill(p.user, field('dashboard'), 'ftp://heimdall.example');
  await press(p.user, 'Change dashboard address');
  expect(p.asked).toEqual([]);
  expect(words(dialog())).toContain(
    'Not applied. Check the dashboard address. Delivery still uses https://ntfy.example.',
  );
  expect(under('dashboard')).toContain('Give an http or https address');

  await fill(p.user, field('dashboard'), 'https://other.example');
  await press(p.user, 'Change dashboard address');
  expect(words(dialog())).toContain('Not applied. Check the topic.');
  expect(field('channel.topic').getAttribute('aria-invalid')).toBe('true');
  expect(field('dashboard').value).toBe('https://other.example');
});

test('what is typed while the Hub answers stays a draft, and the outcome claims only what was sent', async () => {
  const answer = Promise.withResolvers<Response>();
  const p = await open(deliveryOf(), { answer: () => answer.promise });
  await press(p.user, 'Change channel');
  await fill(p.user, field('channel.token'), TOKEN);
  await press(p.user, 'Replace access token');
  await fill(p.user, field('channel.topic'), TOPIC);
  answer.resolve(stored(4));
  await settle();
  await p.read(deliveryOf({ setAt: NOW }, at(4)));
  expect(notices()[0]).toStartWith('The new access token replaced the old one.');
  expect(notices()[0]).not.toContain('new topic replaced');
  expect(words(dialog())).toContain('1 change not applied');
  expect(field('channel.token').value).toBe('');
  expect(field('channel.topic').value).toBe(TOPIC);
  expect(words(dialog())).not.toContain('after you began');
});

test('a new server that the page shows before its editor closes does not ask for its secrets again', async () => {
  const p = await open(deliveryOf(), { answer: () => Promise.withResolvers<Response>().promise });
  await press(p.user, 'Change channel');
  await fill(p.user, field('channel.server'), 'https://b.example');
  await fill(p.user, field('channel.topic'), TOPIC);
  await press(p.user, 'Remove the token');
  await press(p.user, 'Change ntfy server');
  await p.read(deliveryOf({ server: 'https://b.example', setAt: NOW }, at(4)));
  expect(words(dialog())).toContain('Waiting for the Hub');
  expect(words(dialog())).not.toMatch(/Enter the .* again/u);
});

test('another person’s change is named with when and from what, and is then built on without a second refusal', async () => {
  const p = await open(deliveryOf(), { answer: () => stored(5) });
  await press(p.user, 'Change channel');
  await fill(p.user, field('dashboard'), 'https://mine.example');
  const notice = dialog().querySelector('p[role="status"]')!;
  expect(notice.textContent).toBe('');
  await p.read(changedBy(PHONE, ['dashboard'], { dashboard: 'https://theirs.example' }));
  expect(notice.isConnected).toBe(true);
  expect(words(notice)).toMatch(
    /Phone changed the dashboard address from https:\/\/heimdall\.example at \d\d:\d\d, after you began\. Your draft is kept\./u,
  );
  expect(under('dashboard')).toContain('Active: https://theirs.example');
  expect(field('dashboard').value).toBe('https://mine.example');
  await press(p.user, 'Change dashboard address');
  expect(p.asked[0]?.body).toEqual({ dashboard: 'https://mine.example', version: 4 });
});

test('a secret entered for a server whose path somebody changed is not sent, and the page says that the server changed', async () => {
  const server = 'https://proxy.example/…';
  const p = await open(deliveryOf({ server }));
  await press(p.user, 'Change channel');
  await fill(p.user, field('channel.token'), TOKEN);
  await p.read(changedBy(PHONE, ['channel.server', 'channel.token', 'channel.topic'], { server }));
  expect(words(dialog())).toContain(
    'Phone changed the path of the ntfy server, replaced the access token, and replaced the topic at',
  );
  expect(under('channel.token')).toContain(
    'The server changed after you entered the access token, so enter it again.',
  );
  expect(isHeld('Apply delivery changes')).toBe(true);
  await press(p.user, 'Apply delivery changes');
  expect(p.asked).toEqual([]);
});

test('a lost answer never claims that a secret was saved, and says what is stored now', async () => {
  const p = await open(deliveryOf(), { answer: () => new Response('') });
  await press(p.user, 'Change channel');
  await fill(p.user, field('channel.token'), TOKEN);
  await press(p.user, 'Replace access token');
  // Another tab of this browser replaced the token since.
  await p.read(changedBy(DESK, ['channel.token']));
  expect(words(dialog())).toMatch(
    /The answer was lost, so the Hub may or may not have this change\. ?The access token that is stored now was set by Office desktop at \d\d:\d\d\./u,
  );
  expect(words(dialog())).not.toContain('the Hub has the change');
  expect(words(dialog())).toContain('1 change not applied');
  expect(field('channel.token').value).toBe(TOKEN);
});

test('turning delivery off asks once with what stays, and one button turns it on again', async () => {
  const p = await open(deliveryOf(), { answer: () => stored(p.asked.length + 3) });
  await press(p.user, 'Turn delivery off');
  expect(dialogs()).toEqual(['Turn delivery off?']);
  expect(words(dialog())).toContain('turning delivery on again needs no retyping');
  expect(p.asked).toEqual([]);
  await press(p.user, 'Turn delivery off');
  expect(p.asked.map(({ body }) => body)).toEqual([{ on: false, version: 3 }]);
  await p.read(deliveryOf({ on: false }, at(4)));
  expect(notices()).toContain('Delivery is off, and the channel is kept.');
  expect(dialogs()).toEqual([]);
  expect(words(card())).toContain('Turn delivery on to send a test message.');

  await press(p.user, 'Turn delivery on');
  expect(p.asked.at(-1)?.body).toEqual({ on: true, version: 4 });
  expect(document.activeElement?.textContent).toBe('ntfy channel');
  await p.read(deliveryOf({}, at(5)));
  expect(notices()[0]).toStartWith('Alerts go to ntfy.example.Send a test message');
});

test('delivery that the Hub did not turn on says so in a notice, and keeps its button', async () => {
  const answers = [refusal(409, 'conflict'), stored(4)];
  const p = await open(deliveryOf({ on: false }), { answer: () => answers.shift()! });
  await press(p.user, 'Turn delivery on');
  expect(notices()).toContain('Refused: conflict.');
  expect(isHeld('Turn delivery on')).toBe(false);
  await p.read(deliveryOf({ on: false }));
  await press(p.user, 'Turn delivery on');
  await p.read(deliveryOf({}, at(4)));
  expect(notices()).toEqual([expect.stringContaining('Alerts go to ntfy.example.')]);
});

test('a managed channel shows its manager on each value without a field, leaves the dashboard address, and releases as one lock', async () => {
  const p = await open(deliveryOf({ manager: 'provisioner', topic: 'local_file' }), {
    answer: () =>
      Response.json({
        change: record('release_setting'),
        delivery: { active: true, problem: null, version: 4 },
      }),
  });
  await press(p.user, 'Change dashboard address');
  expect(document.querySelectorAll('[data-delivery]')).toHaveLength(1);
  expect(words(dialog())).toContain('TopicIn a file on the Hub’s SystemManaged by');
  expect(field('dashboard')).toBeDefined();
  expect(words(card())).toContain('Send test message');
  await press(p.user, 'Close');
  await press(p.user, 'Release the delivery channel');
  expect(dialogs()).toEqual(['Release the delivery channel from provisioner?']);
  await press(p.user, 'Release the lock');
  expect(p.asked[0]?.body).toEqual({
    area: 'delivery',
    field: 'channel',
    system: null,
    version: 3,
  });
  await p.read(deliveryOf({}, at(4)));
  expect(notices()).toContain(
    'The delivery channel is no longer managed by provisioner. It stays as it is.',
  );
});

const CHANNEL = ['channel.server', 'channel.topic', 'channel.token'];
const lockedIn = (read: DeliveryRead, fields: readonly string[]): DeliveryRead => ({
  ...read,
  stored: read.stored.map((each) =>
    fields.includes(each.field) ? Object.assign(each, { manager: 'provisioner' }) : each,
  ),
});

test('while a change or a lock is pending, the channel in use is credited to nobody, and the dashboard address keeps its setter', async () => {
  const pending = at(4, { activeVersion: 3, state: 'pending' });
  const theirs = changedBy(PHONE, ['channel.server', 'channel.topic', 'channel.token'], {
    server: 'https://other.example',
  });
  const p = await open({ ...theirs, server: 'https://ntfy.example', ...pending });
  const says = () => {
    for (const part of [card(), inspector()]) {
      expect(words(part)).toContain('Source: Channel stored');
      expect(words(part)).toContain('Dashboard address set by Office desktop');
      expect(words(part)).not.toContain('by Phone');
    }
  };
  says();
  await p.read(lockedIn({ ...deliveryOf(), ...pending }, CHANNEL));
  says();
  expect(words(card())).not.toContain('Managed by');
});

test('a draft that a manager locks whole can be taken out, in the editor and once it is closed', async () => {
  const p = await open();
  await press(p.user, 'Change channel');
  await fill(p.user, field('dashboard'), 'https://mine.example');
  const next = deliveryOf({}, at(4));
  await p.read(lockedIn(next, [...CHANNEL, 'dashboard']));
  expect(words(dialog())).toContain('Your draft of the dashboard address');
  expect(isHeld('Change dashboard address')).toBe(true);
  await press(p.user, 'Close');
  expect(words(inspector())).toContain(
    'Your draft of the dashboard address https://mine.example cannot apply',
  );
  await press(p.user, 'Take it out');
  expect(words()).not.toContain('not applied');
  expect(document.activeElement?.textContent).toBe('ntfy channel');
});

test('opening the editor leaves a draft that cannot apply on the page', async () => {
  const p = await open();
  await press(p.user, 'Change channel');
  await fill(p.user, field('channel.server'), 'https://other.example');
  await press(p.user, 'Close');
  await p.read(deliveryOf({ manager: 'provisioner' }, at(4)));
  const before = words(inspector());
  expect(before).toContain('cannot apply');
  await press(p.user, 'Change dashboard address');
  expect(words(inspector())).toBe(before);
});

test('a drafted token under a lock of the channel is promised nowhere, and taken out by itself', async () => {
  const p = await open(deliveryOf(), { answer: () => stored(5) });
  await press(p.user, 'Change channel');
  await fill(p.user, field('channel.token'), TOKEN);
  await fill(p.user, field('dashboard'), 'https://mine.example');
  const next = deliveryOf({}, at(4));
  await p.read(lockedIn(next, CHANNEL));
  expect(words(dialog())).toContain('Signs in withthe token that is set');
  expect(words(dialog())).toContain('Your draft of the access token cannot apply');
  expect(isHeld('Apply delivery changes')).toBe(true);
  await press(p.user, 'Take it out');
  await press(p.user, 'Change dashboard address');
  expect(p.asked[0]?.body).toEqual({ dashboard: 'https://mine.example', version: 4 });
});

test('removing and keeping the token pass focus to each other', async () => {
  const p = await open();
  await press(p.user, 'Change channel');
  await press(p.user, 'Remove the token');
  expect(document.activeElement === control('Keep the token')).toBe(true);
  await press(p.user, 'Keep the token');
  expect(document.activeElement === control('Remove the token')).toBe(true);
});

test('a channel with a local file, a secret the System cannot read, and a pending change each say so', async () => {
  const p = await open(deliveryOf({ topic: 'local_file' }));
  expect(words(card())).toContain('Topic In a file on the Hub’s System');
  await press(p.user, 'Change channel');
  expect(document.querySelector('[data-delivery="channel.topic"]')).toBeNull();
  expect(document.querySelector('[data-delivery="channel.server"]')).toBeNull();
  await press(p.user, 'Close');

  await p.read(deliveryOf({}, { state: 'cannot_send', unreadable: ['topic'] }));
  expect(words(card())).toContain('Cannot send');
  expect(words(inspector())).toContain('cannot read the stored topic, so no alert is sent');
  await press(p.user, 'Change channel');
  expect(under('channel.topic')).toContain('Enter it again.');
  await press(p.user, 'Close');

  await p.read(deliveryOf({}, at(4, { activeVersion: 3, state: 'pending' })));
  expect(words(inspector())).toContain('The Hub has not confirmed this change.');
  expect(words(card())).toContain('A change is pending');
  expect(() => control('Change channel')).toThrow();
  await p.read(
    deliveryOf(
      {},
      at(4, {
        activeVersion: 3,
        problem: { at: NOW, reason: 'It holds one this Hub does not know.', version: 4 },
        state: 'pending',
      }),
    ),
  );
  expect(words(inspector())).toContain('The Hub could not load this change:');
  expect(control('Change channel')).toBeDefined();
});
