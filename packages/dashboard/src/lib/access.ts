import {
  BUILTIN_RETENTION,
  CLIENT_GRANTS,
  PURGE_SCOPES,
  readOverrideField,
  RETENTION_FIELDS,
  WithdrawnCodesSchema,
} from '@heimdall/schema';
import type { ChangeRecord, ClientGrant, PurgeScope, RetentionField } from '@heimdall/schema';

import type { Outcome } from '../components/patterns/outcome-line.tsx';
import type { AccessChange, ChangeCursor, Issuer } from '../server/access-types.ts';
import { capitalized, FIELD_NAMES } from './delivery-words.ts';
import { listNames } from './phrase.ts';
import { priceSettingText } from './price-words.ts';
import { daysText, WINDOW_WORDS } from './retention-draft.ts';
import { formatDated, formatDateYear, formatSpanShort, localMonth, silenceLeft } from './time.ts';

// The words of the Access page and of approving a browser.

// The page's sections, in its order.
export const ACCESS_SECTIONS = [
  { key: 'devices', label: 'Devices' },
  { key: 'clients', label: 'Clients' },
  { key: 'changes', label: 'Recent changes' },
] as const;

export type AccessSection = (typeof ACCESS_SECTIONS)[number]['key'];

const HUB_COMMAND_LINE = 'Hub command line';

// Who approved a device or issued a code, in a table's cell.
export const issuerName = (issuer: Issuer): string =>
  issuer.kind === 'cli' ? HUB_COMMAND_LINE : issuer.name;

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

// When a device or a client last made a request, from the time the Hub stored.
// It stores a use at most once an hour, so a stored time within the hour says
// no more than that.
export const lastUsed = (at: number | undefined, now: number): string => {
  if (at === undefined) {
    return 'Never';
  }
  return now - at < HOUR_MS ? 'In the last hour' : `${formatSpanShort(now - at)} ago`;
};

// `lastUsed` as a sentence's start: "Used 2 h ago", "Never used".
export const lastUsedText = (at: number | undefined, now: number): string =>
  at === undefined ? 'Never used' : `Used ${lastUsed(at, now).replace(/^In/u, 'in')}`;

// A date that can be years old: "Today 14:02", "12 Dec 09:14", or
// "3 Nov 2025" from another year.
export const formatSince = (t: number, now: number, timeZone: string): string =>
  localMonth(t, timeZone).year === localMonth(now, timeZone).year || now - t < DAY_MS
    ? formatDated(t, now, timeZone)
    : formatDateYear(t, timeZone);

// Each grant by name, what it lets a client do after "may", and what that means.
export const GRANT_WORDS: Record<ClientGrant, { does: string; hint: string; label: string }> = {
  condition_limits: {
    does: 'change Condition limits',
    hint: 'For the fleet and for each System.',
    label: 'Change Condition limits',
  },
  configuration_document: {
    does: 'apply a configuration document',
    hint: 'Sets and locks Hub settings under this client’s name.',
    label: 'Apply a configuration document',
  },
  delivery_settings: {
    does: 'change alert delivery',
    hint: 'The ntfy server, topic and token, and whether delivery is on.',
    label: 'Change alert delivery',
  },
  delivery_test: {
    does: 'test alert delivery',
    hint: 'Send a low-priority test message to the active channel.',
    label: 'Test alert delivery',
  },
  pairing_codes: {
    does: 'issue and withdraw Pairing codes',
    hint: 'Includes replacement codes for paired Systems.',
    label: 'Issue and withdraw Pairing codes',
  },
  prices: {
    does: 'change prices',
    hint: 'The price source and each dated override.',
    label: 'Change prices',
  },
  purge_monitoring: {
    does: 'purge monitoring history',
    hint: 'Deletes all that an unpaired System’s Reports left, with its own Hub settings.',
    label: 'Purge monitoring history',
  },
  purge_transcripts: {
    does: 'purge transcripts',
    hint: 'Deletes an unpaired System’s transcripts, with their Sessions and costs.',
    label: 'Purge transcripts',
  },
  retention: {
    does: 'lengthen retention windows',
    hint: 'How long raw Vitals and rollups are kept. It cannot shorten one, which deletes history.',
    label: 'Lengthen retention windows',
  },
  shorten_retention: {
    does: 'shorten retention windows',
    hint: 'Deletes every System’s raw Vitals or rollups from before the new window.',
    label: 'Shorten retention windows',
  },
  silence: {
    does: 'silence Systems',
    hint: 'Start, replace and clear silences. Conditions still show.',
    label: 'Silence Systems',
  },
  unpair: {
    does: 'unpair Systems',
    hint: 'Revokes a System’s token. Its history stays.',
    label: 'Unpair Systems',
  },
};

