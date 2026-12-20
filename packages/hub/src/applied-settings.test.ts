import { describe, expect, test } from 'bun:test';

import { HubAppliedSchema } from '@heimdall/schema';

import {
  appliedSettings,
  conditionOverrides,
  flagGiven,
  publicPriceSource,
  sourceOf,
} from './applied-settings.ts';
import { CLOCK_LIMITS, DISK_LIMITS } from './condition-limits.ts';

const SECRET_URL = 'postgres://heimdall:db-s3cret@db.example:5432/heimdall';

describe('flagGiven', () => {
  test('finds a flag spelled alone or with its value, before any --', () => {
    expect(flagGiven(['serve', '--port', '9000'], 'port')).toBe(true);
    expect(flagGiven(['serve', '--port=9000'], 'port')).toBe(true);
    expect(flagGiven(['serve', '--', '--port', '9000'], 'port')).toBe(false);
    expect(flagGiven(['serve', '--portal', 'x'], 'port')).toBe(false);
    expect(flagGiven(['serve', '--host', '0.0.0.0'], 'port')).toBe(false);
  });
});

describe('sourceOf', () => {
  const input = { env: 'HEIMDALL_PORT', file: 'port', flag: 'port' } as const;

  test('reads a flag over a variable over a file key over the built-in default', () => {
    const all = {
      argv: ['serve', '--port', '1'],
      config: { port: 2 },
      env: { HEIMDALL_PORT: '3' },
    };
    expect(sourceOf(input, all)).toBe('flag');
    expect(sourceOf(input, { ...all, argv: ['serve'] })).toBe('environment');
    expect(sourceOf(input, { ...all, argv: ['serve'], env: {} })).toBe('file');
    expect(sourceOf(input, { argv: ['serve'], config: {}, env: {} })).toBe('builtin');
  });

  test('ignores an empty variable, as Loom does', () => {
    expect(sourceOf(input, { argv: [], config: { port: 2 }, env: { HEIMDALL_PORT: '' } })).toBe(
      'file',
    );
  });

  test('finds a nested file key', () => {
    const database = { env: 'HEIMDALL_DATABASE_URL', file: 'database.url', flag: 'database' };
    expect(sourceOf(database, { argv: [], config: { database: { url: 'x' } }, env: {} })).toBe(
      'file',
    );
    expect(sourceOf(database, { argv: [], config: { database: {} }, env: {} })).toBe('builtin');
  });
});

describe('publicPriceSource', () => {
  test('keeps only the address of a list, dropping its query and fragment', () => {
    expect(
      publicPriceSource({
        kind: 'list',
        url: new URL('https://prices.example/list.json?key=k1#x'),
      }),
    ).toEqual({ kind: 'list', url: 'https://prices.example/list.json' });
    expect(publicPriceSource({ kind: 'off' })).toEqual({ kind: 'off' });
  });
});

describe('conditionOverrides', () => {
  test('names the fields the fleet default and each System set', () => {
    const overrides = conditionOverrides({
      disk: { alert: 92 },
      systems: { 'laptop-1': { clock: { warning: 5 } }, 'server-1': {} },
    });
    expect(overrides.fleet).toEqual({ disk: { alert: 92 } });
    expect(overrides.systems.get('laptop-1')).toEqual({ clock: { warning: 5 } });
    expect(overrides.systems.get('server-1')).toEqual({});
  });

  test('sets nothing without a section', () => {
    expect(conditionOverrides(undefined)).toEqual({ fleet: {}, systems: new Map() });
  });
});

describe('appliedSettings', () => {
  const base = {
    argv: ['serve'],
    config: {},
    delivery: undefined,
    env: { HEIMDALL_DATABASE_URL: SECRET_URL },
    listening: '127.0.0.1:8080',
    options: {
      host: '127.0.0.1',
      'insight-reader': undefined,
      port: '8080',
      'price-source': { kind: 'off' as const },
    },
    priceOverrideModels: undefined,
  };

  test('records built-in defaults and the database by its source alone', () => {
    const applied = appliedSettings(base);
    expect(HubAppliedSchema.parse(applied)).toEqual(applied);
    expect(applied.host).toEqual({ source: 'builtin', value: '127.0.0.1' });
    expect(applied.port).toEqual({ source: 'builtin', value: '8080' });
    expect(applied.database).toEqual({ source: 'environment' });
    expect(applied.delivery).toEqual({ server: null, source: 'builtin', tokenSet: false });
    expect(applied.conditions.source).toBe('builtin');
    expect(applied.conditions.builtin.disk).toEqual(DISK_LIMITS);
    expect(applied.conditions.builtin.clock).toEqual(CLOCK_LIMITS);
    expect(applied.configFile).toEqual({ valuesRead: false });
    expect(applied.retention).toEqual({
      jobRunDays: 90,
      rawVitalsDays: 14,
      rollupDays: 365,
      serviceStopDays: 90,
    });
  });

  test('records file values, a flag over the file, and never a secret or a path', () => {
    const applied = appliedSettings({
      ...base,
      argv: ['serve', '--config', '/home/op/.config/heimdall/hub.toml', '--port', '9000'],
      config: {
        conditions: { disk: { alert: 92 } },
        database: { url: SECRET_URL },
        delivery: {},
        host: '0.0.0.0',
        port: 8081,
        prices: { overrides: '/srv/prices.json' },
      },
      delivery: {
        dashboard: new URL('https://dashboard.example/'),
        token: 'tk_s3cret',
        topic: 'heimdall-x7Qp',
        url: new URL('https://ntfy.example.net/'),
      },
      env: {},
      options: { ...base.options, host: '0.0.0.0', port: '9000' },
      priceOverrideModels: 3,
    });
    expect(applied.host).toEqual({ source: 'file', value: '0.0.0.0' });
    expect(applied.port).toEqual({ source: 'flag', value: '9000' });
    expect(applied.database).toEqual({ source: 'file' });
    expect(applied.delivery).toEqual({
      server: 'ntfy.example.net',
      source: 'file',
      tokenSet: true,
    });
    expect(applied.priceOverrides).toEqual({ models: 3, source: 'file' });
    expect(applied.conditions.source).toBe('file');
    expect(applied.configFile).toEqual({ valuesRead: true });
    const text = JSON.stringify(applied);
    for (const secret of ['db-s3cret', 'tk_s3cret', 'x7Qp', '/srv/prices.json', 'hub.toml']) {
      expect(text).not.toContain(secret);
    }
  });

  test('records an environment variable over a file key', () => {
    const applied = appliedSettings({
      ...base,
      config: { prices: { source: 'off' } },
      env: { HEIMDALL_PRICE_SOURCE: 'https://prices.example/list.json' },
      options: {
        ...base.options,
        'price-source': { kind: 'list', url: new URL('https://prices.example/list.json') },
      },
    });
    expect(applied.priceSource).toEqual({
      source: 'environment',
      value: { kind: 'list', url: 'https://prices.example/list.json' },
    });
  });
});
