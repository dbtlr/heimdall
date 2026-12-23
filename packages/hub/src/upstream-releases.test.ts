import { expect, test } from 'bun:test';

import type { Fetch } from './outbound-http.ts';
import { checkedUpstream, listReleases } from './upstream-releases.ts';

const NOW = Date.UTC(2026, 9, 27, 12, 0, 0);

type Sent = { authorization: string | null; headers: Headers; url: string };

const stubFetch = (routes: Record<string, (request: Request) => Response | Promise<Response>>) => {
  const sent: Sent[] = [];
  const fetch: Fetch = async (url, init) => {
    const request = new Request(url.href, init);
    sent.push({
      authorization: request.headers.get('authorization'),
      headers: request.headers,
      url: request.url,
    });
    const route = routes[request.url];
    if (route === undefined) {
      throw new Error(`Unexpected request to ${request.url}`);
    }
    return route(request);
  };
  return { fetch, sent };
};

const list = (upstream: string, fetch: Fetch) => listReleases(upstream, { fetch, now: () => NOW });

const challenge = (realm: string) =>
  new Response('', {
    headers: {
      'www-authenticate': `Bearer realm="${realm}",service="registry.docker.io",scope="repository:library/nginx:pull"`,
    },
    status: 401,
  });

test('checkedUpstream identifies github, npm, and oci upstreams and ignores others', () => {
  const cases: [string, boolean][] = [
    ['github:caddyserver/caddy', true],
    ['npm:@anthropic-ai/claude-code', true],
    ['oci:docker.io/library/nginx', true],
    ['apt:nginx', false],
    ['https://example.com/x', false],
  ];
  for (const [upstream, checked] of cases) {
    expect(checkedUpstream(upstream)).toBe(checked);
  }
});

test('GitHub lists published release tags (skipping drafts) without credentials', async () => {
  const { fetch, sent } = stubFetch({
    'https://api.github.com/repos/caddyserver/caddy/releases?per_page=100': () =>
      Response.json([
        { draft: false, prerelease: false, tag_name: 'v2.8.4' },
        { draft: true, prerelease: false, tag_name: 'v2.9.0' },
        { draft: false, prerelease: true, tag_name: 'v2.9.0-beta.1' },
      ]),
  });

  expect(await list('github:caddyserver/caddy', fetch)).toEqual({
    kind: 'listed',
    releases: ['v2.8.4', 'v2.9.0-beta.1'],
  });
  expect(sent).toHaveLength(1);
  expect(sent[0]?.authorization).toBeNull();
  expect(sent[0]?.headers.get('accept')).toBe('application/vnd.github+json');
  expect(sent[0]?.headers.get('user-agent')).toStartWith('heimdall-hub/');
});

test('npm lists versions with scoped package names encoded as one path segment', async () => {
  const { fetch, sent } = stubFetch({
    'https://registry.npmjs.org/@anthropic-ai%2Fclaude-code': () =>
      Response.json({ name: '@anthropic-ai/claude-code', versions: { '2.0.1': {}, '2.1.0': {} } }),
  });

  expect(await list('npm:@anthropic-ai/claude-code', fetch)).toEqual({
    kind: 'listed',
    releases: ['2.0.1', '2.1.0'],
  });
  expect(sent[0]?.headers.get('accept')).toBe('application/vnd.npm.install-v1+json');
});

test('rate limits defer to x-ratelimit-reset, Retry-After seconds from arrival, and Retry-After HTTP-date', async () => {
  const reset = NOW / 1000 + 1800;
  const { fetch } = stubFetch({
    'https://api.github.com/repos/o/date/releases?per_page=100': () =>
      new Response('', {
        headers: { 'retry-after': 'Tue, 27 Oct 2026 13:30:00 GMT' },
        status: 403,
      }),
    'https://api.github.com/repos/o/reset/releases?per_page=100': () =>
      new Response('{}', {
        headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) },
        status: 403,
      }),
  });

  expect(await list('github:o/reset', fetch)).toEqual({
    kind: 'limited',
    reason: 'api.github.com is rate-limiting the Hub.',
    retryAt: reset * 1000,
  });
  expect(await list('github:o/date', fetch)).toEqual({
    kind: 'limited',
    reason: 'api.github.com is rate-limiting the Hub.',
    retryAt: Date.UTC(2026, 9, 27, 13, 30, 0),
  });

  let clock = NOW;
  const delayed: Fetch = () => {
    clock += 120_000;
    return Promise.resolve(new Response('', { headers: { 'retry-after': '60' }, status: 429 }));
  };
  expect(await listReleases('npm:left-pad', { fetch: delayed, now: () => clock })).toEqual({
    kind: 'limited',
    reason: 'registry.npmjs.org is rate-limiting the Hub.',
    retryAt: NOW + 180_000,
  });
});