export const grantCount = (count: number) => `${String(count)} ${count === 1 ? 'grant' : 'grants'}`;

// The grants a person changed and has not saved: whether the client should have
// each one. It holds no other grant, so saving it never touches one that
// somebody else changed meanwhile.
export type GrantDraft = Readonly<Partial<Record<ClientGrant, boolean>>>;

const draftOf = (draft: GrantDraft, keeps: (grant: ClientGrant) => boolean): GrantDraft =>
  Object.fromEntries(Object.entries(draft).filter(([grant]) => isGrant(grant) && keeps(grant)));

// What is left of a draft beside what the Hub holds.
export const unsavedDraft = (saved: readonly ClientGrant[], draft: GrantDraft): GrantDraft =>
  draftOf(draft, (grant) => draft[grant] !== saved.includes(grant));

// `draft` as the change it asks the Hub for, which leaves every other grant alone.
export const draftedEdit = (draft: GrantDraft) => ({
  added: CLIENT_GRANTS.filter((grant) => draft[grant] === true),
  removed: CLIENT_GRANTS.filter((grant) => draft[grant] === false),
});

export const toggledDraft = (
  saved: readonly ClientGrant[],
  draft: GrantDraft,
  grant: ClientGrant,
): GrantDraft =>
  unsavedDraft(saved, { ...draft, [grant]: !(draft[grant] ?? saved.includes(grant)) });

const isGrant = (value: unknown): value is ClientGrant =>
  typeof value === 'string' && Object.hasOwn(GRANT_WORDS, value);

const LIST = new Intl.ListFormat('en', { type: 'conjunction' });

const grantsIn = (value: unknown): string =>
  LIST.format(
    (Array.isArray(value) ? value : []).map((grant) =>
      isGrant(grant) ? GRANT_WORDS[grant].does : String(grant),
    ),
  );

const detailOf = (value: unknown, key: string): unknown =>
  typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined;

const textIn = (value: unknown, key: string): string | undefined => {
  const text = detailOf(value, key);
  return typeof text === 'string' ? text : undefined;
};

// The settings that a change of Hub settings edited, with the values the Hub recorded.
// It records no secret, and an address without its query, but no text here gives one.
const editsIn = (detail: { edits?: unknown } | null) =>
  Array.isArray(detail?.edits)
    ? detail.edits.map((edit) => ({
        field: textIn(edit, 'field') ?? '',
        previous: detailOf(edit, 'previous') ?? null,
        value: detailOf(edit, 'value') ?? null,
      }))
    : [];

const deliveryChanged = (detail: AccessChange['detail']): string => {
  const edits = editsIn(detail);
  const names = Object.entries(FIELD_NAMES)
    .filter(([name]) => name !== 'on' && edits.some(({ field }) => field === name))
    .map(([, name]) => name);
  const turned = edits.find(({ field }) => field === 'on');
  if (turned !== undefined) {
    const to = `Alert delivery turned ${turned.value === true ? 'on' : 'off'}`;
    return names.length === 0 ? to : `${to}, with a new ${listNames(names)}`;
  }
  return `Alert delivery changed${names.length === 0 ? '' : `: ${listNames(names)}`}`;
};

const pricesChanged = (detail: AccessChange['detail']): string => {
  const [only, ...others] = editsIn(detail);
  if (only === undefined || others.length > 0) {
    return `${String(others.length + (only === undefined ? 0 : 1))} price settings changed`;
  }
  let did = 'changed';
  if (only.field !== 'source' && only.previous === null) {
    did = 'added';
  } else if (only.field !== 'source' && only.value === null) {
    did = 'removed';
  }
  return `${capitalized(priceSettingText(only.field, 'price override'))} ${did}`;
};

