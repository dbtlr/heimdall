import { readFile } from 'node:fs/promises';

import {
  ADDRESS_RULE,
  DELIVERY_SECRETS,
  ENTER_AGAIN,
  isAccessToken,
  isTopic,
  readAddress,
  secretsToEnter,
  shownAddress,
  TOKEN_RULE,
  TOPIC_RULE,
} from '@heimdall/schema';
import type {
  ChangeDeliverySettingsInput,
  ConfigurationDocument,
  DeliveryDocument,
  DeliveryInUse,
  DeliverySecret,
  LimitProblem,
  SecretState,
} from '@heimdall/schema';

import { parseDeliverySection } from './delivery-config.ts';
import type { LocalSecrets } from './delivery-config.ts';
import type { Send } from './delivery.ts';
import { isSameManager } from './document-plan.ts';
import type { DocumentParts } from './document-plan.ts';
import { InvalidSettingsError } from './invalid-settings.ts';
import { ntfySender, SendError } from './ntfy.ts';
import { EnteredSecret } from './secret-box.ts';
import type { SecretBox } from './secret-box.ts';
import { digestOf } from './stored-settings.ts';
import type { SettingEdit, SettingsArea } from './stored-settings.ts';

// Alert delivery as Hub settings: the delivery channel, whether delivery is on,
// and the dashboard address in each message. All of it is for the fleet.

// A secret as the database holds it: sealed, or a promise that the Hub's startup
// configuration names a file with it.
type SecretAtRest = { localFile: true } | { sealed: string };

export type DeliverySettings = {
  channel: { server: string; token: SecretAtRest | null; topic: SecretAtRest } | null;
  dashboard: string | null;
  on: boolean;
};

const SECRET_NAMES: Record<DeliverySecret, string> = { token: 'access token', topic: 'topic' };
const SECRET_RULES: Record<DeliverySecret, { isValid: (text: string) => boolean; rule: string }> = {
  token: { isValid: isAccessToken, rule: TOKEN_RULE },
  topic: { isValid: isTopic, rule: TOPIC_RULE },
};
const LOCK_NAMES: Record<string, string> = {
  channel: 'The delivery channel',
  dashboard: 'The dashboard address',
  on: 'Whether delivery is on',
};

const SERVER = 'channel.server';
const fieldOf = (secret: DeliverySecret) => `channel.${secret}`;
const secretOf = (field: string) => DELIVERY_SECRETS.find((secret) => fieldOf(secret) === field);
const unitOf = (field: string) => (field.startsWith('channel.') ? 'channel' : field);

const edit = (field: string, value: unknown): SettingEdit => ({ field, system: null, value });
const problem = (field: string, message: string): LimitProblem => ({
  field,
  kind: 'value',
  message,
  system: null,
});
const refuse = (problems: readonly LimitProblem[]) => {
  if (problems.length > 0) {
    throw new InvalidSettingsError(explain(problems), problems);
  }
};

const explain = (problems: readonly LimitProblem[]): string =>
  problems.flatMap((each) => (each.kind === 'value' ? [each.message] : [])).join(' ');

const hasKey = <Key extends string>(value: unknown, key: Key): value is Record<Key, unknown> =>
  typeof value === 'object' && value !== null && key in value;

const secretAtRest = (value: unknown): SecretAtRest | undefined => {
  if (hasKey(value, 'sealed') && typeof value.sealed === 'string') {
    return { sealed: value.sealed };
  }
  return hasKey(value, 'localFile') && value.localFile === true ? { localFile: true } : undefined;
};