test('non-2xx status, network errors, and wrong JSON shapes fail cleanly without leaking bodies', async () => {
  const { fetch } = stubFetch({
    'https://api.github.com/repos/o/gone/releases?per_page=100': () =>
      new Response('secret body', { status: 404 }),
    'https://api.github.com/repos/o/shape/releases?per_page=100': () => Response.json({ x: 1 }),
  });

  expect(await list('github:o/gone', fetch)).toEqual({
    kind: 'failed',
    reason: 'api.github.com answered 404.',
  });
  expect(await list('github:o/shape', fetch)).toEqual({
    kind: 'failed',
    reason: 'api.github.com answered with something other than a release list.',
  });
  expect(
    await list('npm:left-pad', () => Promise.reject(new Error('The operation timed out.'))),
  ).toEqual({
    kind: 'failed',
    reason: 'Could not reach registry.npmjs.org: The operation timed out.',
  });
});

test('a request that fails never quotes the address it was sent to, which can be signed', async () => {
  const quoted =
    'ZlibError fetching "https://objects.example/asset?signature=SIGNED99". For more information, pass `verbose: true`.';
  const failed = await list('npm:left-pad', () => Promise.reject(new Error(quoted)));
  expect(failed.kind === 'failed' ? failed.reason : '').toBe(
    'Could not reach registry.npmjs.org: ZlibError. For more information, pass `verbose: true`.',
  );
});

test('OCI lists tags directly or via anonymous token challenge and Link pagination', async () => {
  const tags = 'https://registry-1.docker.io/v2/library/nginx/tags/list';
  const { fetch, sent } = stubFetch({
    'https://auth.docker.io/token?service=registry.docker.io&scope=repository%3Alibrary%2Fnginx%3Apull':
      () => Response.json({ token: 't0k' }),
    'https://registry.example:5000/v2/team/app/tags/list': () =>
      Response.json({ name: 'team/app', tags: ['1.0.0'] }),
    [tags]: (request) =>
      request.headers.get('authorization') === 'Bearer t0k'
        ? Response.json(
            { name: 'library/nginx', tags: ['1.26', '1.27-alpine'] },
            { headers: { link: '</v2/library/nginx/tags/list?last=1.27-alpine>; rel="next"' } },
          )
        : challenge('https://auth.docker.io/token'),
    [`${tags}?last=1.27-alpine`]: () => Response.json({ name: 'library/nginx', tags: ['latest'] }),
  });

  expect(await list('oci:docker.io/library/nginx', fetch)).toEqual({
    kind: 'listed',
    releases: ['1.26', '1.27-alpine', 'latest'],
  });
  expect(sent.map(({ authorization, url }) => [url, authorization])).toEqual([
    [tags, null],
    [
      'https://auth.docker.io/token?service=registry.docker.io&scope=repository%3Alibrary%2Fnginx%3Apull',
      null,
    ],
    [tags, 'Bearer t0k'],
    [`${tags}?last=1.27-alpine`, 'Bearer t0k'],
  ]);
  expect(await list('oci:registry.example:5000/team/app', fetch)).toEqual({
    kind: 'listed',
    releases: ['1.0.0'],
  });
});

test('reads Bearer challenge among multiple WWW-Authenticate schemes and unquoted params', async () => {
  for (const header of [
    'Basic realm="registry", Bearer realm="https://auth.example/token",service="svc"',
    'Bearer realm="https://auth.example/token",service="svc", Basic realm="registry"',
    'Bearer realm=https://auth.example/token, service=svc',
  ]) {
    const { fetch } = stubFetch({
      'https://auth.example/token?service=svc&scope=repository%3Ao%2Fapp%3Apull': () =>
        Response.json({ token: 't0k' }),
      'https://registry.example/v2/o/app/tags/list': (request) =>
        request.headers.get('authorization') === 'Bearer t0k'
          ? Response.json({ name: 'o/app', tags: ['1.0'] })
          : new Response('', { headers: { 'www-authenticate': header }, status: 401 }),
    });
    // oxlint-disable-next-line no-await-in-loop -- each auth header format in turn.
    expect(await list('oci:registry.example/o/app', fetch)).toEqual({
      kind: 'listed',
      releases: ['1.0'],
    });
  }
});

