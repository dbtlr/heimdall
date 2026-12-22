import { expect, test } from 'bun:test';

import { ownOrigin } from './request-origin.ts';

const originOf = (headers: Record<string, string>) =>
  ownOrigin(new Request('http://dashboard.test/', { headers }))?.origin;

test.each([
  [
    'a proxy rewrote Host',
    { host: '127.0.0.1:3000', origin: 'https://h.example', 'sec-fetch-site': 'same-origin' },
  ],
  ['plain HTTP', { host: '192.0.2.10:3000', origin: 'http://192.0.2.10:3000' }],
  ['a default port written out', { host: 'h.example:443', origin: 'https://h.example' }],
  ['a host in another case', { host: 'H.example', origin: 'http://h.example' }],
])('a request from the dashboard’s own page is recognized: %s', (_, headers) => {
  expect(originOf(headers)).toBe(headers.origin);
});

test.each([
  ['no Origin', { host: 'h.example', 'sec-fetch-site': 'same-origin' }],
  ['an opaque Origin', { host: 'h.example', origin: 'null', 'sec-fetch-site': 'same-origin' }],
  [
    'another site',
    { host: 'h.example', origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' },
  ],
  [
    'a sibling on one site',
    { host: 'h.example', origin: 'https://h.example', 'sec-fetch-site': 'same-site' },
  ],
  ['a typed address', { host: 'h.example', origin: 'https://h.example', 'sec-fetch-site': 'none' }],
  ['another host over plain HTTP', { host: '192.0.2.10:3000', origin: 'http://192.0.2.10:9000' }],
  [
    'a forwarded host',
    { host: '127.0.0.1:3000', origin: 'http://h.example', 'x-forwarded-host': 'h.example' },
  ],
  ['another scheme', { host: 'h.example', origin: 'chrome-extension://h.example' }],
])('a request is refused for %s', (_, headers) => {
  expect(originOf(headers as Record<string, string>)).toBeUndefined();
});
