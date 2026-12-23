import { describe, expect, test } from 'bun:test';

import type { Fetch } from './outbound-http.ts';
import { fetchPriceList, parsePriceSource, readPriceList } from './price-list.ts';
import { BROKEN_ANSWERS, rawServer } from './testing/broken-answers.ts';

const HAIKU = {
  cache_creation_input_token_cost: 1.25e-7,
  cache_creation_input_token_cost_above_100k_tokens: 6.25e-7,
  cache_creation_input_token_cost_above_1hr: 2e-7,
  cache_creation_input_token_cost_above_1hr_above_100k_tokens: 1e-6,
  cache_read_input_token_cost: 1e-8,
  cache_read_input_token_cost_above_100k_tokens: 5e-8,
  input_cost_per_token: 1e-7,
  input_cost_per_token_above_100k_tokens: 5e-7,
  litellm_provider: 'anthropic',
  max_input_tokens: 1_000_000,
  mode: 'chat',
  output_cost_per_token: 5e-7,
  output_cost_per_token_above_100k_tokens: 2.5e-6,
  search_context_cost_per_query: { search_context_size_high: 0.01 },
};

const SOL = {
  cache_creation_input_token_cost: 2.5e-6,
  cache_creation_input_token_cost_above_12hr: 9e-6,
  cache_creation_input_token_cost_above_272k_tokens: 5e-6,
  cache_read_input_token_cost: 1e-7,
  cache_read_input_token_cost_above_272k_tokens: 2e-7,
  input_cost_per_token: 2e-6,
  input_cost_per_token_above_272k_tokens: 4e-6,
  input_cost_per_token_above_272k_tokens_priority: 8e-6,
  input_cost_per_token_batches: 1e-6,
  input_cost_per_token_flex: 1e-6,
  litellm_provider: 'openai',
  max_input_tokens: 922_000,
  mode: 'responses',
  output_cost_per_token: 1e-5,
  output_cost_per_token_above_272k_tokens: 1.5e-5,
};

const listOf = (entries: Record<string, unknown>) => JSON.stringify(entries);

describe('reading the price list', () => {
  test('converts tiers to dollars per million tokens, ignores batch/flex/priority/12h prices, and rounds to 1e-6', () => {
    expect(readPriceList(listOf({ 'claude-haiku-5-5': HAIKU }))).toEqual({
      models: [
        {
          entries: [
            {
              cacheRead: 0.01,
              cacheWrite1h: 0.2,
              cacheWrite5m: 0.125,
              contextWindow: 1_000_000,
              input: 0.1,
              model: 'claude-haiku-5-5',
              output: 0.5,
            },
            {
              cacheRead: 0.05,
              cacheWrite1h: 1,
              cacheWrite5m: 0.625,
              contextWindow: 1_000_000,
              input: 0.5,
              model: 'claude-haiku-5-5',
              output: 2.5,
              promptOver: 100_000,
            },
          ],
          model: 'claude-haiku-5-5',
        },
      ],
      skipped: [],
    });

    const [sol] = readPriceList(listOf({ 'gpt-6.1-sol': SOL })).models;
    expect(sol?.entries).toEqual([
      {
        cacheRead: 0.1,
        cacheWrite5m: 2.5,
        contextWindow: 922_000,
        input: 2,
        model: 'gpt-6.1-sol',
        output: 10,
      },
      {
        cacheRead: 0.2,
        cacheWrite5m: 5,
        contextWindow: 922_000,
        input: 4,
        model: 'gpt-6.1-sol',
        output: 15,
        promptOver: 272_000,
      },
    ]);

    const [rounded] = readPriceList(
      listOf({ m: { ...SOL, input_cost_per_token: 3e-6, output_cost_per_token: 1.234_567_89e-6 } }),
    ).models;
    expect([rounded?.entries[0]?.input, rounded?.entries[0]?.output]).toEqual([3, 1.234_568]);
  });

  test('reads only Anthropic/OpenAI chat and responses models, passes over non-string provider/mode, and keeps dashed dates separate', () => {
    const { models, skipped } = readPriceList(
      listOf({
        'a-chat': HAIKU,
        'b-responses': SOL,
        'c-embedding': { ...SOL, mode: 'embedding' },
        'd-other-provider': { ...HAIKU, litellm_provider: 'bedrock' },
        'e-not-an-entry': 'text',
        o3: SOL,
        'o3-2025-04-16': SOL,
        'odd-mode': { ...SOL, mode: { toString: 1 } },
        'odd-provider': { ...SOL, litellm_provider: { toString: 1 } },
        sample_spec: { litellm_provider: 'one of the providers', mode: 'one of the modes' },
      }),
    );

    expect(models.map((m) => m.model)).toEqual(['a-chat', 'b-responses', 'o3', 'o3-2025-04-16']);
    expect(skipped).toEqual([]);
  });

  test('picks latest dated key and prefers undated key over any date regardless of order', () => {
    const cases: [string[], number][] = [
      [['claude-sonnet-4-5-20250929', 'claude-sonnet-4-5-20251201'], 4],
      [['claude-sonnet-4-5-20251201', 'claude-sonnet-4-5-20250929'], 4],
      [['claude-sonnet-4-5', 'claude-sonnet-4-5-99999999'], 3],
      [['claude-sonnet-4-5-99999999', 'claude-sonnet-4-5'], 3],
    ];
    const prices: Record<string, number> = {
      'claude-sonnet-4-5': 3e-6,
      'claude-sonnet-4-5-20250929': 3e-6,
      'claude-sonnet-4-5-20251201': 4e-6,
      'claude-sonnet-4-5-99999999': 4e-6,
    };

    for (const [keys, expectedInput] of cases) {
      const { models } = readPriceList(
        listOf(
          Object.fromEntries(
            keys.map((key) => [key, { ...HAIKU, input_cost_per_token: prices[key] }]),
          ),
        ),
      );
      expect(models.map((m) => [m.model, m.entries[0]?.input])).toEqual([
        ['claude-sonnet-4-5', expectedInput],
      ]);
    }
  });
});

