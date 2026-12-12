import { describe, expect, test } from 'bun:test';

import {
  ChecksReadSchema,
  ChecksSectionSchema,
  filesRecordDigest,
  mirrorChecks,
} from './checks-section.ts';
import type { ChecksSection } from './checks-section.ts';
import { ReportSchema } from './report.ts';
import { sample } from './testing.ts';

const report = (extra: { checks?: ChecksSection } = {}) => ({
  collector: { arch: 'arm64', platform: 'darwin', version: '0.4.0' },
  samples: [sample(1_759_700_000_000)],
  schemaVersion: 1,
  sentAt: 1_759_700_015_000,
  system: 'laptop-1',
  ...extra,
});

const DRIFTED = {
  path: '/etc/webapp/webapp.conf',
  record: 'webapp-config',
  since: 1_759_690_000_000,
  state: 'drifted',
} as const;

const WEB_UP = {
  check: 'supervisor',
  detail: 'ActiveState=active',
  service: 'web',
  since: 1_759_690_000_000,
  state: 'up',
} as const;

const mirrored = (section: ChecksSection) => mirrorChecks(ChecksSectionSchema.parse(section));

describe('a Report', () => {
  test('parses checks with files, overBudget markers, absent checks, and drops unknown future parts', () => {
    const filesChecks = {
      files: [DRIFTED, { ...DRIFTED, path: '/etc/webapp/b', state: 'missing' }],
    };
    expect(ReportSchema.parse(report({ checks: filesChecks })).checks).toEqual(filesChecks);

    const overBudget = { overBudget: { files: { bytes: 2_000_000 } }, services: [WEB_UP] };
    expect(ReportSchema.parse(report({ checks: overBudget })).checks).toEqual(overBudget);

    expect(ReportSchema.parse(report()).checks).toBeUndefined();

    const parsed = ReportSchema.parse(
      report({
        checks: { certificates: [{ name: 'web', state: 'expired' }], files: [] } as ChecksSection,
      }),
    );
    expect(parsed.checks).toEqual({ files: [] });
    expect(ReportSchema.parse(report({ checks: {} })).checks).toEqual({});
    expect(
      ReportSchema.parse(report({ checks: { certificates: [{ name: 'web' }] } as ChecksSection }))
        .checks,
    ).toEqual({});
  });

  test('refuses invalid file check entries', () => {
    for (const entry of [
      { ...DRIFTED, record: '../x' },
      { ...DRIFTED, path: '' },
      { ...DRIFTED, since: -1 },
    ]) {
      expect(ReportSchema.safeParse(report({ checks: { files: [entry] } })).success).toBe(false);
    }
  });
});

describe('the checks a Hub mirrors', () => {
  test('mirrors file checks, maps unknown states to unreadable, deduplicates, and honors overBudget', () => {
    expect(mirrored({ files: [DRIFTED] })).toMatchObject({ fileRecords: [], files: [DRIFTED] });
    expect(mirrored({ files: [{ ...DRIFTED, state: 'sparkling' }] })).toMatchObject({
      fileRecords: [],
      files: [{ ...DRIFTED, state: 'unreadable' }],
    });
    expect(
      mirrored({ files: [DRIFTED, { ...DRIFTED, since: 1_759_691_000_000, state: 'missing' }] }),
    ).toMatchObject({
      fileRecords: [],
      files: [{ ...DRIFTED, since: 1_759_691_000_000, state: 'missing' }],
    });
    expect(
      mirrored({ files: [DRIFTED], overBudget: { files: { bytes: 2_000_000 } } }),
    ).toMatchObject({ fileRecords: null, files: null, filesOverBudgetBytes: 2_000_000 });
  });
});

describe('a files record digest', () => {
  const A = { path: '/etc/a', sha256: 'a'.repeat(64) };
  const B = { path: '/etc/b', sha256: 'b'.repeat(64) };

  test('is order-independent code-unit sorted SHA-256 and changes with path or hash', async () => {
    const digest = await filesRecordDigest({ files: [A, B] });
    expect(digest).toBe('226e294b986bd39fdfe1a31df234c45c9469895494cc1e1cfdae5a538a09976d');
    expect(await filesRecordDigest({ files: [B, A] })).toBe(digest);

    const upper = { path: '/etc/B', sha256: 'c'.repeat(64) };
    const lower = { path: '/etc/a', sha256: 'd'.repeat(64) };
    expect(await filesRecordDigest({ files: [lower, upper] })).toBe(
      new Bun.CryptoHasher('sha256')
        .update(`/etc/B\0${upper.sha256}\n/etc/a\0${lower.sha256}\n`)
        .digest('hex'),
    );

    expect(await filesRecordDigest({ files: [A, { ...B, sha256: 'c'.repeat(64) }] })).not.toBe(
      digest,
    );
    expect(await filesRecordDigest({ files: [A, { ...B, path: '/etc/c' }] })).not.toBe(digest);
    expect(await filesRecordDigest({ files: [A] })).not.toBe(digest);
  });
});

