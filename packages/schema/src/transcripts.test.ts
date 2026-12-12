import { describe, expect, test } from 'bun:test';

import { ReportSchema } from './report.ts';
import type { Report } from './report.ts';
import { sample } from './testing.ts';
import {
  MAX_TRANSCRIPT_CHUNK_BYTES,
  MAX_TRANSCRIPT_REQUEST_BYTES,
  OpenGenerationSchema,
} from './transcripts.ts';
import type { TranscriptsSection } from './transcripts.ts';

const report = (): Report => ({
  collector: { arch: 'arm64', platform: 'darwin', version: '0.1.0' },
  samples: [sample(1_759_700_000_000)],
  schemaVersion: 1,
  sentAt: 1_759_700_030_000,
  system: 'laptop-1',
});

const transcripts: TranscriptsSection = {
  sources: [
    { harness: 'claude-code', name: 'claude-code', status: 'capturing' },
    { harness: 'codex', name: 'codex', status: 'absent' },
  ],
  spool: { bytes: 4096, oldestAt: 1_759_700_000_000 },
};

test('a full chunk, gzipped at its worst, fits under the request cap', () => {
  const incompressible = crypto.getRandomValues(new Uint8Array(MAX_TRANSCRIPT_CHUNK_BYTES));

  expect(Bun.gzipSync(incompressible).byteLength).toBeLessThan(MAX_TRANSCRIPT_REQUEST_BYTES);
});

describe('opening a generation', () => {
  test('accepts valid relative paths up to 4096 bytes', () => {
    for (const path of [
      '2026/10/09/rollout-2026-10-09T10-00-00-0b1c.jsonl',
      'café project/tool results/out 1.txt',
      'a'.repeat(4096),
    ]) {
      expect(OpenGenerationSchema.safeParse({ path, source: 'claude-code' }).success).toBe(true);
    }
  });

  test('refuses absolute, traversal, malformed, oversized paths and invalid source names', () => {
    for (const path of [
      '/home/user/.claude/projects/a.jsonl',
      'projects/../../secrets',
      './a.jsonl',
      'projects//a.jsonl',
      'projects/',
      '',
      'a\0.jsonl',
      'a\uD800.jsonl',
      'a'.repeat(4097),
      '漢'.repeat(1366),
    ]) {
      expect(OpenGenerationSchema.safeParse({ path, source: 'claude-code' }).success).toBe(false);
    }
    expect(OpenGenerationSchema.safeParse({ path: 'a.jsonl', source: 'Claude Code' }).success).toBe(
      false,
    );
  });
});

describe("a Report's transcripts section", () => {
  test('parses sources, optional absence, empty sources, and unknown future harnesses/statuses', () => {
    expect(ReportSchema.parse({ ...report(), transcripts }).transcripts).toEqual(transcripts);
    expect(ReportSchema.parse(report()).transcripts).toBeUndefined();

    const off = { sources: [], spool: { bytes: 0, oldestAt: null } };
    expect(ReportSchema.parse({ ...report(), transcripts: off }).transcripts).toEqual(off);

    const newer = {
      ...transcripts,
      sources: [{ harness: 'gemini', name: 'gemini', status: 'paused' }],
    };
    expect(ReportSchema.safeParse({ ...report(), transcripts: newer }).success).toBe(true);
  });

  test('rejects duplicate source names, empty statuses, and negative spool sizes', () => {
    for (const section of [
      {
        ...transcripts,
        sources: [
          { harness: 'claude-code', name: 'claude', status: 'capturing' },
          { harness: 'codex', name: 'claude', status: 'capturing' },
        ],
      },
      { ...transcripts, sources: [{ harness: 'codex', name: 'codex', status: '' }] },
      { ...transcripts, spool: { bytes: -1, oldestAt: null } },
    ]) {
      expect(ReportSchema.safeParse({ ...report(), transcripts: section }).success).toBe(false);
    }
  });
});
