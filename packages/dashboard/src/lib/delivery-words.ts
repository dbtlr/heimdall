import type { DeliveryField, DeliverySecret, LimitProblem, LockedSetting } from '@heimdall/schema';

import { storedOf } from './delivery-draft.ts';
import type { DeliveryChange, DeliveryDrafting, DeliveryRead } from './delivery-draft.ts';
import type { ChainOrigin } from './hub-settings.ts';
import { setterName } from './limit-words.ts';
import { listNames } from './phrase.ts';

// The words of the delivery settings.

export const SECRET_NAMES: Record<DeliverySecret, string> = {
  token: 'access token',
  topic: 'topic',
};

export const secretNames = (secrets: readonly DeliverySecret[]) =>
  listNames(secrets.map((each) => SECRET_NAMES[each]));

export const FIELD_NAMES: Record<DeliveryField, string> = {
  'channel.server': 'ntfy server',
  'channel.token': 'access token',
  'channel.topic': 'topic',
  dashboard: 'dashboard address',
  on: 'delivery',
};

// What one change by somebody else did under a draft, and what an address was before.
// Nothing shows what a secret was.
export const movedText = (changes: readonly DeliveryChange[]): string =>
  listNames(
    changes.map(({ field, now: { value }, was }) => {
      const name = `the ${FIELD_NAMES[field]}`;
      if (field === 'on') {
        return `turned delivery ${value === true ? 'on' : 'off'}`;
      }
      if (field === 'channel.topic' || field === 'channel.token') {
        if (value === null || value === 'not_set') {
          return `removed ${name}`;
        }
        return `${was === undefined || was === null || was === 'not_set' ? 'set' : 'replaced'} ${name}`;
      }
      if (typeof was !== 'string') {
        return `set ${name}`;
      }
      // Two servers on one host read alike, because no path is shown.
      return was === value ? `changed the path of ${name}` : `changed ${name} from ${was}`;
    }),
  );

const isField = (field: string): field is DeliveryField => Object.hasOwn(FIELD_NAMES, field);
const nameOf = (field: string) => (isField(field) ? FIELD_NAMES[field] : field);
export const capitalized = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

// An address without its scheme, as a sentence names it.
export const hostOf = (address: string) => address.replace(/^https?:\/\//u, '').replace(/\/$/u, '');

// The button that sends a draft, by what it does.
export const applyDelivery = (
  { drafted, input, isSetup }: DeliveryDrafting,
  read: DeliveryRead,
) => {
  if (isSetup) {
    return storedOf(read, 'on')?.manager == null ? 'Turn delivery on' : 'Set up the channel';
  }
  const secrets = drafted.filter((field) => field === 'channel.topic' || field === 'channel.token');
  if (drafted.includes('dashboard')) {
    return drafted.length === 1 ? 'Change dashboard address' : 'Apply delivery changes';
  }
  if (drafted.includes('channel.server')) {
    return 'Change ntfy server';
  }
  if (secrets.length > 1) {
    return input.channel?.token === null ? 'Apply delivery changes' : 'Replace topic and token';
  }
  if (secrets[0] !== 'channel.token') {
    return secrets.length === 0 ? 'Apply delivery changes' : 'Replace topic';
  }
  if (input.channel?.token === null) {
    return 'Remove access token';
  }
  return storedOf(read, 'channel.token')?.value === 'set'
    ? 'Replace access token'
    : 'Add access token';
};

// What a draft made of delivery, once the Hub took it.
export const appliedDelivery = (
  { drafted, input: { channel, dashboard }, isSetup }: DeliveryDrafting,
  read: DeliveryRead,
): string => {
  const sentences: string[] = [];
  if (isSetup) {
    sentences.push(`Alerts go to ${hostOf(channel?.server ?? '')}.`);
  } else {
    if (channel?.server !== undefined) {
      sentences.push(`Alerts now go to ${hostOf(channel.server)}.`);
    } else if (drafted.includes('channel.topic')) {
      sentences.push('The new topic replaced the old one.');
    }
    if (channel?.token === null) {
      sentences.push('The access token is removed.');
    } else if (channel?.token !== undefined && channel.server === undefined) {
      sentences.push(
        storedOf(read, 'channel.token')?.value === 'set'
          ? 'The new access token replaced the old one.'
          : 'The Hub now signs in with the access token.',
      );
    }
    if (dashboard !== undefined) {
      sentences.push(`Messages now open ${hostOf(dashboard)}.`);
    }
  }
  return `${sentences.join(' ')}${read.on === false && !isSetup ? ' Delivery stays off.' : ''}`;
};

// Why the last attempt was refused, in the words after "Not applied."
export const invalidHeadline = (problems: readonly LimitProblem[]) =>
  `Check the ${listNames(problems.flatMap((each) => (each.kind === 'value' ? [nameOf(each.field)] : [])))}.`;
export const lockedDelivery = (locked: readonly LockedSetting[]) => {
  const [first] = locked;
  if (first === undefined) {
    return 'A manager holds these settings.';
  }
  const name = first.field.startsWith('channel.') ? 'delivery channel' : nameOf(first.field);
  return `The ${name} is managed by ${first.manager}.`;
};

// What a label calls the fields it speaks for. The channel's three are one thing.
const labelOf = (fields: readonly DeliveryField[]) => {
  const isWhole = CHANNEL_FIELDS.every((field) => fields.includes(field));
  const names = fields.filter((field) => !isWhole || !CHANNEL_FIELDS.includes(field));
  return capitalized(
    listNames([
      ...(isWhole ? ['channel'] : []),
      ...names.map((field) => (field === 'channel.server' ? 'server' : FIELD_NAMES[field])),
    ]),
  );
};
const CHANNEL_FIELDS: readonly DeliveryField[] = [
  'channel.server',
  'channel.topic',
  'channel.token',
];

// Where the values of `fields` came from: each origin once, with what it holds for
// when there is more than one.
export const originsOf = (read: DeliveryRead, fields: readonly DeliveryField[]): ChainOrigin[] => {
  const found = new Map<string, { held: DeliveryField[]; origin: ChainOrigin }>();
  for (const field of fields) {
    const stored = storedOf(read, field);
    if (stored !== undefined) {
      const by = setterName(stored.setBy);
      const at = Date.parse(stored.setAt);
      const origin: ChainOrigin = {
        at,
        ...(by !== undefined && { by }),
        ...(stored.manager !== null && { manager: stored.manager }),
        source: stored.origin,
      };
      const key = JSON.stringify(
        stored.manager === null
          ? [stored.origin, by, new Date(at).toDateString()]
          : [stored.manager],
      );
      const group = found.get(key) ?? { held: [], origin };
      group.held.push(field);
      found.set(key, group);
    }
  }
  return [...found.values()].map(({ held, origin }) =>
    Object.assign(origin, found.size === 1 ? {} : { of: labelOf(held) }),
  );
};