test('refuses OCI token challenges with non-HTTPS or credentialed realms before contacting them', async () => {
  const { fetch, sent } = stubFetch({
    'https://ghcr.io/v2/o/creds/tags/list': () => challenge('https://u:secret@ghcr.io/token'),
    'https://ghcr.io/v2/o/http/tags/list': () => challenge('http://ghcr.io/token'),
  });

  expect(await list('oci:ghcr.io/o/http', fetch)).toEqual({
    kind: 'failed',
    reason: 'ghcr.io asked for a token from somewhere other than an HTTPS address.',
  });
  expect(await list('oci:ghcr.io/o/creds', fetch)).toEqual({
    kind: 'failed',
    reason: 'ghcr.io gave the Hub an address that carries a user name or password.',
  });
  expect(sent).toHaveLength(2);
});

test('scopes OCI bearer tokens to the challenging host across redirects', async () => {
  const { fetch: crossHost, sent: crossSent } = stubFetch({
    'https://auth.example/token?service=registry.docker.io&scope=repository%3Alibrary%2Fnginx%3Apull':
      () => Response.json({ access_token: 't0k' }),
    'https://cdn.example/tags': () => Response.json({ name: 'o/app', tags: ['2.0'] }),
    'https://registry.example/v2/o/app/tags/list': (request) =>
      request.headers.get('authorization') === null
        ? challenge('https://auth.example/token')
        : Response.redirect('https://cdn.example/tags', 307),
  });
  expect(await list('oci:registry.example/o/app', crossHost)).toEqual({
    kind: 'listed',
    releases: ['2.0'],
  });
  expect(crossSent.at(-1)).toMatchObject({ authorization: null, url: 'https://cdn.example/tags' });

  const { fetch: preChallenge, sent: preSent } = stubFetch({
    'https://auth.example/token?service=registry.docker.io&scope=repository%3Alibrary%2Fnginx%3Apull':
      () => Response.json({ token: 't0k' }),
    'https://mirror.example/v2/o/app/tags/list': (request) =>
      request.headers.get('authorization') === 'Bearer t0k'
        ? Response.json({ name: 'o/app', tags: ['3.0'] })
        : challenge('https://auth.example/token'),
    'https://registry.example/v2/o/app/tags/list': () =>
      Response.redirect('https://mirror.example/v2/o/app/tags/list', 307),
  });
  expect(await list('oci:registry.example/o/app', preChallenge)).toEqual({
    kind: 'listed',
    releases: ['3.0'],
  });
  expect(preSent.map(({ authorization, url }) => [url, authorization])).toEqual([
    ['https://registry.example/v2/o/app/tags/list', null],
    ['https://mirror.example/v2/o/app/tags/list', null],
    [
      'https://auth.example/token?service=registry.docker.io&scope=repository%3Alibrary%2Fnginx%3Apull',
      null,
    ],
    ['https://mirror.example/v2/o/app/tags/list', 'Bearer t0k'],
  ]);
});