const read = (settings: readonly SettingEdit[]): DeliverySettings => {
  const values = new Map(settings.map(({ field, value }) => [field, value]));
  const unknown = settings.find(({ field, system }) => system !== null || !KNOWN_FIELDS.has(field));
  if (unknown !== undefined) {
    throw new InvalidSettingsError('The delivery settings hold one this Hub does not know.', [
      problem(unknown.field, 'The delivery settings hold one this Hub does not know.'),
    ]);
  }
  const text = (field: string) => {
    const value = values.get(field) ?? null;
    return typeof value === 'string' ? value : null;
  };
  const [server, dashboard] = [text(SERVER), text('dashboard')];
  const [topic, token] = [
    secretAtRest(values.get(fieldOf('topic'))),
    secretAtRest(values.get(fieldOf('token'))),
  ];
  const on = values.get('on') === true;
  const hasSecret = topic !== undefined || token !== undefined;
  refuse([
    ...(server === null && (on || hasSecret)
      ? [problem(SERVER, 'Give the address of the ntfy server.')]
      : []),
    ...(topic === undefined && (on || server !== null || token !== undefined)
      ? [problem(fieldOf('topic'), 'Give the topic that the Hub sends to.')]
      : []),
    ...(on && dashboard === null
      ? [problem('dashboard', 'Give the dashboard address that each message links to.')]
      : []),
  ]);
  return {
    channel:
      server === null || topic === undefined ? null : { server, token: token ?? null, topic },
    dashboard,
    on,
  };
};

const KNOWN_FIELDS: ReadonlySet<string> = new Set([
  SERVER,
  fieldOf('topic'),
  fieldOf('token'),
  'dashboard',
  'on',
]);

const stateOfSecret = (secret: unknown): SecretState => {
  if (secret === null || secret === undefined) {
    return 'not_set';
  }
  return secretAtRest(secret) !== undefined && hasKey(secret, 'localFile') ? 'local_file' : 'set';
};

// A value as an answer or a command may show it.
export const shownDelivery = ({ field, value }: SettingEdit): unknown => {
  if (secretOf(field) !== undefined) {
    return stateOfSecret(value);
  }
  return (field === SERVER || field === 'dashboard') && typeof value === 'string'
    ? shownAddress(field, value)
    : value;
};

// A value as a change record keeps it. A refused dashboard address can hold a secret
// in its path, so a record leaves the path out, as every reading of a server does.
const recordedDelivery = (setting: SettingEdit): unknown =>
  setting.field === 'dashboard' && typeof setting.value === 'string'
    ? shownAddress(SERVER, setting.value)
    : shownDelivery(setting);

const decoded = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

// A user name and password in an address, as the header that sends them.
const basicOf = ({ password, username }: URL) =>
  `Basic ${Buffer.from(`${decoded(username)}:${decoded(password)}`).toString('base64')}`;

// Whether a topic was put in an address too, where it would show.
const holdsTopic = (address: string, topic: string) =>
  URL.canParse(address) && decoded(new URL(address).pathname).split('/').includes(topic);

// The path of an address without a part that is the topic, however it is written.
const pathWithout = (topic: string, { pathname }: URL) =>
  pathname
    .split('/')
    .filter((part) => decoded(part) !== topic)
    .join('/');

// What to say when an import of `section` left the topic out of the dashboard
// address, or undefined. It names neither the topic nor the address.
export const importNotice = (section: unknown): string | undefined => {
  const parsed = parseDeliverySection(section);
  return parsed === undefined || !holdsTopic(parsed.dashboard.href, parsed.topic)
    ? undefined
    : 'The dashboard address held the topic, which every reader of the settings would see, so it was imported without the topic. Check that the address still opens the dashboard.';
};

// What `[delivery]` sets. A server's address can hold a user name and password,
// which ntfy takes. An address is shown and stored as it is, so they move into the
// token's place, where they are sealed.
const startup = (section: unknown): SettingEdit[] => {
  const parsed = parseDeliverySection(section);
  if (parsed === undefined) {
    return [];
  }
  const { dashboard, topic, url } = parsed;
  const inAddress = url.username === '' && url.password === '' ? undefined : basicOf(url);
  const token = parsed.token ?? inAddress;
  const server = new URL(url);
  Object.assign(server, {
    hash: '',
    password: '',
    // ntfy takes a message at its root, and the topic is no part of what is shown.
    pathname: pathWithout(topic, url),
    username: '',
  });
  const links = new URL(dashboard);
  // Every reader sees this address, so a topic pasted into it is left out.
  Object.assign(links, { hash: '', pathname: pathWithout(topic, dashboard), search: '' });
  return [
    edit(SERVER, server.href),
    edit(fieldOf('topic'), new EnteredSecret(topic)),
    ...(token === undefined ? [] : [edit(fieldOf('token'), new EnteredSecret(token))]),
    edit('dashboard', links.href),
    edit('on', true),
  ];
};