const windowName = (field: RetentionField) => `${WINDOW_WORDS[field].name} window`;

// Each retention window that changed, from what to what. One without a value has the
// built-in length.
const windowChanges = (detail: { edits?: unknown } | null) => {
  const edits = editsIn(detail);
  return RETENTION_FIELDS.flatMap((field) => {
    const edit = edits.find((each) => each.field === field);
    const daysOf = (value: unknown) =>
      typeof value === 'number' ? value : BUILTIN_RETENTION[field];
    const [was, days] = [daysOf(edit?.previous), daysOf(edit?.value)];
    if (edit === undefined || days === was) {
      return edit === undefined
        ? []
        : [{ shortens: false, text: `${windowName(field)} kept at ${daysText(days)}` }];
    }
    const shortens = days < was;
    const did = shortens ? 'shortened' : 'lengthened';
    const text = `${windowName(field)} ${did} from ${was.toLocaleString('en-US')} to ${daysText(days)}`;
    return [{ shortens, text }];
  });
};
const retentionChanged = (detail: AccessChange['detail']): string =>
  capitalized(LIST.format(windowChanges(detail).map(({ text }) => text)));

// A configuration document that was applied. It can hold any setting, so only a
// deletion is named.
const documentApplied = (name: string, detail: AccessChange['detail']): string => {
  const retention = detailOf(detailOf(detail, 'areas'), 'retention');
  const shortened = windowChanges({ edits: detailOf(retention, 'edits') }).filter(
    ({ shortens }) => shortens,
  );
  const applied = `Configuration document of ${name} applied`;
  return shortened.length === 0
    ? applied
    : `${applied}, with the ${LIST.format(shortened.map(({ text }) => text))}`;
};

const PURGED: Record<PurgeScope, string> = {
  monitoring: 'monitoring history',
  transcripts: 'transcripts',
};
// What a purge covers: "Monitoring history and transcripts of server-1".
const purgeSubject = (name: string, detail: AccessChange['detail']): string => {
  const scope = detailOf(detail, 'scope');
  const parts = PURGE_SCOPES.filter((part) => Array.isArray(scope) && scope.includes(part));
  return `${capitalized(LIST.format(parts.map((part) => PURGED[part])) || 'history')} of ${name}`;
};

// A released setting, in words where it is one of delivery, prices, or retention.
const RELEASED: Record<string, string> = {
  channel: 'Delivery channel',
  dashboard: 'Dashboard address for alert delivery',
  on: 'On or off setting of alert delivery',
  rawVitalsDays: capitalized(windowName('rawVitalsDays')),
  rollupDays: capitalized(windowName('rollupDays')),
};
const releasedName = (detail: AccessChange['detail']): string => {
  const field = textIn(detail, 'field') ?? 'A setting';
  if (field === 'source' || readOverrideField(field) !== undefined) {
    return capitalized(priceSettingText(field, 'price override'));
  }
  return RELEASED[field] ?? `${field} for ${textIn(detail, 'system') ?? 'the fleet'}`;
};

const codesWord = (systems: readonly string[]) =>
  systems.length === 1 ? 'Pairing code' : 'Pairing codes';

// The Systems whose Pairing codes a change of the device or client that issued them
// withdrew. Undefined when the Hub recorded none, not even an empty list: it is too old to
// withdraw them.
const withdrawnIn = (detail: unknown): string[] | undefined =>
  WithdrawnCodesSchema.safeParse(detail).data?.pairingCodes.map(({ system }) => system);

// `did`, with the Pairing codes that it withdrew.
const withCodes = (did: string, detail: AccessChange['detail']): string => {
  const systems = withdrawnIn(detail) ?? [];
  return systems.length === 0
    ? did
    : `${did}, which withdrew its ${codesWord(systems)} for ${listNames(systems)}`;
};