test('follows HTTPS redirects and refuses HTTP downgrades, credentials, malformed Locations, and redirect loops', async () => {
  const loopUrl = 'https://api.github.com/repos/o/loop/releases?per_page=100';
  const { fetch, sent } = stubFetch({
    'https://api.github.com/repos/o/broken/releases?per_page=100': () =>
      new Response(null, { headers: { location: 'https://[' }, status: 302 }),
    'https://api.github.com/repos/o/creds/releases?per_page=100': () =>
      Response.redirect('https://user:secret@api.github.com/repositories/44/releases', 302),
    'https://api.github.com/repos/o/insecure/releases?per_page=100': () =>
      Response.redirect('http://api.github.com/repositories/43/releases?per_page=100', 301),
    'https://api.github.com/repos/old/name/releases?per_page=100': () =>
      Response.redirect('https://api.github.com/repositories/42/releases?per_page=100', 301),
    'https://api.github.com/repositories/42/releases?per_page=100': () =>
      Response.json([{ draft: false, prerelease: false, tag_name: '1.0' }]),
    [loopUrl]: () => Response.redirect(loopUrl, 302),
  });

  expect(await list('github:old/name', fetch)).toEqual({ kind: 'listed', releases: ['1.0'] });
  expect(await list('github:o/insecure', fetch)).toEqual({
    kind: 'failed',
    reason: 'api.github.com redirected the Hub to an address that is not HTTPS.',
  });
  expect(await list('github:o/creds', fetch)).toEqual({
    kind: 'failed',
    reason: 'api.github.com redirected the Hub to an address that carries a user name or password.',
  });
  const broken = await list('github:o/broken', fetch);
  expect(broken.kind).toBe('failed');
  expect(broken.kind === 'failed' ? broken.reason : '').not.toStartWith('Could not reach');
  expect(await list('github:o/loop', fetch)).toEqual({
    kind: 'failed',
    reason: 'api.github.com redirected the Hub too many times.',
  });
  expect(sent.filter(({ url }) => url === loopUrl)).toHaveLength(6);
  expect(sent.map(({ url }) => url)).not.toContain(
    'http://api.github.com/repositories/43/releases?per_page=100',
  );
});

test('abort signal cancels the request in flight', async () => {
  const stop = new AbortController();
  const signals: AbortSignal[] = [];
  const fetch: Fetch = (_, init) => {
    if (init.signal !== null && init.signal !== undefined) {
      signals.push(init.signal);
    }
    stop.abort();
    return Promise.reject(new Error('This operation was aborted.'));
  };

  await listReleases('npm:left-pad', { fetch, now: () => NOW, signal: stop.signal });

  expect(signals.map(({ aborted }) => aborted)).toEqual([true]);
});

test('caps OCI tag pagination and total tag count', async () => {
  const { fetch } = stubFetch({
    'https://registry.example/v2/o/many-pages/tags/list': () =>
      Response.json(
        { name: 'o/many-pages', tags: ['1.0'] },
        { headers: { link: '</v2/o/many-pages/tags/list>; rel="next"' } },
      ),
    'https://registry.example/v2/o/many-tags/tags/list': () =>
      Response.json({
        name: 'o/many-tags',
        tags: Array.from({ length: 100_001 }, (_, i) => `1.0.${String(i)}`),
      }),
  });

  expect(await list('oci:registry.example/o/many-pages', fetch)).toEqual({
    kind: 'failed',
    reason: 'registry.example has more pages of tags than the Hub reads.',
  });
  expect(await list('oci:registry.example/o/many-tags', fetch)).toEqual({
    kind: 'failed',
    reason: 'registry.example lists more tags than the Hub reads.',
  });
});

test('caps total response size for both buffered and streamed bodies', async () => {
  const piece = new Uint8Array(1024 * 1024);
  let sent = 0;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    cancel: () => {
      cancelled = true;
    },
    pull: (controller) => {
      sent += 1;
      controller.enqueue(piece);
    },
  });
  const { fetch } = stubFetch({
    'https://registry.npmjs.org/buffered': () =>
      new Response(new Uint8Array(33 * 1024 * 1024), {
        headers: { 'content-type': 'application/json' },
      }),
    'https://registry.npmjs.org/streamed': () => new Response(body),
  });

  expect(await list('npm:buffered', fetch)).toEqual({
    kind: 'failed',
    reason: 'registry.npmjs.org answered with more than the Hub reads.',
  });
  expect(await list('npm:streamed', fetch)).toEqual({
    kind: 'failed',
    reason: 'registry.npmjs.org answered with more than the Hub reads.',
  });
  expect(sent).toBeLessThan(40);
  expect(cancelled).toBe(true);
});

test('rejects invalid upstream identifiers without making any request', async () => {
  const { fetch, sent } = stubFetch({});
  for (const upstream of [
    'github:owner',
    'github:../etc/passwd',
    'github:o/r/extra',
    'npm:',
    'npm:../x',
    'npm:@scope',
    'oci:nginx',
    'oci:registry.example/../x',
    'oci:registry.example/o/App',
    'oci:user@registry.example/o/app',
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- each invalid upstream in turn.
    expect(await list(upstream, fetch)).toEqual({
      kind: 'failed',
      reason: `${upstream} is not a valid upstream.`,
    });
  }
  expect(sent).toEqual([]);
});
