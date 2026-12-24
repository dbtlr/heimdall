import { OPERATOR_PATH } from '@heimdall/schema';
import type { OperatorError } from '@heimdall/schema';

import { hubFinder } from './hub-address.ts';

// One request of the operator API from the dashboard to the Hub, with the
// caller's own credential. The Hub decides, and the dashboard writes nothing
// (docs/reference/http.md#operator-api).

// How long it waits for the Hub's whole answer.
const HUB_TIMEOUT_MS = 30_000;

export type Body = Record<string, unknown>;

// What the Hub answered, or the error that stands for no usable answer. Any
// status but 200 comes with an error's `code` and `error`.
export type HubAnswer = { body: Body; retryAfter: string | null; status: number };

export type HubRequest = {
  // The caller's `Authorization` header, which goes to the Hub and nowhere else.
  authorization: string | undefined;
  body?: { bytes: Uint8Array<ArrayBuffer> | string; type: string | null } | undefined;
  method: string;
  // The path below the operator API's base path, and its query from `?` on, if any.
  path: string;
};

export type CallHub = (request: HubRequest) => Promise<HubAnswer>;

const failed = (status: number, error: OperatorError): HubAnswer => ({
  body: error,
  retryAfter: null,
  status,
});

const unreachable = (error: string) => failed(502, { code: 'hub_unreachable', error });

const NO_ADDRESS = unreachable(
  'The dashboard does not know the Hub’s address, so it makes no changes.',
);

// The outcome of the change is unknown.
export const NO_ANSWER = unreachable(
  'The dashboard got no answer from the Hub; read the current state before you try again.',
);

export const isObject = (value: unknown): value is Body =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// The JSON object `response` holds, or undefined for any other body.
const objectIn = async (response: Response): Promise<Body | undefined> => {
  const text = await response.text();
  try {
    const value: unknown = JSON.parse(text);
    return isObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
};

// What stopped a request, such as ECONNREFUSED or TimeoutError. The
// message is left out, since it can quote an address.
const failureName = (error: unknown): string => {
  if (!(error instanceof Error)) {
    return 'unknown error';
  }
  return 'code' in error && typeof error.code === 'string' ? error.code : error.name;
};

export const hubCaller =
  ({
    hub,
    onError,
    timeoutMs = HUB_TIMEOUT_MS,
  }: {
    // The Hub's address, or undefined while there is none.
    hub: () => Promise<URL | undefined>;
    // Told why the Hub gave no usable answer, without the request or the answer.
    onError: (message: string) => void;
    timeoutMs?: number;
  }): CallHub =>
  async ({ authorization, body: sent, method, path }) => {
    const address = await hub();
    if (address === undefined) {
      return NO_ADDRESS;
    }
    let response: Response;
    let body: Body | undefined;
    try {
      response = await fetch(
        `${address.origin}${address.pathname.replace(/\/$/u, '')}${OPERATOR_PATH}${path}`,
        {
          ...(sent === undefined ? {} : { body: sent.bytes }),
          headers: {
            accept: 'application/json',
            ...(typeof sent?.type === 'string' ? { 'content-type': sent.type } : {}),
            ...(authorization === undefined ? {} : { authorization }),
          },
          method,
          // Straight to the Hub, so the token never goes to a proxy the environment names.
          proxy: false,
          redirect: 'manual',
          signal: AbortSignal.timeout(timeoutMs),
        },
      );
      body = await objectIn(response);
    } catch (error) {
      onError(`The Hub did not answer: ${failureName(error)}.`);
      return NO_ANSWER;
    }
    const { status } = response;
    if (status === 404 && typeof body?.code !== 'string') {
      return failed(404, {
        code: 'unknown_operation',
        error: 'This Hub version takes no changes from the dashboard. Upgrade the Hub.',
      });
    }
    if (body === undefined || (status !== 200 && typeof body.code !== 'string')) {
      onError(`The Hub’s address answered ${String(status)} without a Hub’s answer.`);
      return NO_ANSWER;
    }
    return { body, retryAfter: response.headers.get('retry-after'), status };
  };

// To stderr, which the Service appends to its log.
export const warn = (message: string) => {
  console.error('Changes to the Hub:', message);
};

// The running dashboard's way to its Hub, for a browser's change and an MCP
// client's alike.
export const callHub: CallHub = hubCaller({ hub: hubFinder(process.env, warn), onError: warn });