// What a question or an editor says of the waiting Pairing codes that a change withdraws:
// `said` puts the codes in its sentence. Undefined when none waits.
const endsCodes = (
  systems: readonly string[],
  said: (codes: string) => string,
): string | undefined =>
  systems.length === 0
    ? undefined
    : `${said(`the ${codesWord(systems)} it issued for ${listNames(systems)}`)} Systems already paired stay paired.`;

const areWithdrawn = (systems: readonly string[]) =>
  `${systems.length === 1 ? 'is' : 'are'} withdrawn.`;

export const revokingWithdraws = (systems: readonly string[]) =>
  endsCodes(systems, (codes) => `This also withdraws ${codes}.`);

export const replacingWithdraws = (systems: readonly string[]) =>
  endsCodes(systems, (codes) => `${capitalized(codes)} ${areWithdrawn(systems)}`);

export const savingWithdraws = (systems: readonly string[]) =>
  endsCodes(systems, (codes) => `Saving withdraws ${codes}.`);

type Made = Pick<ChangeRecord, 'detail'>;

const leftWaiting = (name: string) =>
  `This Hub version did not withdraw the Pairing codes ${name} issued. One that waits still works until it expires or is withdrawn under Collectors. Upgrade the Hub.`;

const itsCodes = (systems: readonly string[]): string | undefined =>
  systems.length === 0
    ? undefined
    : `Its ${codesWord(systems)} for ${listNames(systems)} ${areWithdrawn(systems)}`;

// `text`, with what became of the Pairing codes `name` had waiting in a change that ends
// them.
const codesNotice = (text: string, name: string, { detail }: Made): Outcome => {
  const systems = withdrawnIn(detail);
  return systems === undefined
    ? { detail: leftWaiting(name), kind: 'done', text }
    : { kind: 'done', text: [text, itsCodes(systems)].filter(Boolean).join(' ') };
};

// What came of revoking `name`. `change` is null when somebody else revoked it first.
export const revokedNotice = (name: string, change: Made | null): Outcome =>
  change === null
    ? { kind: 'done', text: `${name} revoked.` }
    : codesNotice(`${name} revoked.`, name, change);

// What came of saving the grants of `name`. `change` is null when the Hub held them
// already. Only the loss of the grant to issue Pairing codes ends the waiting ones.
export const grantsNotice = (name: string, change: Made | null): Outcome => {
  const text = `Grants of ${name} saved.`;
  const removed = detailOf(change?.detail, 'removed');
  return change !== null && Array.isArray(removed) && removed.includes('pairing_codes')
    ? codesNotice(text, name, change)
    : { kind: 'done', text };
};

// What stands beside the new token of client `name` about the Pairing codes issued before.
export const replacedNote = (name: string, { detail }: Made): string | undefined => {
  const systems = withdrawnIn(detail);
  return systems === undefined ? leftWaiting(name) : itsCodes(systems);
};

