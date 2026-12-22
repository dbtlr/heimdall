import { OPERATOR_PATH } from '@heimdall/schema';

// The cookie that holds an approved device's token. Its name says whether it
// was set over HTTPS, so renewing or deleting it needs no other word on that.
const SECURE_NAME = '__Secure-heimdall-device';
const PLAIN_NAME = 'heimdall-device';

export type DeviceCookie = { name: string; token: string };

// A token as the Hub issues it: base64url.
const TOKEN = /^[A-Za-z0-9_-]+$/u;

// 400 days, the longest a browser keeps a cookie.
const MAX_AGE_S = 400 * 86_400;

// The device cookie a request carried, the secure one when it carried both.
export const deviceCookie = (request: Request): DeviceCookie | undefined => {
  const pairs = (request.headers.get('cookie') ?? '').split(';').map((pair) => {
    const at = pair.indexOf('=');
    return { name: pair.slice(0, Math.max(at, 0)).trim(), token: pair.slice(at + 1).trim() };
  });
  return [SECURE_NAME, PLAIN_NAME]
    .map((name) => pairs.find((pair) => pair.name === name && TOKEN.test(pair.token)))
    .find((pair) => pair !== undefined);
};

// The cookie for a token redeemed on a page of `origin`.
export const newDeviceCookie = (origin: URL, token: string): DeviceCookie => ({
  name: origin.protocol === 'https:' ? SECURE_NAME : PLAIN_NAME,
  token,
});

// The Set-Cookie value that keeps `cookie` for its full age from now.
export const keepCookie = ({ name, token }: DeviceCookie) =>
  [
    `${name}=${token}`,
    `Path=${OPERATOR_PATH}`,
    `Max-Age=${String(MAX_AGE_S)}`,
    'HttpOnly',
    'SameSite=Strict',
    ...(name === SECURE_NAME ? ['Secure'] : []),
  ].join('; ');
