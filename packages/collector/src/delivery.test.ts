import { afterAll, describe, expect, test } from 'bun:test';

import { ReportSchema } from '@heimdall/schema';
import type { Report, TranscriptsSection } from '@heimdall/schema';
import { sample } from '@heimdall/schema/testing';

import { flushQueue, sendReport } from './delivery.ts';
import type { Delivery } from './delivery.ts';
import { openQueue } from './queue.ts';
import type { SampleQueue } from './queue.ts';
import { NO_SECTIONS, NO_TIME_ZONE, tempStateDir } from './testing/fixtures.ts';

const identity = {
  collector: { arch: 'arm64', platform: 'darwin', version: '0.1.0' },
  sleeps: false,
  system: 'laptop-1',
} as const;

const report = (): Report => ({
  ...identity,
  samples: [sample(1000)],
  schemaVersion: 1,
  sentAt: 2000,
});

describe('sending a Report', () => {
  const received: { authorization: string | null; body: unknown; path: string }[] = [];
  let status = 202;
  const hub = Bun.serve({
    fetch: async (request) => {
      received.push({
        authorization: request.headers.get('authorization'),
        body: await request.json(),
        path: new URL(request.url).pathname,
      });
      return new Response('{"error":"bad sample"}', { status });
    },
    port: 0,
  });
  afterAll(() => hub.stop(true));

  test('posts JSON with bearer token, respects URL prefixes, and classifies 422, 401, redirects, and unreachable Hubs', async () => {
    status = 202;
    expect(await sendReport({ hub: hub.url, report: report(), token: 's3cret' })).toEqual({
      kind: 'delivered',
    });
    expect(received.at(-1)).toEqual({
      authorization: 'Bearer s3cret',
      body: report(),
      path: '/api/v1/reports',
    });

    await sendReport({ hub: new URL('/heimdall/', hub.url), report: report(), token: 't' });
    expect(received.at(-1)?.path).toBe('/heimdall/api/v1/reports');

    status = 422;
    expect(await sendReport({ hub: hub.url, report: report(), token: 't' })).toEqual({
      detail: '{"error":"bad sample"}',
      kind: 'rejected',
    });

    status = 401;
    expect(await sendReport({ hub: hub.url, report: report(), token: 't' })).toEqual({
      kind: 'failed',
      reason: 'Hub answered 401',
    });

    const elsewhere = Bun.serve({ fetch: () => new Response('ok'), port: 0 });
    const redirecting = Bun.serve({
      fetch: () => Response.redirect(elsewhere.url.href, 302),
      port: 0,
    });
    expect(await sendReport({ hub: redirecting.url, report: report(), token: 't' })).toEqual({
      kind: 'failed',
      reason: 'Hub answered 302',
    });
    await Promise.all([elsewhere.stop(true), redirecting.stop(true)]);

    const closed = Bun.serve({ fetch: () => new Response(), port: 0 });
    const deadUrl = closed.url;
    await closed.stop(true);
    expect((await sendReport({ hub: deadUrl, report: report(), token: 't' })).kind).toBe('failed');
  });
});

const scriptedHub = (outcomes: Delivery[]) => {
  const reports: Report[] = [];
  const send = (sent: Report) => {
    reports.push(sent);
    return Promise.resolve<Delivery>(outcomes.shift() ?? { kind: 'delivered' });
  };
  return { reports, send };
};

const NO_TRANSCRIPTS = { sources: [], spool: { bytes: 0, oldestAt: null } };

const flush = (
  queue: SampleQueue,
  send: (sent: Report) => Promise<Delivery>,
  transcripts: () => TranscriptsSection = () => NO_TRANSCRIPTS,
) =>
  flushQueue({
    batchSize: 2,
    identity,
    now: () => 9000,
    queue,
    sections: NO_SECTIONS,
    send,
    timeZone: NO_TIME_ZONE,
    transcripts,
  });