// What each sealed value is for. A secret opens only for the server it was entered
// for, whatever the database says the server is.
const purposeOf = (field: string, server: string) => `heimdall delivery ${field} for ${server}`;
const DIGEST = 'heimdall delivery startup digest';

const revealed = (values: readonly SettingEdit[]): SettingEdit[] =>
  values.map((each) =>
    each.value instanceof EnteredSecret ? { ...each, value: each.value.reveal() } : each,
  );

type TypedSecret = string | { localFile: true };
const secretEdit = (secret: DeliverySecret, typed: TypedSecret | null) =>
  edit(fieldOf(secret), typeof typed === 'string' ? new EnteredSecret(typed) : typed);
// An address that is not one stays as typed, for `settle` to refuse.
const addressEdit = (field: string, typed: string) => edit(field, readAddress(typed) ?? typed);

// The edits that a change names. What it leaves out is no edit.
export const deliveryEdits = ({
  channel,
  dashboard,
  on,
}: Omit<ChangeDeliverySettingsInput, 'version'>): SettingEdit[] => [
  ...(channel?.server === undefined ? [] : [addressEdit(SERVER, channel.server)]),
  ...(channel?.topic === undefined ? [] : [secretEdit('topic', channel.topic)]),
  ...(channel?.token === undefined ? [] : [secretEdit('token', channel.token)]),
  ...(dashboard === undefined ? [] : [addressEdit('dashboard', dashboard)]),
  ...(on === undefined ? [] : [edit('on', on)]),
];

// The delivery settings each part of a configuration document names. It gives a
// channel whole, so one without a token has none.
const documentEdits = (part: DeliveryDocument | undefined): SettingEdit[] =>
  part === undefined
    ? []
    : deliveryEdits({
        ...part,
        channel: part.channel && { ...part.channel, token: part.channel.token ?? null },
      });
export const documentDelivery = ({ initial, managed }: ConfigurationDocument): DocumentParts => ({
  initial: documentEdits(initial?.delivery),
  managed: documentEdits(managed?.delivery),
});

// Why the Hub cannot take a secret from the local file for `server`, or null.
const localProblem = (secret: DeliverySecret, server: string, local: LocalSecrets | undefined) => {
  const name = SECRET_NAMES[secret];
  if (local?.files[secret] === undefined) {
    return `Startup configuration names no file for the ${name}. Set ${secret}_file under [delivery_secrets] in hub.toml.`;
  }
  return local.server === server
    ? null
    : `The local file for the ${name} is for another ntfy server. Startup configuration names that server under [delivery_secrets].`;
};

const withoutTopic = (field: string) => problem(field, 'Give this address without the topic.');

const typedProblems = (edits: readonly SettingEdit[]): LimitProblem[] =>
  edits.flatMap(({ field, value }) => {
    const secret = secretOf(field);
    if (value instanceof EnteredSecret && secret !== undefined) {
      const { isValid, rule } = SECRET_RULES[secret];
      return isValid(value.reveal()) ? [] : [problem(field, rule)];
    }
    return typeof value === 'string' && readAddress(value) === undefined
      ? [problem(field, ADDRESS_RULE)]
      : [];
  });

export type DeliveryArea = SettingsArea<DeliverySettings>;

