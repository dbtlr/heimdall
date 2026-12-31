import {
  ADDRESS_RULE,
  DELIVERY_SECRETS,
  isAccessToken,
  isTopic,
  readAddress,
  secretsToEnter,
  TOKEN_RULE,
  TOPIC_RULE,
} from '@heimdall/schema';
import type {
  ChangeDeliverySettingsInput,
  DeliveryField,
  DeliverySecret,
  HubSettingsRead,
  LimitProblem,
  StoredDelivery,
} from '@heimdall/schema';

import { useOperator } from '../components/operator.tsx';
import { notApplied } from '../components/patterns/source-label.tsx';
import { controlState } from './operator.ts';
import { taskStore } from './setting-drafts.ts';
import type { SettingRefusal } from './setting-refusal.ts';
import { useHeld } from './use-held.ts';

// What this browser has started on the delivery settings, and what that comes to
// against the page as last read. A typed secret is only ever here, in memory: it
// goes to the Hub, and to no address, storage, log, or markup.

export type DeliveryRead = HubSettingsRead['delivery'];

export const CHANGE_DELIVERY = 'change_delivery_settings';

const ADDRESSES = ['channel.server', 'dashboard'] as const;
export type AddressField = (typeof ADDRESSES)[number];

// A secret to store, or null to remove the token. `serverSetAt` tells which stored
// server it was entered beside, by when that was set: a server is shown without its
// path, so two can read alike. A draft never carries a secret over to another one.
type SecretEntry = { serverSetAt: string | null; text: string | null };

export type DeliveryDraft = {
  // What was stored when the draft began.
  base: readonly StoredDelivery[];
  secrets: Readonly<Partial<Record<DeliverySecret, SecretEntry>>>;
  typed: Readonly<Partial<Record<AddressField, string>>>;
};

export type DeliveryTask = {
  draft?: DeliveryDraft | undefined;
  isEditing: boolean;
  isPending: boolean;
  refusal?: SettingRefusal<DeliveryDraft | undefined> | undefined;
  // How often each secret was sent or taken out, which empties its field.
  rounds: Readonly<Record<DeliverySecret, number>>;
};

export const NO_DELIVERY_TASK: DeliveryTask = {
  isEditing: false,
  isPending: false,
  rounds: { token: 0, topic: 0 },
};

// The one item of the section's list, as the address names it.
export const CHANNEL = 'channel';

export const deliveryTasks = taskStore<DeliveryTask>();
export const deliveryTask = () => deliveryTasks.get(CHANNEL) ?? NO_DELIVERY_TASK;
export const updateDelivery = (change: Partial<DeliveryTask>) =>
  deliveryTasks.set(CHANNEL, { ...deliveryTask(), ...change });

export const storedOf = (read: DeliveryRead, field: DeliveryField) =>
  read.stored.find((each) => each.field === field);
const textOf = (stored: readonly StoredDelivery[], field: AddressField): string | null => {
  const value = stored.find((each) => each.field === field)?.value;
  return typeof value === 'string' ? value : null;
};

const serverSetAt = (read: DeliveryRead) => storedOf(read, 'channel.server')?.setAt ?? null;

const secretField = (secret: DeliverySecret) => `channel.${secret}` as const;
const isAsStored = (text: string, stored: string | null) =>
  text.trim() === (stored ?? '') ||
  (stored !== null && readAddress(text) !== undefined && readAddress(text) === readAddress(stored));

// Puts text in an address field. Text that says what is stored leaves the draft,
// but not while a change is out that may be about to store something else.
export const typeAddress = (read: DeliveryRead, field: AddressField, text: string) => {
  const { draft, isPending } = deliveryTask();
  const typed = { ...draft?.typed };
  if (!isPending && isAsStored(text, textOf(read.stored, field))) {
    delete typed[field];
  } else {
    typed[field] = text;
  }
  keep({ base: draft?.base ?? read.stored, secrets: draft?.secrets ?? {}, typed });
};

// Puts a secret in the draft, null to remove the token, or undefined to take it
// out of the draft again.
export const typeSecret = (
  read: DeliveryRead,
  secret: DeliverySecret,
  text: string | null | undefined,
) => {
  const { draft } = deliveryTask();
  const secrets = { ...draft?.secrets };
  if (text === undefined || text === '') {
    delete secrets[secret];
  } else {
    secrets[secret] = { serverSetAt: serverSetAt(read), text };
  }
  keep({ base: draft?.base ?? read.stored, secrets, typed: draft?.typed ?? {} });
};