describe('flushing the queue', () => {
  test('drains oldest-first in batches, carries live transcripts/sleeps/timeZone, and splits by encoded byte cap', async () => {
    await using dir = await tempStateDir();
    const queue = await openQueue({ capacity: 10, stateDir: dir.path });
    for (const t of [1000, 2000, 3000, 4000, 5000]) {
      queue.append(sample(t));
    }
    const hub = scriptedHub([]);
    let bytes = 400;
    const result = await flushQueue({
      batchSize: 2,
      identity: { ...identity, sleeps: true },
      now: () => 9000,
      queue,
      sections: NO_SECTIONS,
      send: hub.send,
      timeZone: () => 'Europe/Paris',
      transcripts: () => {
        bytes -= 100;
        return {
          sources: [{ harness: 'codex', name: 'codex', status: 'capturing' }],
          spool: { bytes, oldestAt: 500 },
        };
      },
    });
    expect(hub.reports.map((r) => r.samples.map((s) => s.t))).toEqual([
      [1000, 2000],
      [3000, 4000],
      [5000],
    ]);
    expect(hub.reports.every((r) => ReportSchema.safeParse(r).success)).toBe(true);
    expect(hub.reports.map((r) => r.sleeps)).toEqual([true, true, true]);
    expect(hub.reports.map((r) => r.timeZone)).toEqual([
      'Europe/Paris',
      'Europe/Paris',
      'Europe/Paris',
    ]);
    expect(hub.reports.map((r) => r.transcripts?.spool.bytes)).toEqual([300, 200, 100]);
    expect(result).toEqual({ delivered: 5, kind: 'drained', rejected: [] });
    expect(queue.oldest(10)).toEqual([]);

    // Omits timeZone when unavailable.
    queue.append(sample(6000));
    const noTz = scriptedHub([]);
    await flush(queue, noTz.send);
    expect(noTz.reports.map((r) => 'timeZone' in r)).toEqual([false]);

    // Splits census backlog by maxReportBytes without losing or repeating samples.
    for (let t = 1; t <= 8; t += 1) {
      queue.append({
        ...sample(t),
        processes: {
          bootId: 'boot-a',
          census: {
            kind: 'complete',
            presentPids: Array.from({ length: 4 }, (_, i) => 10_000_000 + i),
            remainderMaxCores: 0,
            unknownPids: [],
          },
          intervalMs: 15_000,
          top: [],
        },
      });
    }
    const capped = scriptedHub([]);
    await flushQueue({
      identity,
      maxReportBytes: 2000,
      now: () => 9000,
      queue,
      sections: NO_SECTIONS,
      send: capped.send,
      timeZone: NO_TIME_ZONE,
      transcripts: () => NO_TRANSCRIPTS,
    });
    expect(capped.reports.length).toBeGreaterThan(1);
    expect(capped.reports.every((sent) => Buffer.byteLength(JSON.stringify(sent)) <= 2000)).toBe(
      true,
    );
    expect(capped.reports.flatMap((sent) => sent.samples.map((reading) => reading.t))).toEqual(
      Array.from({ length: 8 }, (_, i) => i + 1),
    );
    expect(queue.oldest(1)).toEqual([]);
    queue.close();
  });

  test('stops on delivery failure keeping unsent samples queued, and drops rejected plain batches', async () => {
    await using dir = await tempStateDir();
    const queue = await openQueue({ capacity: 10, stateDir: dir.path });
    for (const t of [1000, 2000, 3000, 4000]) {
      queue.append(sample(t));
    }
    const failing = scriptedHub([
      { kind: 'delivered' },
      { kind: 'failed', reason: 'Hub answered 503' },
    ]);
    expect(await flush(queue, failing.send)).toEqual({
      delivered: 2,
      kind: 'failed',
      reason: 'Hub answered 503',
      rejected: [],
    });
    expect(queue.oldest(10)).toEqual([sample(3000), sample(4000)]);

    queue.append(sample(5000));
    const rejecting = scriptedHub([{ detail: 'bad', kind: 'rejected' }]);
    expect(await flush(queue, rejecting.send)).toEqual({
      delivered: 1,
      kind: 'drained',
      rejected: [{ detail: 'bad', samples: 2 }],
    });
    expect(queue.oldest(10)).toEqual([]);
    queue.close();
  });

  test('resends samples without sections on section rejection with fresh sentAt and settles rejected sections', async () => {
    await using dir = await tempStateDir();
    const queue = await openQueue({ capacity: 10, stateDir: dir.path });
    queue.append(sample(1000));
    let clock = 9000;
    const hub = scriptedHub([
      { detail: 'bad sections', kind: 'rejected' },
      { kind: 'failed', reason: 'Hub answered 503' },
    ]);
    const settled: string[] = [];
    const settle = (name: string) => (outcome: { kind: string }) =>
      settled.push(`${name} ${outcome.kind}`);
    const sections = {
      pending: () =>
        Promise.resolve({
          records: { section: { records: [], unreadable: [] }, settle: settle('records') },
          runs: { section: { jobs: [], unreadable: [] }, settle: settle('runs') },
        }),
    };

    const result = await flushQueue({
      identity,
      now: () => clock,
      queue,
      sections,
      send: (sent) => {
        clock += 4000;
        return hub.send(sent);
      },
      timeZone: NO_TIME_ZONE,
      transcripts: () => NO_TRANSCRIPTS,
    });

    expect(
      hub.reports.map((r) => [r.records !== undefined, r.runs !== undefined, r.sentAt]),
    ).toEqual([
      [true, true, 9000],
      [false, false, 13_000],
    ]);
    expect(hub.reports[1]?.samples).toEqual(hub.reports[0]?.samples);
    expect(settled).toEqual(['records rejected', 'runs rejected']);
    expect(result).toEqual({
      delivered: 0,
      kind: 'failed',
      reason: 'Hub answered 503',
      rejected: [],
    });
    expect(queue.oldest(10)).toEqual([sample(1000)]);
    queue.close();
  });

  test('attaches pending sections only when they fit under the Report byte cap and leaves oversized ones unsettled', async () => {
    await using dir = await tempStateDir();
    const queue = await openQueue({ capacity: 10, stateDir: dir.path });
    for (let t = 1; t <= 3; t += 1) {
      queue.append(sample(t));
    }

    // Two samples fit alone, sections wait for the smaller final batch.
    const hub1 = scriptedHub([]);
    const settled1: string[] = [];
    let asked = 0;
    await flushQueue({
      batchSize: 2,
      identity,
      maxReportBytes: 850,
      now: () => 9000,
      queue,
      sections: {
        pending: () => {
          asked += 1;
          return Promise.resolve({
            records: {
              section: { records: [], unreadable: [{ kind: 'service', name: 'web' }] },
              settle: () => settled1.push('records'),
            },
            runs: {
              section: { jobs: [], unreadable: ['backup'] },
              settle: () => settled1.push('runs'),
            },
          });
        },
      },
      send: hub1.send,
      timeZone: NO_TIME_ZONE,
      transcripts: () => NO_TRANSCRIPTS,
    });
    expect(hub1.reports.map((r) => r.samples.length)).toEqual([2, 1]);
    expect(hub1.reports.map((r) => [r.records !== undefined, r.runs !== undefined])).toEqual([
      [false, false],
      [true, true],
    ]);
    expect(
      Math.max(...hub1.reports.map((r) => Buffer.byteLength(JSON.stringify(r)))),
    ).toBeLessThanOrEqual(850);
    expect(asked).toBe(1);
    expect(settled1).toEqual(['records', 'runs']);

    // Single section rides first batch only; section too large for any Report stays unsettled.
    queue.append(sample(10));
    queue.append(sample(20));
    const hub2 = scriptedHub([]);
    const settled2: string[] = [];
    await flushQueue({
      batchSize: 1,
      identity,
      now: () => 9000,
      queue,
      sections: {
        pending: () =>
          Promise.resolve({
            runs: {
              section: { jobs: [], unreadable: [] },
              settle: (o) => settled2.push(o.kind),
            },
          }),
      },
      send: hub2.send,
      timeZone: NO_TIME_ZONE,
      transcripts: () => NO_TRANSCRIPTS,
    });
    expect(hub2.reports.map((r) => [r.records !== undefined, r.runs !== undefined])).toEqual([
      [false, true],
      [false, false],
    ]);
    expect(settled2).toEqual(['delivered']);

    queue.append(sample(30));
    const hub3 = scriptedHub([]);
    const settled3: string[] = [];
    await flushQueue({
      identity,
      now: () => 9000,
      queue,
      sections: {
        pending: () =>
          Promise.resolve({
            records: {
              section: {
                records: [],
                unreadable: Array.from({ length: 14_000 }, () => ({
                  kind: 'service',
                  name: 'n'.repeat(1000),
                })),
              },
              settle: () => settled3.push('records'),
            },
          }),
      },
      send: hub3.send,
      timeZone: NO_TIME_ZONE,
      transcripts: () => NO_TRANSCRIPTS,
    });
    expect(hub3.reports.map((r) => r.records)).toEqual([undefined]);
    expect(settled3).toEqual([]);
    queue.close();
  });
});
