import { MAX_OPERATOR_BYTES, OPERATOR_PATH } from '@heimdall/schema';
import type { OperatorError } from '@heimdall/schema';
import { readBytes } from '@heimdall/service';

import { deviceCookie, keepCookie, newDeviceCookie } from './device-cookie.ts';
import type { DeviceCookie } from './device-cookie.ts';
import { isObject, NO_ANSWER } from './hub-call.ts';
import type { Body, CallHub, HubAnswer } from './hub-call.ts';
import { ownOrigin } from './request-origin.ts';

// The dashboard's side of the operator API for a browser: it passes the
// request to the Hub with the token from the browser's cookie, and the Hub
// decides (docs/reference/http.md#operator-api).

const answer = ({ body, retryAfter, status }: HubAnswer, setCookie?: string) =>
  Response.json(body, {
    headers: {
      'cache-control': 'no-store',
      ...(retryAfter === null ? {} : { 'retry-after': retryAfter }),
      ...(setCookie === undefined ? {} : { 'set-cookie': setCookie }),
    },
    status,
  });

const refuse = (status: number, body: OperatorError) => answer({ body, retryAfter: null, status });

const METHODS = new Set(['DELETE', 'GET', 'POST', 'PUT']);
// A path the Hub could route, so nothing encoded in it can leave the base path.
const PATH = /^(?:\/[A-Za-z0-9_-]+)+$/u;
// The reads whose question is in their query, of plain names and values. Nothing else
// of an address goes on.
const ASKS = new Set(['/retention-preview', '/system-purge-preview']);
const QUERY = /^(?:\?[A-Za-z0-9_=&-]{0,200})?$/u;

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

type Input = {
  callHub: CallHub;
  // Told why the Hub gave no usable answer, without the request or the answer.
  onError: (message: string) => void;
};

export const operatorHandler =
  ({ callHub, onError }: Input) =>
  async (request: Request): Promise<Response> => {
    const { method } = request;
    const { pathname, search } = new URL(request.url);
    const path = pathname.slice(OPERATOR_PATH.length);
    const query = method === 'GET' && ASKS.has(path) ? search : '';
    if (!METHODS.has(method) || !PATH.test(path) || !QUERY.test(query)) {
      return refuse(404, {
        code: 'unknown_operation',
        error: 'The dashboard forwards no such operation.',
      });
    }
    const origin = method === 'GET' ? undefined : ownOrigin(request);
    if (method !== 'GET' && origin === undefined) {
      return refuse(403, {
        code: 'cross_origin',
        error: 'The dashboard takes changes from its own pages only.',
      });
    }
    const sent = await readBytes(request, MAX_OPERATOR_BYTES);
    if (sent === undefined) {
      return refuse(400, { code: 'invalid_request', error: 'The request is too large.' });
    }
    const cookie = deviceCookie(request);
    const answered = await callHub({
      authorization: cookie === undefined ? undefined : `Bearer ${cookie.token}`,
      body:
        sent.byteLength > 0
          ? { bytes: new Uint8Array(sent), type: request.headers.get('content-type') }
          : undefined,
      method,
      path: `${path}${query}`,
    });
    const { body, status } = answered;
    if (path === '/devices' && method === 'POST' && status === 200 && origin !== undefined) {
      const { token, ...rest } = body;
      if (typeof token !== 'string') {
        onError('The Hub approved a device without a token.');
        return answer(NO_ANSWER);
      }
      return answer(
        { body: rest, retryAfter: null, status },
        keepCookie(newDeviceCookie(origin, token)),
      );
    }
    return answer(answered, renewedCookie({ body, cookie, isSelf: path === '/self', status }));
  };