describe('a model the Hub cannot price is skipped, with the reason', () => {
  test('skips unfit entries (missing fields, half-tier, free, reserved, negative, non-numeric, non-integer window) with reasons', () => {
    const { input_cost_per_token: _input, ...noInput } = SOL;
    const { output_cost_per_token: _output, ...noOutput } = SOL;
    const { max_input_tokens: _window, ...noWindow } = SOL;
    const { output_cost_per_token_above_272k_tokens: _tierOutput, ...tierWithoutOutput } = SOL;

    const unfit: [string, Record<string, unknown>, string][] = [
      ['openai/container', SOL, 'provider path'],
      ['no-input', noInput, 'input price'],
      ['no-output', noOutput, 'output price'],
      ['no-window', noWindow, 'max_input_tokens'],
      ['half-tier', tierWithoutOutput, '272,000'],
      ['free', { ...SOL, input_cost_per_token: 0, output_cost_per_token: 0 }, 'both 0'],
      ['unknown', SOL, 'reserved'],
      ['negative', { ...SOL, cache_read_input_token_cost: -1e-7 }, 'cacheRead'],
      ['tiny-negative', { ...SOL, cache_read_input_token_cost: -1e-13 }, 'cacheRead'],
      ['text-price', { ...SOL, input_cost_per_token: '2e-6' }, 'input'],
      ['odd-window', { ...SOL, max_input_tokens: 1.5 }, 'contextWindow'],
    ];

    for (const [key, entry, reason] of unfit) {
      const { models, skipped } = readPriceList(listOf({ fine: SOL, [key]: entry }));
      expect(models.map((m) => m.model)).toEqual(['fine']);
      expect(skipped).toEqual([
        { kind: 'unfit', model: key, reason: expect.stringContaining(reason) },
      ]);
    }
  });
});

describe('a list the Hub cannot read fails', () => {
  test('rejects non-JSON, non-object JSON, and lists with no fitting Anthropic/OpenAI model', () => {
    const cases: [string, string][] = [
      ['not json', 'not JSON'],
      ['[]', 'not a JSON object'],
      ['null', 'not a JSON object'],
      [listOf({ 'no-window': { ...SOL, max_input_tokens: 0 } }), 'no model'],
      [listOf({ other: { ...SOL, litellm_provider: 'x' } }), 'no model'],
    ];

    for (const [text, message] of cases) {
      expect(() => readPriceList(text)).toThrow(message);
    }
  });
});

const serving = (answer: (request: Request) => Response | Promise<Response>) => {
  const server = Bun.serve({ fetch: answer, hostname: '127.0.0.1', port: 0 });
  return {
    url: new URL('/prices.json', server.url),
    [Symbol.asyncDispose]: () => server.stop(true),
  };
};

const failureOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};

const QUERY_KEY = 'list-query-key';

// All that a rejected promise threw: its message, its stack, and any cause.
const thrownBy = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return '';
  } catch (error) {
    return Bun.inspect(error);
  }
};