// The delivery area of a process whose key is in `box` and whose startup
// configuration names the files of `local`.
export const deliveryArea = ({
  box,
  local,
}: {
  box: SecretBox;
  local: LocalSecrets | undefined;
}): DeliveryArea => ({
  explain,
  inspect: async (settings) => {
    const unreadable = await unreadableIn(settings, box);
    const inUse: DeliveryInUse = {
      dashboard: settings.dashboard === null ? null : shownAddress('dashboard', settings.dashboard),
      on: settings.on,
      server: settings.channel === null ? null : shownAddress(SERVER, settings.channel.server),
      token: stateOfSecret(settings.channel?.token),
      topic: stateOfSecret(settings.channel?.topic),
      unreadable,
    };
    return {
      inUse,
      warning:
        unreadable.length === 0 ? null : `Alerts are not delivered. ${unreadableText(unreadable)}`,
    };
  },
  lastUsed: async () => undefined,
  lockName: ({ field }) => LOCK_NAMES[unitOf(field)] ?? field,
  name: 'delivery',
  read,
  // Settings the Hub could not load may have delivery on, and nothing is sent, so
  // that reads as delivery that fails and not as delivery that is off.
  record: async (tx, settings, startedAt) => {
    await tx`
      UPDATE hub_status SET delivery_configured = ${settings?.on ?? true}
      WHERE started_at = ${startedAt}
    `;
  },
  secrets: {
    // Every reader sees the dashboard address, so it is held against the topic that
    // would be stored beside it, whichever of the two a change gives. One in a local
    // file, or that this System cannot read, is not compared.
    check: async (settings, edits) => {
      const { channel, dashboard } = read(settings);
      const isGiven = edits.some(
        ({ field }) => field === 'dashboard' || field === fieldOf('topic'),
      );
      if (!isGiven || dashboard === null || channel === null || 'localFile' in channel.topic) {
        return;
      }
      const topic = await box.open(
        channel.topic.sealed,
        purposeOf(fieldOf('topic'), channel.server),
      );
      refuse(
        topic !== undefined && holdsTopic(dashboard, topic) ? [withoutTopic('dashboard')] : [],
      );
    },
    digest: {
      isOf: async (values, kept) => {
        if (kept === '') {
          return false;
        }
        const digest = await box.open(kept, DIGEST);
        return digest === undefined ? undefined : digest === digestOf(revealed(values));
      },
      // Nothing to hide, and no key to make, for a Hub that never had a section.
      keep: async (values) =>
        values.length === 0 ? '' : box.seal(digestOf(revealed(values)), DIGEST),
    },
    recorded: recordedDelivery,
    settle: async (edits, { isImport, manager, stored }) => {
      const held = new Map(stored.map((setting) => [setting.field, setting]));
      const from = held.get(SERVER)?.value;
      const previous = typeof from === 'string' ? from : null;
      const next = edits.find(({ field }) => field === SERVER)?.value ?? previous;
      const server = typeof next === 'string' ? next : '';
      if (isImport !== true) {
        const typed = typedProblems(edits);
        // A new server comes with its topic, so the two are in one change.
        const topic = edits.find(({ field }) => field === fieldOf('topic'))?.value;
        const isPasted = topic instanceof EnteredSecret && holdsTopic(server, topic.reveal());
        const again = secretsToEnter({
          from: previous,
          given: DELIVERY_SECRETS.filter((each) =>
            edits.some(({ field }) => field === fieldOf(each)),
          ),
          // One in a local file is not stored, and its file is for one server.
          held: DELIVERY_SECRETS.filter((each) => hasKey(held.get(fieldOf(each))?.value, 'sealed')),
          to: server,
        });
        const fromFile = DELIVERY_SECRETS.flatMap((secret) => {
          const field = fieldOf(secret);
          const given = edits.find((each) => each.field === field);
          const value = given === undefined ? held.get(field)?.value : given.value;
          const isAffected = given !== undefined || server !== previous;
          const why =
            isAffected && hasKey(value, 'localFile') ? localProblem(secret, server, local) : null;
          return why === null ? [] : [problem(field, why)];
        });
        refuse([
          ...typed,
          ...(isPasted && edits.some(({ field }) => field === SERVER)
            ? [withoutTopic(SERVER)]
            : []),
          ...again.map((secret) => problem(fieldOf(secret), ENTER_AGAIN[secret])),
          ...fromFile,
        ]);
      }
      return Promise.all(
        edits.map(async (each) => {
          if (!(each.value instanceof EnteredSecret)) {
            return each;
          }
          const purpose = purposeOf(each.field, server);
          const before = held.get(each.field);
          const kept = secretAtRest(before?.value);
          // A device can share a manager's name and is not that manager.
          const isOwn =
            manager !== undefined &&
            (isSameManager(before?.manager, manager) ||
              (before?.setBy?.kind !== 'device' && isSameManager(before?.setBy?.name, manager)));
          const isSame =
            isOwn &&
            hasKey(kept, 'sealed') &&
            (await box.open(kept.sealed, purpose)) === each.value.reveal();
          return {
            ...each,
            value: isSame ? kept : { sealed: await box.seal(each.value.reveal(), purpose) },
          };
        }),
      );
    },
  },
  shown: shownDelivery,
  startup,
  title: 'delivery settings',
  unitOf,
});

