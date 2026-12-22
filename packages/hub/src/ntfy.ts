import type { DeliveryChannel } from './delivery-config.ts';
import type { Message, Send } from './delivery.ts';
import { describeError } from './errors.ts';

export const SEND_TIMEOUT_MS = 10_000;

// ntfy's priorities: 4 breaks through Do Not Disturb on Android and is
// time-sensitive on iOS; 2 arrives without sound.
const PRIORITY = { high: 4, low: 2 } as const satisfies Record<Message['priority'], number>;
const TAGS = { high: ['rotating_light'], low: ['white_check_mark'] } as const;

// Whether a message that was not accepted is known not to have arrived
// (`failed`) or may have (`unknown`), with what to check in one sentence.
type Verdict = { outcome: 'failed' | 'unknown'; reason: string };

// A send ntfy did not accept. Neither its message nor its reason names the topic
// or the token. The message can name the server's host, and the reason never does.
export class SendError extends Error {
  readonly outcome: Verdict['outcome'];
  readonly reason: string;

  constructor(message: string, { outcome, reason }: Verdict) {
    super(message);
    this.name = 'SendError';
    this.outcome = outcome;
    this.reason = reason;
  }
}

const adviceFor = (status: number): string => {
  if (status >= 300 && status < 400) {
    return 'which is a redirect, so change the ntfy server to its final address';
  }
  if (status === 401 || status === 403) {
    return 'so check the topic and the access token';
  }
  if (status === 429) {
    return 'so it is limiting messages; wait before you send another';
  }
  return status >= 500
    ? 'so check the ntfy server and its log'
    : 'so check the server’s address and the topic';
};

// What an answer other than 2xx means. A proxy gives 502 and 504 when it lost or
// timed out on the server behind it, which can have taken the message.
export const statusVerdict = (status: number): Verdict =>
  status === 502 || status === 504
    ? {
        outcome: 'unknown',
        reason: `A proxy answered ${String(status)} for the ntfy server, so the message may or may not have arrived; check the device, then the ntfy server.`,
      }
    : {
        outcome: 'failed',
        reason: `The ntfy server answered ${String(status)}, ${adviceFor(status)}.`,
      };

// The codes of a request that ended before any of it was sent: no connection,
// or no TLS session.
const NOT_CONNECTED = new Set([
  'EAI_AGAIN',
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
]);
const NO_TLS = /^EPROTO$|CERT|^UNABLE_TO_/u;

// What a request that got no answer means. Only a code known to come before
// the request was sent says the message did not arrive.
export const unansweredVerdict = (error: unknown): Verdict => {
  const { code, name } = (error ?? {}) as { code?: unknown; name?: unknown };
  if (typeof code === 'string' && NOT_CONNECTED.has(code)) {
    return {
      outcome: 'failed',
      reason:
        'The ntfy server was not reached, so check that it is running and that its address is right.',
    };
  }
  if (typeof code === 'string' && NO_TLS.test(code)) {
    return {
      outcome: 'failed',
      reason:
        'No secure connection to the ntfy server could be made, so check its certificate and its address.',
    };
  }
  return {
    outcome: 'unknown',
    reason:
      name === 'TimeoutError'
        ? `The ntfy server did not answer within ${String(SEND_TIMEOUT_MS / 1000)} seconds, so the message may or may not have arrived; check the device, then the ntfy server.`
        : 'The connection ended before the ntfy server answered, so the message may or may not have arrived; check the device, then the ntfy server.',
  };
};

// Bun quotes the whole address in some errors, and an address can hold a
// credential.
export const withoutAddress = (message: string) => message.replaceAll(/ fetching "[^"]*"/gu, '');

// A user name and password that an imported address held are kept as the header
// they make. A token has no space, so it never reads as one.
const authorizationOf = (token: string) => (token.startsWith('Basic ') ? token : `Bearer ${token}`);

// Sends to the channel's ntfy server as one JSON publish to the server's
// address, so the topic travels in the body and the token in a header. Anything
// but a 2xx answer throws a `SendError`.
export const ntfySender =
  (channel: DeliveryChannel): Send =>
  async (message) => {
    const response = await fetch(channel.url, {
      body: JSON.stringify({
        click: message.click,
        message: message.message,
        priority: PRIORITY[message.priority],
        tags: TAGS[message.priority],
        title: message.title,
        topic: channel.topic,
      }),
      headers: {
        'Content-Type': 'application/json',
        ...(channel.token === undefined ? {} : { Authorization: authorizationOf(channel.token) }),
      },
      method: 'POST',
      // Following a redirect would turn the publish into a GET without its body,
      // which a server can answer 200 without publishing anything.
      redirect: 'manual',
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    }).catch((error: unknown) => {
      throw new SendError(withoutAddress(describeError(error)), unansweredVerdict(error));
    });
    // The status is the answer, whatever happens to the rest of the body.
    await response.body?.cancel().catch(() => undefined);
    if (!response.ok) {
      const { status } = response;
      throw new SendError(`The ntfy server answered ${String(status)}.`, statusVerdict(status));
    }
  };