// Bun's message for a certificate that names another host.
const wrongHost: Fetch = (url) =>
  Promise.reject(new Error(`ERR_TLS_CERT_ALTNAME_INVALID fetching "${url.href}".`));

describe('fetching the price list', () => {
  test('reads a served list without Authorization or Cookie headers', async () => {
    const seen: (string | null)[][] = [];
    await using source = serving((request) => {
      seen.push([
        request.method,
        request.headers.get('authorization'),
        request.headers.get('cookie'),
      ]);
      return new Response(listOf({ 'gpt-6.1-sol': SOL }));
    });

    const list = await fetchPriceList({ fetch, source: source.url });

    expect(list.models.map((m) => m.model)).toEqual(['gpt-6.1-sol']);
    expect(seen).toEqual([['GET', null, null]]);
  });

  test('follows HTTPS redirects and refuses downgrades, credentials, non-HTTP(S), and unparseable Location before contacting them', async () => {
    const sent: string[] = [];
    const routes: Record<string, () => Response> = {
      'http://source.example/file': () => Response.redirect('file:///etc/passwd', 302),
      'https://badloc.example/prices.json': () =>
        new Response(null, { headers: { location: 'http://[bad' }, status: 302 }),
      'https://creds.example/prices.json': () =>
        Response.redirect('https://user:secret@prices.example/prices.json', 302),
      'https://downgrade.example/prices.json': () =>
        Response.redirect('http://prices.example/prices.json', 302),
      'https://moved.example/prices.json': () =>
        Response.redirect('https://prices.example/prices.json', 301),
      'https://prices.example/prices.json': () => new Response(listOf({ 'gpt-6.1-sol': SOL })),
    };
    const stub: Fetch = async (url, init) => {
      sent.push(url.href);
      expect(init.redirect).toBe('manual');
      const route = routes[url.href];
      if (route === undefined) {
        throw new Error(`Unexpected request to ${url.href}`);
      }
      return route();
    };

    expect(
      (
        await fetchPriceList({ fetch: stub, source: new URL('https://moved.example/prices.json') })
      ).models.map((m) => m.model),
    ).toEqual(['gpt-6.1-sol']);
    expect(
      await failureOf(
        fetchPriceList({ fetch: stub, source: new URL('https://downgrade.example/prices.json') }),
      ),
    ).toBe(
      'Could not fetch the price list from downgrade.example: It redirected the Hub from HTTPS to an address that is not HTTPS.',
    );
    expect(
      await failureOf(
        fetchPriceList({ fetch: stub, source: new URL('https://creds.example/prices.json') }),
      ),
    ).toBe(
      'Could not fetch the price list from creds.example: It redirected the Hub to an address that carries a user name or password.',
    );
    expect(
      await failureOf(
        fetchPriceList({ fetch: stub, source: new URL('http://source.example/file') }),
      ),
    ).toBe(
      'Could not fetch the price list from source.example: It redirected the Hub to an address that is not HTTP or HTTPS.',
    );
    expect(
      await failureOf(
        fetchPriceList({ fetch: stub, source: new URL('ftp://source.example/prices.json') }),
      ),
    ).toBe(
      'Could not fetch the price list from source.example: The source is not an HTTP or HTTPS address without a user name or password.',
    );
    expect(
      await failureOf(
        fetchPriceList({ fetch: stub, source: new URL('https://badloc.example/prices.json') }),
      ),
    ).toStartWith('Could not fetch the price list from badloc.example:');
    expect(sent).not.toContain('http://prices.example/prices.json');
    expect(sent).not.toContain('https://user:secret@prices.example/prices.json');
    expect(sent).not.toContain('file:///etc/passwd');
  });

  test('follows HTTP→HTTP redirects, caps redirect loops at 6 requests, and does not follow 300/304 with Location', async () => {
    await using target = serving(() => new Response(listOf({ 'gpt-6.1-sol': SOL })));
    await using source = serving(() => Response.redirect(target.url.href, 302));
    expect(
      (await fetchPriceList({ fetch, source: source.url })).models.map((m) => m.model),
    ).toEqual(['gpt-6.1-sol']);

    let requests = 0;
    await using loop = serving((request) => {
      requests += 1;
      return Response.redirect(request.url, 302);
    });
    expect(await failureOf(fetchPriceList({ fetch, source: loop.url }))).toContain(
      'too many times',
    );
    expect(requests).toBe(6);

    for (const status of [300, 304]) {
      const sent: string[] = [];
      const stub: Fetch = async (url) => {
        sent.push(url.href);
        return new Response(null, {
          headers: { location: 'https://prices.example/prices.json' },
          status,
        });
      };
      // oxlint-disable-next-line no-await-in-loop -- one status at a time.
      const failure = await failureOf(
        fetchPriceList({ fetch: stub, source: new URL('https://source.example/prices.json') }),
      );
      expect(failure).toBe(
        `Could not fetch the price list from source.example: It answered with status ${String(status)}.`,
      );
      expect(sent).toEqual(['https://source.example/prices.json']);
    }
  });

  test('fails on non-200 status, unreadable body, and unreachable server', async () => {
    await using notFound = serving(() => new Response(listOf({ m: SOL }), { status: 404 }));
    expect(await failureOf(fetchPriceList({ fetch, source: notFound.url }))).toContain('404');

    await using badBody = serving(() => new Response('[1, 2]'));
    expect(await failureOf(fetchPriceList({ fetch, source: badBody.url }))).toContain(
      'not a JSON object',
    );

    const closed = serving(() => new Response('{}'));
    await closed[Symbol.asyncDispose]();
    expect(await failureOf(fetchPriceList({ fetch, source: closed.url }))).toContain(
      'Could not fetch the price list',
    );
  });

  test('never quotes the query of the address when the fetch fails, before or after a redirect', async () => {
    for (const [name, answer] of Object.entries(BROKEN_ANSWERS)) {
      using server = rawServer(() => answer);
      const failing = new URL(`/prices.json?key=${QUERY_KEY}`, server.url);
      // oxlint-disable-next-line no-await-in-loop -- one failure at a time.
      await using moved = serving(() => Response.redirect(failing.href, 302));
      for (const source of [failing, moved.url]) {
        // oxlint-disable-next-line no-await-in-loop -- one failure at a time.
        const failure = await thrownBy(fetchPriceList({ fetch, source }));
        expect([name, failure]).toEqual([
          name,
          expect.stringContaining(`Could not fetch the price list from ${source.host}: `),
        ]);
        expect([name, failure.includes(QUERY_KEY)]).toEqual([name, false]);
      }
    }

    const source = new URL(`https://prices.example/prices.json?key=${QUERY_KEY}`);
    const failure = await thrownBy(fetchPriceList({ fetch: wrongHost, source }));
    expect(failure).toContain('from prices.example: ERR_TLS_CERT_ALTNAME_INVALID.');
    expect(failure.includes(QUERY_KEY)).toBe(false);
  });

  test('enforces maxBytes at the exact byte boundary', async () => {
    const body = listOf({ m: SOL });
    const bytes = Buffer.byteLength(body);
    await using source = serving(() => new Response(body));

    const atLimit = await fetchPriceList({ fetch, maxBytes: bytes, source: source.url });
    const overLimit = await failureOf(
      fetchPriceList({ fetch, maxBytes: bytes - 1, source: source.url }),
    );

    expect(atLimit.models.map((m) => m.model)).toEqual(['m']);
    expect(overLimit).toContain(`more than the ${String(bytes - 1)} bytes`);
  });

  test('fails when the answer takes longer than the timeout, even after its headers', async () => {
    await using slow = serving(async () => {
      await Bun.sleep(1000);
      return new Response(listOf({ m: SOL }));
    });
    await using stalled = serving(
      () =>
        new Response(
          new ReadableStream({
            start: (controller) => {
              controller.enqueue(new TextEncoder().encode('{"m":'));
            },
          }),
        ),
    );

    for (const source of [slow, stalled]) {
      const started = performance.now();
      // oxlint-disable-next-line no-await-in-loop -- one source at a time.
      const failure = await failureOf(
        fetchPriceList({ fetch, source: source.url, timeoutMs: 100 }),
      );
      expect(failure).toContain('Could not fetch the price list');
      expect(performance.now() - started).toBeLessThan(900);
    }
  });
});

describe('the price source', () => {
  test('accepts off and HTTP(S) URLs without credentials, and rejects other schemes or credentials', () => {
    expect(parsePriceSource('off')).toEqual({ kind: 'off' });
    expect(parsePriceSource('https://prices.example/list.json')).toEqual({
      kind: 'list',
      url: new URL('https://prices.example/list.json'),
    });
    expect(parsePriceSource('http://127.0.0.1:8080/list.json')?.kind).toBe('list');
    for (const invalid of [
      'ftp://prices.example/list.json',
      'https://user:secret@prices.example/list.json',
      'https://user@prices.example/list.json',
      'https://:secret@prices.example/list.json',
    ]) {
      expect(parsePriceSource(invalid)).toBeUndefined();
    }
  });
});
