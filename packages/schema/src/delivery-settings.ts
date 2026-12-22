import { z } from 'zod';

// Alert delivery as Hub settings: the rules that the Hub and the dashboard's
// editor share, and the shape a caller gives and reads them in. The topic and the
// access token go in and never come out (docs/architecture.md, "What stays
// private").

// ntfy's own rule for a topic name.
const TOPIC = /^[-_A-Za-z0-9]{1,64}$/u;
// What an HTTP header carries without quoting.
const TOKEN = /^[!-~]{1,512}$/u;

export const isTopic = (typed: string) => TOPIC.test(typed);
export const isAccessToken = (typed: string) => TOKEN.test(typed);

// An http or https address as the Hub stores it, or undefined for any other. Its
// path ends in a slash, so that links resolve below it. An address is shown and a
// credential is not, so one with a user name, a password, a query, or a fragment
// is refused. So is the `…` that stands for a path the Hub does not show.
export const readAddress = (typed: string): string | undefined => {
  const url = URL.canParse(typed.trim()) ? new URL(typed.trim()) : undefined;
  if (
    url === undefined ||
    !/^https?:$/u.test(url.protocol) ||
    typed.includes('…') ||
    `${url.username}${url.password}${url.search}${url.hash}` !== ''
  ) {
    return undefined;
  }
  if (!url.pathname.endsWith('/')) {
    url.pathname = `${url.pathname}/`;
  }
  return url.href;
};

export const ADDRESS_RULE =
  'Give an http or https address without a user name, password, query, or fragment.';
export const TOPIC_RULE = 'Give a topic of 1 to 64 letters, digits, hyphens, or underscores.';
export const TOKEN_RULE = 'Give an access token without spaces.';

export const DELIVERY_SECRETS = ['topic', 'token'] as const;
export type DeliverySecret = (typeof DELIVERY_SECRETS)[number];

// The secrets a change of the ntfy server must enter again. The Hub never sends
// one to a server that it was not entered for. `held` are the ones the channel
// has, and `given` the ones the change enters or removes.
export const secretsToEnter = ({
  from,
  given,
  held,
  to,
}: {
  from: string | null;
  given: readonly DeliverySecret[];
  held: readonly DeliverySecret[];
  to: string;
}): DeliverySecret[] =>
  from === null || from === to ? [] : held.filter((secret) => !given.includes(secret));

// Why such a change is refused, by the secret it leaves out.
export const ENTER_AGAIN: Record<DeliverySecret, string> = {
  token:
    'Enter the access token again, or remove it. The Hub never sends it to a server that it was not entered for.',
  topic: 'Enter the topic again. The Hub never sends it to a server that it was not entered for.',
};

// Each field of the area. The channel's three have one lock.
export const DELIVERY_FIELDS = [
  'channel.server',
  'channel.topic',
  'channel.token',
  'dashboard',
  'on',
] as const;
export const DeliveryFieldSchema = z.enum(DELIVERY_FIELDS);
export type DeliveryField = z.infer<typeof DeliveryFieldSchema>;

// What a lock can cover, and so what a release names.
export const DELIVERY_LOCKS = ['channel', 'dashboard', 'on'] as const;

// How every read and record gives a secret.
export const SecretStateSchema = z.enum(['set', 'local_file', 'not_set']);
export type SecretState = z.infer<typeof SecretStateSchema>;

// A strict object that says nothing of a key it does not take. A secret typed in
// the wrong place would otherwise come back in the refusal.
const quiet = <T extends z.ZodRawShape>(shape: T) =>
  z.strictObject(shape, {
    error: (issue) =>
      issue.code === 'unrecognized_keys'
        ? `Give only these keys: ${Object.keys(shape).join(', ')}.`
        : undefined,
  });

const LocalFileSchema = quiet({ localFile: z.literal(true) });
const secret = (what: string) =>
  z
    .union([z.string(), LocalFileSchema], { error: 'Give text, or { "localFile": true }.' })
    .describe(
      `${what} It is stored encrypted and never shown again. { "localFile": true } takes it from the file that the Hub's startup configuration names.`,
    );
const ServerSchema = z
  .string()
  .describe('The ntfy server, by its final http or https address, without the topic.');
const DashboardSchema = z
  .string()
  .describe('The dashboard address that the link in each message opens.');
const TopicSchema = secret('The ntfy topic.');
const TokenSchema = secret('The access token, for a server that asks for one.');
const OnSchema = z.boolean().describe('Whether the Hub delivers alerts.');

// The delivery section of a configuration document. It gives the channel whole.
export const DeliveryDocumentSchema = quiet({
  channel: quiet({
    server: ServerSchema,
    token: TokenSchema.optional(),
    topic: TopicSchema,
  })
    .optional()
    .describe('The whole delivery channel. Without a token it has none.'),
  dashboard: DashboardSchema.optional(),
  on: OnSchema.optional(),
});
export type DeliveryDocument = z.infer<typeof DeliveryDocumentSchema>;

// What changing delivery takes, over the API and MCP alike. What it leaves out
// stays as it is.
export const ChangeDeliverySettingsInputSchema = quiet({
  channel: quiet({
    server: ServerSchema.optional().describe(
      'The ntfy server. A new one needs the topic again, and the token if one is set.',
    ),
    token: TokenSchema.nullable()
      .optional()
      .describe(
        'A new access token, which replaces the one that is set. Null removes it. Leave it out to keep it.',
      ),
    topic: TopicSchema.optional(),
  }).optional(),
  dashboard: DashboardSchema.optional(),
  on: OnSchema.optional(),
  version: z
    .int()
    .nonnegative()
    .describe('delivery.version.storedVersion of the hub_settings read this change follows.'),
});
export type ChangeDeliverySettingsInput = z.infer<typeof ChangeDeliverySettingsInputSchema>;

// The delivery that the running Hub uses, as its status row holds it.
// `unreadable` names each stored secret that this System's key cannot open, so
// the Hub sends nothing until it is entered again.
export const DeliveryInUseSchema = z.object({
  dashboard: z.string().nullable(),
  on: z.boolean(),
  server: z.string().nullable(),
  token: SecretStateSchema,
  topic: SecretStateSchema,
  unreadable: z.array(z.enum(DELIVERY_SECRETS)),
});
export type DeliveryInUse = z.infer<typeof DeliveryInUseSchema>;

const isRootPath = ({ pathname }: URL) => pathname === '/';

// An address as a reader may see it: never a credential in it, and of a server
// only whether it has a path, since a topic is often pasted there.
export const shownAddress = (field: 'channel.server' | 'dashboard', address: string): string => {
  if (!URL.canParse(address)) {
    return 'not an address';
  }
  const url = new URL(address);
  if (isRootPath(url)) {
    return url.origin;
  }
  return field === 'dashboard'
    ? `${url.origin}${url.pathname.replace(/\/$/u, '')}`
    : `${url.origin}/…`;
};