// What each operation did, by the names the Hub recorded.
const DID: Record<string, (name: string, change: AccessChange) => string> = {
  apply_configuration_document: (name, { detail }) => documentApplied(name, detail),
  approve_device: (name) => `Device ${name} approved`,
  change_condition_limits: (_, { detail }) => {
    const edits = editsIn(detail).length;
    return `${edits === 1 ? '1 Condition limit' : `${String(edits)} Condition limits`} changed`;
  },
  change_delivery_settings: (_, { detail }) => deliveryChanged(detail),
  change_prices: (_, { detail }) => pricesChanged(detail),
  change_retention: (_, { detail }) => retentionChanged(detail),
  clear_silence: (name) => `Silence on ${name} cleared`,
  create_client: (name) => `Client ${name} added`,
  issue_approval_code: () => 'Approval code issued',
  issue_pairing_code: (name, { detail }) =>
    `Pairing code issued for ${name}${detail?.replaced ? ', replacing the one waiting' : ''}`,
  purge_system: (name, { detail }) => `${purgeSubject(name, detail)} purged`,
  release_setting: (_, { detail }) =>
    `${releasedName(detail)} released from ${textIn(detail, 'manager') ?? 'its manager'}`,
  rename_device: (name, { detail }) =>
    `Device ${textIn(detail, 'previousName') ?? ''} renamed to ${name}`,
  replace_client_token: (name, { detail }) => withCodes(`Token of client ${name} replaced`, detail),
  revoke_client: (name, { detail }) => withCodes(`Client ${name} revoked`, detail),
  revoke_device: (name, { detail }) => withCodes(`Device ${name} revoked`, detail),
  set_client_grants: (name, { detail }) => {
    const [added, removed] = [grantsIn(detail?.added), grantsIn(detail?.removed)];
    const did = `Client ${name} ${[
      ...(added === '' ? [] : [`may now ${added}`]),
      ...(removed === '' ? [] : [`may no longer ${removed}`]),
    ].join(', and ')}`;
    return withCodes(did, detail);
  },
  set_silence: (name, { at, detail }) => {
    const until = Date.parse(textIn(detail, 'until') ?? '');
    const span = Number.isNaN(until) ? '' : ` for ${silenceLeft(at, until)}`;
    return `${name} silenced${span}${detail?.replaced ? ', replacing its earlier silence' : ''}`;
  },
  test_delivery: () => 'Delivery test sent',
  unpair_system: (name, { detail }) => {
    const ended = [
      ...(detail?.silence ? ['silence'] : []),
      ...(detail?.pairingCode ? ['waiting Pairing code'] : []),
    ];
    return `${name} unpaired${ended.length === 0 ? '' : `, which ended its ${ended.join(' and ')}`}`;
  },
  withdraw_approval_code: () => 'Approval code withdrawn',
  withdraw_pairing_code: (name) => `Pairing code withdrawn for ${name}`,
};

// The same operations as something a caller tried, after "tried to".
const TRIED: Record<string, string> = {
  apply_configuration_document: 'apply a configuration document',
  change_condition_limits: 'change Condition limits',
  change_delivery_settings: 'change alert delivery',
  change_prices: 'change prices',
  change_retention: 'change retention',
  clear_silence: 'clear a silence',
  create_client: 'add a client',
  issue_approval_code: 'issue an approval code',
  issue_pairing_code: 'issue a Pairing code',
  purge_system: 'purge a System',
  release_setting: 'release a managed setting',
  rename_device: 'rename a device',
  replace_client_token: 'replace a client’s token',
  revoke_client: 'revoke a client',
  revoke_device: 'revoke a device',
  set_client_grants: 'change a client’s grants',
  set_silence: 'silence a System',
  test_delivery: 'test alert delivery',
  unpair_system: 'unpair a System',
  withdraw_approval_code: 'withdraw an approval code',
  withdraw_pairing_code: 'withdraw a Pairing code',
};

// An operation a later Hub added, as its own words: `set_widget` is "set widget".
const spelled = (operation: string) => operation.replaceAll('_', ' ');

const times = (count: number) => (count === 1 ? 'once' : `${String(count)} times`);

const whatHappened = (change: AccessChange): string => {
  const { count, detail, operation, outcome, target } = change;
  if (outcome === 'refused') {
    // Only a change that would not be valid says what it was.
    if (detail !== null) {
      return `Could not ${TRIED[operation] ?? spelled(operation)}, tried ${times(count)} that day`;
    }
    return `Not allowed to ${TRIED[operation] ?? spelled(operation)}, tried ${times(count)} that day`;
  }
  const did = DID[operation]?.(target?.name ?? 'unknown', change);
  if (outcome === 'applied') {
    return did ?? `${spelled(operation)}${target?.name ? `: ${target.name}` : ''}`;
  }
  // A purge outlasts its request, and is only recorded as applied once it is done.
  if (operation === 'purge_system') {
    const subject = purgeSubject(target?.name ?? 'unknown', detail);
    return `${subject} ${outcome === 'failed' ? 'not purged' : 'being purged'}`;
  }
  // Only a delivery test acts outside the Hub, so only it can end otherwise.
  const subject = operation === 'test_delivery' ? 'Delivery test' : spelled(operation);
  const [failed, unknown] =
    operation === 'test_delivery'
      ? ['not sent', 'may have been sent']
      : ['did not go through', 'may have gone through'];
  return `${subject} ${outcome === 'failed' ? failed : unknown}`;
};