// Takes one field out of the draft whatever is stored, such as one that a manager has
// locked since, which has no field to take it back in.
export const takeOut = (field: DeliveryField) => {
  const { draft } = deliveryTask();
  if (draft === undefined) {
    return;
  }
  const secrets = { ...draft.secrets };
  const typed = { ...draft.typed };
  if (field === 'channel.topic') {
    delete secrets.topic;
  } else if (field === 'channel.token') {
    delete secrets.token;
  } else if (field !== 'on') {
    delete typed[field];
  }
  keep({ ...draft, secrets, typed });
};

const isEmpty = ({ secrets, typed }: DeliveryDraft) =>
  Object.keys(secrets).length + Object.keys(typed).length === 0;

const keep = (draft: DeliveryDraft) =>
  updateDelivery({
    draft: isEmpty(draft) ? undefined : draft,
    refusal: undefined,
  });

// Shows the empty field of a secret again.
export const emptied = (
  rounds: DeliveryTask['rounds'],
  secrets: readonly DeliverySecret[],
): DeliveryTask['rounds'] => ({
  token: rounds.token + (secrets.includes('token') ? 1 : 0),
  topic: rounds.topic + (secrets.includes('topic') ? 1 : 0),
});

// What is left of a draft once the Hub took what `sent` held. An entry typed or
// changed while the Hub was answering stays: nobody may believe it was saved.
export const leftOf = (
  draft: DeliveryDraft | undefined,
  sent: DeliveryDraft | undefined,
  stored: readonly StoredDelivery[],
): DeliveryDraft | undefined => {
  if (draft === undefined) {
    return undefined;
  }
  const left: DeliveryDraft = {
    base: stored,
    secrets: Object.fromEntries(
      DELIVERY_SECRETS.flatMap((secret) => {
        const entry = draft.secrets[secret];
        return entry === undefined || entry === sent?.secrets[secret] ? [] : [[secret, entry]];
      }),
    ),
    typed: Object.fromEntries(
      ADDRESSES.flatMap((field) => {
        const text = draft.typed[field];
        return text === undefined || text === sent?.typed[field] ? [] : [[field, text]];
      }),
    ),
  };
  return isEmpty(left) ? undefined : left;
};

export type DeliveryChange = {
  field: DeliveryField;
  // Whom the newer value came from, and when.
  now: StoredDelivery;
  // What was stored when the draft began, or undefined for nothing.
  was: StoredDelivery['value'] | undefined;
};

// What somebody else than `device` changed since the draft began.
const changesSince = (
  read: DeliveryRead,
  { base }: Pick<DeliveryDraft, 'base'>,
  device: string | undefined,
): DeliveryChange[] =>
  read.stored.flatMap((now) => {
    const before = base.find(({ field }) => field === now.field);
    const isOwn = now.setBy?.kind === 'device' && now.setBy.id === device;
    return isOwn || (before?.setAt === now.setAt && before.value === now.value)
      ? []
      : [{ field: now.field, now, was: before?.value }];
  });

export type DeliveryDrafting = {
  changes: readonly DeliveryChange[];
  // Every field that differs from what is stored.
  drafted: readonly DeliveryField[];
  // What to send, less the version and whether delivery is on.
  input: Pick<ChangeDeliverySettingsInput, 'channel' | 'dashboard'>;
  // Secrets that were entered before the stored server changed. None while they are out,
  // when the page can already show the server they were sent with.
  outdated: readonly DeliverySecret[];
  // What the Hub would refuse, by the rules it goes by.
  problems: readonly LimitProblem[];
  // Whether the stored channel has yet to be set up.
  isSetup: boolean;
  // Fields of the draft that a manager has locked since, which cannot apply.
  locked: readonly DeliveryField[];
  // Secrets the draft must enter before it can be sent.
  toEnter: readonly DeliverySecret[];
  task: DeliveryTask;
};

const problem = (field: DeliveryField, message: string): LimitProblem => ({
  field,
  kind: 'value',
  message,
  system: null,
});

