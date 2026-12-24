import { expect, test } from 'bun:test';

import { seeSystem } from './store.ts';
import {
  gzip,
  lockWaits,
  NOW,
  openGeneration,
  push,
  report,
  startHub,
  unpair,
  purgeSystem,
} from './testing/hub.ts';
import type { Hub } from './testing/hub.ts';
import { storeUpload } from './uploads.ts';

const purgeAll = (h: Hub) => purgeSystem(h.db.sql, { system: 'laptop-1', transcripts: true });

// Rows of laptop-1 that an upload could have left.
const left = async (h: Hub) => {
  const [row]: Record<string, number>[] = await h.db.sql`
    SELECT (SELECT count(*)::int FROM systems WHERE name = 'laptop-1') AS systems,
      (SELECT count(*)::int FROM vitals_samples WHERE system = 'laptop-1') AS samples,
      (SELECT count(*)::int FROM transcript_generations WHERE system = 'laptop-1') AS generations`;
  return row;
};
const NOTHING = { generations: 0, samples: 0, systems: 0 };

// A request whose token the Hub has read and whose body waits for `finish`.
const heldUpload = (h: Hub, path: string, body: string | Uint8Array, headers = {}) => {
  const release = Promise.withResolvers<undefined>();
  const reading = Promise.withResolvers<undefined>();
  const answer = h.hub.fetch(
    new Request(`http://hub.test${path}`, {
      body: new ReadableStream(
        {
          pull: async (controller) => {
            reading.resolve(undefined);
            await release.promise;
            controller.enqueue(typeof body === 'string' ? new TextEncoder().encode(body) : body);
            controller.close();
          },
        },
        { highWaterMark: 0 },
      ),
      headers: {
        authorization: 'Bearer laptop-token',
        'content-type': 'application/json',
        ...headers,
      },
      method: 'POST',
    }),
  );
  return {
    finish: () => {
      release.resolve(undefined);
      return answer;
    },
    reading: reading.promise,
  };
};

const FILE = JSON.stringify({ path: 'my-project/a.jsonl', source: 'claude-code' });

test('an upload that came with a token which ended before it was stored is refused, and brings nothing back', async () => {
  await using h = await startHub();
  const opened = await openGeneration(h.hub, FILE, { token: 'laptop-token' });
  const { generation } = (await opened.json()) as { generation: number };
  const chunks = `/api/v1/transcripts/generations/${String(generation)}/chunks`;
  const uploads = [
    heldUpload(h, '/api/v1/reports', JSON.stringify(report('laptop-1', [NOW]))),
    heldUpload(h, '/api/v1/reports', 'not a Report'),
    heldUpload(h, '/api/v1/transcripts/generations', FILE),
    heldUpload(h, '/api/v1/transcripts/generations', '{'),
    heldUpload(h, chunks, new Uint8Array(await gzip('hi')), {
      'heimdall-offset': '0',
    }),
    heldUpload(h, chunks, new Uint8Array([1]), { 'heimdall-offset': '0' }),
  ];
  await Promise.all(uploads.map(({ reading }) => reading));
  await unpair(h.db.sql, 'laptop-1');
  expect((await purgeAll(h)).kind).toBe('purged');

  const answers = await Promise.all(uploads.map(({ finish }) => finish()));

  expect(answers.map(({ status }) => status)).toEqual([403, 422, 403, 422, 403, 422]);
  expect(await left(h)).toEqual(NOTHING);
});

test('a purge waits for an upload whose token was read just before it ended, and leaves nothing of it', async () => {
  await using h = await startHub();
  await push(h.hub, report('laptop-1', [NOW]), { token: 'laptop-token' });
  const reading = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  const stored = storeUpload(
    h.db.sql,
    { system: 'laptop-1', token: 'laptop-token' },
    async (tx) => {
      reading.resolve(undefined);
      await release.promise;
      await seeSystem(tx, { at: NOW + 1, system: 'laptop-1' });
      return 'stored';
    },
  );
  await reading.promise;
  await unpair(h.db.sql, 'laptop-1');
  const purged = purgeAll(h);
  await lockWaits(h.db.sql, 1);
  release.resolve(undefined);

  expect(await stored).toBe('stored');
  expect((await purged).kind).toBe('purged');
  expect(await left(h)).toEqual(NOTHING);
});

test('an upload never waits for a purge of its System', async () => {
  await using h = await startHub();
  await push(h.hub, report('laptop-1', [NOW]), { token: 'laptop-token' });
  const late = heldUpload(h, '/api/v1/reports', JSON.stringify(report('laptop-1', [NOW + 15_000])));
  await late.reading;
  await unpair(h.db.sql, 'laptop-1');
  // The purge has checked its System and waits on a row it deletes.
  const lock = await h.db.sql.reserve();
  await lock`BEGIN`;
  await lock`SELECT 1 FROM systems WHERE name = 'laptop-1' FOR UPDATE`;
  const purged = purgeAll(h);
  await lockWaits(h.db.sql, 1);

  expect((await late.finish()).status).toBe(403);

  await lock`COMMIT`;
  await lock.release();
  expect((await purged).kind).toBe('purged');
  expect(await left(h)).toEqual(NOTHING);
});