describe('the parts of a checks section', () => {
  test('parses and mirrors fileRecords digests, deduplicates, requires files part, and refuses invalid entries', () => {
    const checks = {
      fileRecords: [{ digest: 'f'.repeat(64), record: 'webapp-config' }],
      files: [DRIFTED],
    };
    expect(ReportSchema.parse(report({ checks })).checks).toEqual(checks);
    expect(mirrored({})).toMatchObject({ fileRecords: null, files: null });
    expect(mirrored({ files: [] })).toMatchObject({ fileRecords: [], files: [] });
    expect(
      mirrored({
        fileRecords: [
          { digest: '1'.repeat(64), record: 'a' },
          { digest: '2'.repeat(64), record: 'a' },
        ],
        files: [],
      }),
    ).toMatchObject({ fileRecords: [{ digest: '2'.repeat(64), record: 'a' }], files: [] });
    expect(mirrored({ fileRecords: [{ digest: '1'.repeat(64), record: 'a' }] })).toMatchObject({
      fileRecords: null,
      files: null,
    });
    for (const entry of [
      { digest: 'xyz', record: 'a' },
      { digest: 'f'.repeat(64), record: 'a/b' },
    ]) {
      expect(ReportSchema.safeParse(report({ checks: { fileRecords: [entry] } })).success).toBe(
        false,
      );
    }
  });
});

describe('the services part of a checks section', () => {
  test('carries and mirrors image reference on supervisor checks only and refuses unusable references', () => {
    const check = { ...WEB_UP, image: 'nginx:1.27-alpine' };
    expect(mirrored({ services: [check] }).services).toEqual([check]);

    const read = {
      receivedAt: '2026-10-27T08:00:01.000Z',
      sentAt: '2026-10-27T08:00:00.000Z',
      services: [{ ...check, since: '2026-10-27T07:00:00.000Z' }],
    };
    expect(ChecksReadSchema.parse(read)).toEqual(read);

    const health = { ...WEB_UP, check: 'health', image: 'nginx:1.27' };
    expect(mirrored({ services: [health] }).services).toEqual([{ ...WEB_UP, check: 'health' }]);

    const dockerCheck = { ...WEB_UP, detail: 'status running', image: 'ghcr.io/example/web:1.2.3' };
    expect(ChecksSectionSchema.parse({ services: [dockerCheck] }).services).toEqual([dockerCheck]);
    expect(
      ChecksSectionSchema.parse({ services: [{ ...dockerCheck, image: 'x'.repeat(512) }] })
        .services?.[0]?.image,
    ).toHaveLength(512);

    for (const image of ['', 'x'.repeat(513), 'web:\u0085', '\ud800']) {
      expect(ChecksSectionSchema.safeParse({ services: [{ ...WEB_UP, image }] }).success).toBe(
        false,
      );
    }
  });

  test('parses valid service checks and refuses invalid service check fields', () => {
    const checks = { services: [WEB_UP, { ...WEB_UP, service: 'db', state: 'stopped' }] };
    expect(ReportSchema.parse(report({ checks })).checks).toEqual(checks);

    for (const entry of [
      { ...WEB_UP, service: 'a/b' },
      { ...WEB_UP, check: '' },
      { ...WEB_UP, state: '' },
      { ...WEB_UP, since: -1 },
      { ...WEB_UP, detail: 'x'.repeat(1000) },
    ]) {
      expect(ReportSchema.safeParse(report({ checks: { services: [entry] } })).success).toBe(false);
    }
  });

  test('mirrors service checks with unknown states, health checks, unknown check kinds, duplicates, and overBudget', () => {
    expect(mirrored({ services: [WEB_UP] }).services).toEqual([WEB_UP]);
    expect(mirrored({ files: [] }).services).toBeNull();
    expect(mirrored({ services: [{ ...WEB_UP, state: 'sparkling' }] }).services).toEqual([
      { ...WEB_UP, state: 'unknown' },
    ]);

    const health = { ...WEB_UP, check: 'health', detail: 'HTTP 503', state: 'unhealthy' } as const;
    expect(mirrored({ services: [WEB_UP, health] }).services).toEqual([WEB_UP, health]);
    expect(mirrored({ services: [{ ...WEB_UP, check: 'tls' }, WEB_UP] }).services).toEqual([
      WEB_UP,
    ]);

    const later = { ...WEB_UP, since: 1_759_691_000_000, state: 'stopped' } as const;
    expect(mirrored({ services: [WEB_UP, later] }).services).toEqual([later]);
    expect(
      mirrored({ overBudget: { services: { bytes: 2_000_000 } }, services: [WEB_UP] }),
    ).toMatchObject({ services: null, servicesOverBudgetBytes: 2_000_000 });
    expect(
      mirrored({ overBudget: { files: { bytes: 2_000_000 } }, services: [WEB_UP] }),
    ).toMatchObject({ filesOverBudgetBytes: 2_000_000, services: [WEB_UP] });
  });
});