// The stored secrets that `box` does not open for the server they are used with.
const unreadableIn = async (
  { channel }: DeliverySettings,
  box: SecretBox,
): Promise<DeliverySecret[]> => {
  if (channel === null) {
    return [];
  }
  const { server } = channel;
  const found = await Promise.all(
    DELIVERY_SECRETS.map(async (secret) => {
      const kept = channel[secret];
      const isUnreadable =
        kept !== null &&
        'sealed' in kept &&
        (await box.open(kept.sealed, purposeOf(fieldOf(secret), server))) === undefined;
      return isUnreadable ? [secret] : [];
    }),
  );
  return found.flat();
};

export const unreadableText = (secrets: readonly DeliverySecret[]): string =>
  `This System cannot read the stored ${secrets.map((each) => SECRET_NAMES[each]).join(' and ')}. Enter ${secrets.length === 1 ? 'it' : 'them'} again.`;

// A message that was never sent, for a reason that holds no secret and no path.
const unsent = (reason: string) => new SendError(reason, { outcome: 'failed', reason });

// A secret in a local file, which is read for each send and kept nowhere.
const readLocal = async (
  secret: DeliverySecret,
  server: string,
  local: LocalSecrets | undefined,
): Promise<string> => {
  const why = localProblem(secret, server, local);
  const file = local?.files[secret];
  if (why !== null || file === undefined) {
    throw unsent(why ?? '');
  }
  const name = `The file that ${secret}_file under [delivery_secrets] names`;
  const text = await readFile(file, 'utf8').then(
    (content) => content.trim(),
    () => undefined,
  );
  if (text === undefined) {
    throw unsent(`${name} could not be read, so nothing was sent.`);
  }
  if (!SECRET_RULES[secret].isValid(text)) {
    throw unsent(`${name} does not hold one ${SECRET_NAMES[secret]}, so nothing was sent.`);
  }
  return text;
};

// What the Hub can do with delivery settings now. A `ready` one sends through the
// channel, and says its server's host.
export type OpenedDelivery =
  | { dashboard: URL; host: string; kind: 'ready'; send: Send }
  | { kind: 'not_set_up' }
  | { kind: 'off' }
  | { kind: 'unreadable'; secrets: DeliverySecret[] };

export const openDelivery = async (
  settings: DeliverySettings,
  { box, local }: { box: SecretBox; local: LocalSecrets | undefined },
): Promise<OpenedDelivery> => {
  const { channel, dashboard, on } = settings;
  if (channel === null || dashboard === null) {
    return { kind: 'not_set_up' };
  }
  if (!on) {
    return { kind: 'off' };
  }
  const secrets = await unreadableIn(settings, box);
  if (secrets.length > 0) {
    return { kind: 'unreadable', secrets };
  }
  const url = new URL(channel.server);
  const secretFor = async (secret: DeliverySecret, kept: SecretAtRest) =>
    'localFile' in kept
      ? readLocal(secret, channel.server, local)
      : box.open(kept.sealed, purposeOf(fieldOf(secret), channel.server));
  return {
    dashboard: new URL(dashboard),
    host: url.host,
    kind: 'ready',
    // Read for each message, so no secret is kept in memory between sends.
    send: async (message) => {
      const topic = await secretFor('topic', channel.topic);
      const token = channel.token === null ? undefined : await secretFor('token', channel.token);
      if (topic === undefined || (channel.token !== null && token === undefined)) {
        const reason = unreadableText(topic === undefined ? ['topic'] : ['token']);
        throw unsent(reason);
      }
      await ntfySender({ token, topic, url })(message);
    },
  };
};
