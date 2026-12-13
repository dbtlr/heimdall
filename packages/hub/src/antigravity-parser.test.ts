import { expect, test } from 'bun:test';

import { antigravityParser } from './antigravity-parser.ts';

test('steps missing usage still bound the Session while only an explicit zero yields a request', () => {
  const path =
    'brain/0b1c2d3e-0000-4000-8000-000000000001/.system_generated/logs/transcript_full.jsonl';
  const partial = {
    created_at: '2026-10-06T12:00:01Z',
    input_tokens: 15,
    model: 'test-model',
    output_tokens: 2,
    status: 'DONE',
    step_index: 1,
    type: 'PLANNER_RESPONSE',
  };
  const complete = {
    ...partial,
    cache_read_tokens: 0,
    created_at: '2026-10-06T12:00:02Z',
    step_index: 2,
  };
  const last = { ...partial, created_at: '2026-10-06T12:00:03Z', step_index: 3 };
  const prefix = `${JSON.stringify(partial)}\n`;
  const batch = antigravityParser.parse({
    complete: true,
    content: Buffer.from(`${prefix}${JSON.stringify(complete)}\n${JSON.stringify(last)}`),
    factLimit: 10,
    offset: 0,
    path,
  });
  expect(batch.unreadableLines).toBe(2);
  expect(batch.span?.first.at).toBe(Date.parse(partial.created_at));
  expect(batch.span?.last.at).toBe(Date.parse(last.created_at));
  expect(batch.requests).toHaveLength(1);
  expect(batch.requests[0]).toMatchObject({
    cacheRead: 0,
    offset: Buffer.byteLength(prefix),
    requestId: antigravityParser.requestIdOf(complete, path),
  });
});