// A change in plain words: what happened, why when it did not go through, and
// who made it. A device's approval names whoever issued its code, since the
// record's actor is the device itself.
export const changeWords = (
  change: AccessChange,
): { by: string; reason: string | undefined; text: string } => {
  const { actor, detail, operation, outcome, reason } = change;
  const by =
    operation === 'approve_device' && outcome === 'applied'
      ? `with a code from ${textIn(detailOf(detail, 'issuedBy'), 'name') ?? `the ${HUB_COMMAND_LINE}`}`
      : `by ${actor.name ?? `the ${HUB_COMMAND_LINE}`}`;
  return {
    by,
    // The words of a refusal for want of authority say that the caller was not allowed.
    // Which grant was missing stays in the record.
    reason: outcome === 'refused' && detail === null ? undefined : (reason ?? undefined),
    text: whatHappened(change),
  };
};

// A page of changes in the address, and back.
export const cursorText = ({ id, lastAt }: ChangeCursor) => `${String(lastAt)}-${id}`;

export const readCursor = (text: unknown): ChangeCursor | undefined => {
  const found = typeof text === 'string' ? /^(\d{1,15})-([1-9]\d{0,17})$/u.exec(text) : null;
  const [, lastAt, id] = found ?? [];
  return lastAt === undefined || id === undefined ? undefined : { id, lastAt: Number(lastAt) };
};

const BROWSERS: readonly (readonly [RegExp, string])[] = [
  [/\bEdg(?:e|A|iOS)?\//u, 'Edge'],
  [/\bOPR\//u, 'Opera'],
  [/\b(?:Firefox|FxiOS)\//u, 'Firefox'],
  [/\b(?:Chrome|CriOS)\//u, 'Chrome'],
  [/\bSafari\//u, 'Safari'],
];

const MACHINES: readonly (readonly [RegExp, string])[] = [
  [/\bMac OS X\b/u, 'Mac'],
  [/\bWindows\b/u, 'Windows'],
  [/\bCrOS\b/u, 'Chromebook'],
  [/\bLinux\b/u, 'Linux'],
];

const named = (names: readonly (readonly [RegExp, string])[], userAgent: string) =>
  names.find(([pattern]) => pattern.test(userAgent))?.[1];

// A name to suggest for this browser, which the person can change. A phone or
// tablet goes by its own name, with "app" for one opened from its home screen,
// and a computer by its browser: "iPhone", "iPhone app", "Firefox on Linux".
export const suggestedName = ({
  isInstalled,
  touchPoints,
  userAgent,
}: {
  isInstalled: boolean;
  touchPoints: number;
  userAgent: string;
}): string => {
  const app = isInstalled ? ' app' : '';
  if (/\biPhone\b/u.test(userAgent)) {
    return `iPhone${app}`;
  }
  // An iPad says it is a Mac, and no Mac has a touch screen.
  if (/\biPad\b/u.test(userAgent) || (/\bMacintosh\b/u.test(userAgent) && touchPoints > 1)) {
    return `iPad${app}`;
  }
  if (/\bAndroid\b/u.test(userAgent)) {
    return `Android${/\bMobile\b/u.test(userAgent) ? ' phone' : ' tablet'}${app}`;
  }
  const machine = named(MACHINES, userAgent);
  const browser = named(BROWSERS, userAgent) ?? 'Browser';
  return `${browser}${machine === undefined ? '' : ` on ${machine}`}${app}`;
};

type Named = { id: string; name: string };

// The title of Access, or of the device or client whose page is open under it. A Hub
// too old for either has no names to give.
export const accessTitle = (
  read: { clients: readonly Named[]; devices: readonly Named[] } | undefined,
  { clientId, deviceId }: { clientId?: string; deviceId?: string },
): string => {
  if (read === undefined || (clientId ?? deviceId) === undefined) {
    return 'Access';
  }
  const name =
    clientId === undefined
      ? (read.devices.find(({ id }) => id === deviceId)?.name ?? 'Device not found')
      : (read.clients.find(({ id }) => id === clientId)?.name ?? 'Client not found');
  return `${name} · Access`;
};
