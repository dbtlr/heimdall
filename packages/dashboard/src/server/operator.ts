import { MAX_OPERATOR_BYTES, OPERATOR_PATH } from '@heimdall/schema';
import type { OperatorError } from '@heimdall/schema';
import { readBytes } from '@heimdall/service';

import { deviceCookie, keepCookie, newDeviceCookie } from './device-cookie.ts';
import type { DeviceCookie } from './device-cookie.ts';
import { ownOrigin } from './request-origin.ts';

// The dashboard's side of the operator API: it passes a browser's request to
// the Hub with the token from the browser's cookie, and the Hub decides. It
// writes nothing and grants nothing (docs/reference/http.md#operator-api).

// How long it waits for the Hub's whole answer.
const HUB_TIMEOUT_MS = 30_000;

type Body = Record<string, unknown>;

const answer = (
  status: number,
  body: Body | OperatorError,
  { retryAfter, setCookie }: { retryAfter?: string | null; setCookie?: string | undefined } = {},
) =>
  Response.json(body, {
    headers: {
      'cache-control': 'no-store',
      ...(typeof retryAfter === 'string' ? { 'retry-after': retryAfter } : {}),
      ...(setCookie === undefined ? {} : { 'set-cookie': setCookie }),
    },
    status,
  });

const unreachable = (error: string) =>
  answer(502, { code: 'hub_unreachable', error } satisfies OperatorError);

const NO_ADDRESS = 'The dashboard does not know the Hub’s address, so it makes no changes.';
const NO_ANSWER =
  'The dashboard got no answer from the Hub; read the current state before you try again.';

const unknownOperation = (error: string) =>
  answer(404, { code: 'unknown_operation', error } satisfies OperatorError);

const METHODS = new Set(['DELETE', 'GET', 'POST', 'PUT']);
// A path the Hub could route, so nothing encoded in it can leave the base path.
const PATH = /^(?:\/[A-Za-z0-9_-]+)+$/u;

const isObject = (value: unknown): value is Body =>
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

// Gives the browser's cookie its full age again when a page asks who it is and
// the Hub knows it. One the Hub refuses stays: browsers share cookies across the
// ports of a host name, so it can belong to another dashboard there.
const renewedCookie = ({
  body,
  cookie,
  isSelf,
  status,
}: {
  body: Body;
  cookie: DeviceCookie | undefined;
  isSelf: boolean;
  status: number;
}): string | undefined =>
  cookie !== undefined && isSelf && status === 200 && isObject(body.caller)
    ? keepCookie(cookie)
    : undefined;

// What stopped a request, such as ECONNREFUSED or TimeoutError. The
// message is left out, since it can quote an address.
const failureName = (error: unknown): string => {
  if (!(error instanceof Error)) {
    return 'unknown error';
  }
  return 'code' in error && typeof error.code === 'string' ? error.code : error.name;
};

type Input = {
  // The Hub's address, or undefined while there is none.
  hub: () => Promise<URL | undefined>;
  // Told why the Hub gave no usable answer, without the request or the answer.
  onError: (message: string) => void;
  timeoutMs?: number;
};

export const operatorHandler =
  ({ hub, onError, timeoutMs = HUB_TIMEOUT_MS }: Input) =>
  async (request: Request): Promise<Response> => {
    const { method } = request;
    const path = new URL(request.url).pathname.slice(OPERATOR_PATH.length);
    if (!METHODS.has(method) || !PATH.test(path)) {
      return unknownOperation('The dashboard forwards no such operation.');
    }
    const origin = method === 'GET' ? undefined : ownOrigin(request);
    if (method !== 'GET' && origin === undefined) {
      return answer(403, {
        code: 'cross_origin',
        error: 'The dashboard takes changes from its own pages only.',
      });
    }
    const sent = await readBytes(request, MAX_OPERATOR_BYTES);
    if (sent === undefined) {
      return answer(400, { code: 'invalid_request', error: 'The request is too large.' });
    }
    const address = await hub();
    if (address === undefined) {
      return unreachable(NO_ADDRESS);
    }
    const cookie = deviceCookie(request);
    const type = request.headers.get('content-type');
    let response: Response;
    let body: Body | undefined;
    try {
      response = await fetch(
        `${address.origin}${address.pathname.replace(/\/$/u, '')}${OPERATOR_PATH}${path}`,
        {
          ...(sent.byteLength > 0 ? { body: new Uint8Array(sent) } : {}),
          headers: {
            accept: 'application/json',
            ...(type === null ? {} : { 'content-type': type }),
            ...(cookie === undefined ? {} : { authorization: `Bearer ${cookie.token}` }),
          },
          method,
          redirect: 'manual',
          signal: AbortSignal.timeout(timeoutMs),
        },
      );
      body = await objectIn(response);
    } catch (error) {
      onError(`The Hub did not answer: ${failureName(error)}.`);
      return unreachable(NO_ANSWER);
    }
    const { status } = response;
    if (status === 404 && typeof body?.code !== 'string') {
      return unknownOperation(
        'This Hub version takes no changes from the dashboard. Upgrade the Hub.',
      );
    }
    if (body === undefined || (status !== 200 && typeof body.code !== 'string')) {
      onError(`The Hub’s address answered ${String(status)} without a Hub’s answer.`);
      return unreachable(NO_ANSWER);
    }
    if (path === '/devices' && method === 'POST' && status === 200 && origin !== undefined) {
      const { token, ...rest } = body;
      if (typeof token !== 'string') {
        onError('The Hub approved a device without a token.');
        return unreachable(NO_ANSWER);
      }
      return answer(200, rest, { setCookie: keepCookie(newDeviceCookie(origin, token)) });
    }
    return answer(status, body, {
      retryAfter: response.headers.get('retry-after'),
      setCookie: renewedCookie({ body, cookie, isSelf: path === '/self', status }),
    });
  };