// `device` is this browser, whose own changes are no surprise to its draft.
export const draftingOf = (
  read: DeliveryRead,
  task: DeliveryTask,
  device?: string,
): DeliveryDrafting => {
  const draft = task.draft ?? { base: read.stored, secrets: {}, typed: {} };
  const from = textOf(read.stored, 'channel.server');
  const server = draft.typed['channel.server']?.trim();
  const dashboard = draft.typed.dashboard?.trim();
  const isSetup = from === null;
  const entries = DELIVERY_SECRETS.flatMap((secret) => {
    const entry = draft.secrets[secret];
    return entry === undefined ? [] : [{ entry, secret }];
  });
  const outdated = entries
    .filter(({ entry }) => !task.isPending && entry.serverSetAt !== serverSetAt(read))
    .map(({ secret }) => secret);
  const entered = (secret: DeliverySecret) =>
    entries.find((each) => each.secret === secret && !outdated.includes(secret))?.entry.text;
  const token = entered('token');
  const topic = entered('topic') ?? undefined;
  const secrets = { ...(token !== undefined && { token }), ...(topic !== undefined && { topic }) };
  const given = DELIVERY_SECRETS.filter((secret) => secret in secrets);
  const held = DELIVERY_SECRETS.filter(
    (secret) => storedOf(read, secretField(secret))?.value === 'set',
  );
  const isLocked = (field: DeliveryField) => storedOf(read, field)?.manager != null;
  const locked = [
    ...ADDRESSES.filter((field) => draft.typed[field] !== undefined),
    ...entries.map(({ secret }) => secretField(secret)),
  ].filter(isLocked);
  let toEnter: readonly DeliverySecret[] = [];
  if (isSetup) {
    toEnter = DELIVERY_SECRETS.filter((secret) => secret === 'topic' && !given.includes(secret));
  } else if (!isLocked('channel.server')) {
    toEnter = secretsToEnter({ from, given, held, to: server ?? from });
  }
  return {
    changes: task.draft === undefined ? [] : changesSince(read, draft, device),
    drafted: [
      ...(server === undefined ? [] : (['channel.server'] as const)),
      ...given.map(secretField),
      ...(dashboard === undefined ? [] : (['dashboard'] as const)),
    ],
    input: {
      ...(server === undefined && given.length === 0
        ? {}
        : { channel: { ...(server !== undefined && { server }), ...secrets } }),
      ...(dashboard !== undefined && { dashboard }),
    },
    isSetup,
    locked,
    outdated,
    problems: [
      ...(server !== undefined && readAddress(server) === undefined
        ? [problem('channel.server', ADDRESS_RULE)]
        : []),
      ...(topic !== undefined && !isTopic(topic) ? [problem('channel.topic', TOPIC_RULE)] : []),
      ...(token != null && !isAccessToken(token) ? [problem('channel.token', TOKEN_RULE)] : []),
      ...(dashboard !== undefined && readAddress(dashboard) === undefined
        ? [problem('dashboard', ADDRESS_RULE)]
        : []),
    ].filter((each) => each.kind !== 'value' || !locked.some((field) => field === each.field)),
    task,
    toEnter,
  };
};

export const useDeliveryDraft = (read: DeliveryRead): DeliveryDrafting => {
  const { access } = useOperator();
  const task = deliveryTasks.useTasks().get(CHANNEL) ?? NO_DELIVERY_TASK;
  return draftingOf(read, task, access.kind === 'approved' ? access.device.id : undefined);
};

// What the page says of a draft of the channel that this browser can apply, or undefined.
// While the editor is open it says what it did before.
export const useChannelDraft = (read: DeliveryRead): string | undefined => {
  const { access } = useOperator();
  const { drafted, isSetup, outdated, task } = useDeliveryDraft(read);
  const count = drafted.length + outdated.length;
  let words: string | undefined;
  if (count > 0 && controlState(access, CHANGE_DELIVERY) !== 'hidden') {
    words = isSetup ? 'Not applied' : notApplied(count);
  }
  return useHeld(words, task.isEditing);
};

// Whether the page shows the draft whose answer was lost as stored. A secret shows
// only that one was set, which another tab of this browser can have done, so a draft
// that holds one is never found.
export const isFound = (read: DeliveryRead, { refusal }: DeliveryTask): boolean => {
  const sent = refusal?.kind === 'lost' ? refusal.sent : undefined;
  return (
    sent !== undefined &&
    secretsIn(sent).length === 0 &&
    ADDRESSES.every((field) => {
      const text = sent.typed[field];
      return text === undefined || isAsStored(text, textOf(read.stored, field));
    })
  );
};

export const secretsIn = (draft: DeliveryDraft | undefined): DeliverySecret[] =>
  DELIVERY_SECRETS.filter((secret) => draft?.secrets[secret] !== undefined);
