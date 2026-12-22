import { expect, test } from 'bun:test';

import type { HubSettingsRead } from '@heimdall/schema';

import type { HubSettingsPage } from '../server/hub-settings-fn.ts';
import { HubSettingsContent } from './hub-settings.tsx';
import { HubStatusContent } from './hub-status.tsx';
import { renderInRouter } from './router-markup.tsx';

const NOW = '2026-10-06T12:00:00.000Z';
const LIMITS = {
  clock: { alert: 300, hysteresis: 5, note: 30, warning: 120 },
  cpu: {
    noteMinutes: 30,
    noteWindowMinutes: 60,
    percent: 90,
    warningMinutes: 120,
    warningWindowMinutes: 240,
  },
  disk: { alert: 90, hysteresis: 5, note: 70, warning: 80 },
  memory: { percent: 90, warningMinutes: 30, warningWindowMinutes: 60 },
  process: {
    cores: 0.5,
    noteMinutes: 30,
    noteWindowMinutes: 60,
    warningMinutes: 120,
    warningWindowMinutes: 240,
  },
  updates: { rebootWarningDays: 7, securityWarningDays: 3 },
};

const ACTIVE: HubSettingsRead['conditionLimits']['version'] = {
  activeSince: NOW,
  activeVersion: 1,
  problem: null,
  startupIgnored: false,
  state: 'active',
  storedVersion: 1,
};

const settings = (change: Partial<HubSettingsRead> = {}): HubSettingsPage => ({
  read: {
    conditionLimits: {
      builtin: LIMITS,
      fleet: {
        limits: { ...LIMITS, disk: { ...LIMITS.disk, alert: 92 } },
        set: ['disk.alert'],
        source: 'stored',
        stored: [
          {
            field: 'disk.alert',
            manager: null,
            origin: 'imported',
            setAt: NOW,
            setBy: null,
            value: 92,
          },
        ],
      },
      omitted: { systems: 0 },
      pairedSystems: 2,
      systems: [],
      systemsSettingOwn: 0,
      version: ACTIVE,
    },
    delivery: {
      channel: { kind: 'ntfy', server: 'ntfy.example.net', source: 'file' },
      failingSince: '2026-10-06T11:40:00.000Z',
      lastPushAt: '2026-10-06T11:31:00.000Z',
      notPushed: 2,
      openDeliveries: 1,
      state: 'failing',
      tokenSet: true,
      topicSet: true,
    },
    hub: {
      lastHeardAt: NOW,
      settingsRecorded: true,
      silent: false,
      startedAt: '2026-10-06T09:12:00.000Z',
      status: 'recorded',
      version: '1.2.3',
    },
    now: NOW,
    passes: [
      {
        budgetMs: 30_000,
        failingSince: null,
        intervalMs: 60_000,
        lastFinishedAt: NOW,
        lastSucceededAt: NOW,
        off: false,
        pass: 'conditions',
        running: false,
        state: 'ok',
      },
    ],
    prices: {
      lastFetchAt: null,
      models: { configured: 3, fetched: 0, total: 40 },
      overrides: { models: 3, source: 'flag' },
      pass: 'ok',
      source: { source: 'builtin', value: { kind: 'off' } },
    },
    retention: {
      databaseBytes: 4_500_000_000,
      jobRunDays: { source: 'builtin', value: 90 },
      oldestRollupAt: null,
      oldestSampleAt: null,
      rawVitalsDays: { source: 'builtin', value: 14 },
      rollupDays: { source: 'builtin', value: 365 },
      serviceStopDays: { source: 'builtin', value: 90 },
      transcriptBytes: 3_300_000_000,
    },
    startup: {
      configFile: { valuesRead: true },
      database: { source: 'environment' },
      host: { source: 'file', value: '127.0.0.1' },
      insightReader: { source: 'builtin', value: null },
      listening: '127.0.0.1:8080',
      port: { source: 'flag', value: '9000' },
    },
    system: null,
    ...change,
  },
  systems: ['laptop-1', 'server-1'],
});

const text = (html: string) => html.replaceAll(/<[^>]+>/gu, ' ').replaceAll(/\s+/gu, ' ');
const desktop = (html: string) => html.slice(0, html.indexOf('lg:hidden'));

test('each value reads with its source in words, and secrets never render', async () => {
  const html = await renderInRouter(
    <HubSettingsContent page={settings()} section={undefined} />,
    '/hub/settings',
  );
  const words = text(desktop(html));
  expect(words).toContain('ntfy at ntfy.example.net Source: hub.toml');
  expect(words).toContain('Set, hidden');
  expect(words).toContain('3 models Source: Flag');
  expect(words).toContain('Connected, address hidden Source: Environment');
  expect(words).toContain('Values read, path not shown');
  expect(words).toContain('14 days Source: Built-in');
  expect(words).toMatch(
    /Built-in 90% \/ 80% \/ 70% , replaced by › Fleet default 92% \/ 80% \/ 70% Source: Imported · every System/u,
  );
  expect(html).toContain('<s>90% / 80% / 70%</s>');
});

test('the navigation marks failing delivery with its word, and the current section', async () => {
  const html = await renderInRouter(
    <HubSettingsContent page={settings()} section="limits" />,
    '/hub/settings/limits',
  );
  const nav = /aria-label="Hub settings sections"[\s\S]*?<\/nav>/u.exec(html)?.[0] ?? '';
  expect(text(nav)).toContain('Delivery Failing');
  expect(nav).toMatch(/aria-current="page"[^>]*>[^<]*<span>Condition limits/u);
  expect(nav).toContain('href="/hub/settings/delivery"');
});

test('limits the Hub does not use yet, or a hub.toml it no longer reads, say so and mark the section', async () => {
  const base = settings();
  const html = await renderInRouter(
    <HubSettingsContent
      page={settings({
        conditionLimits: {
          ...base.read.conditionLimits,
          version: { ...ACTIVE, startupIgnored: true, state: 'pending', storedVersion: 2 },
        },
      })}
      section="limits"
    />,
    '/hub/settings/limits',
  );
  const words = text(desktop(html));
  expect(words).toContain('Condition limits Needs a look');
  expect(words).toContain('A stored change is pending.');
  expect(words).toContain('The [conditions] section of hub.toml changed');
});

test('View delivery leads to Hub status without marking it the current page', async () => {
  const html = await renderInRouter(
    <HubSettingsContent page={settings()} section="delivery" />,
    '/hub/settings/delivery',
  );
  const links = html.match(/<a[^>]*href="\/hub"[^>]*>/gu) ?? [];
  expect(links.length).toBeGreaterThan(0);
  for (const link of links) {
    expect(link).not.toContain('aria-current');
  }
});

test('an older Hub says it recorded nothing, and a silent Hub keeps its last settings', async () => {
  const older = await renderInRouter(
    <HubSettingsContent
      page={settings({
        hub: {
          lastHeardAt: NOW,
          settingsRecorded: false,
          silent: false,
          startedAt: NOW,
          status: 'recorded',
          version: '1.2.3',
        },
      })}
      section={undefined}
    />,
    '/hub/settings',
  );
  expect(text(older)).toContain(
    'recorded nothing about what it applied, so each source reads Unknown',
  );
  const silent = await renderInRouter(
    <HubSettingsContent
      page={settings({
        hub: {
          lastHeardAt: '2026-10-06T10:00:00.000Z',
          settingsRecorded: true,
          silent: true,
          startedAt: '2026-10-06T09:12:00.000Z',
          status: 'recorded',
          version: '1.2.3',
        },
      })}
      section={undefined}
    />,
    '/hub/settings',
  );
  expect(text(silent)).toContain('The last settings Hub 1.2.3 applied');
  expect(text(silent)).toContain(
    'The Hub has recorded nothing for 2 h: it may be stopped or stuck.',
  );
});

test('a phone section page has a way back and the picker above the limits', async () => {
  const html = await renderInRouter(
    <HubSettingsContent page={settings()} section="limits" />,
    '/hub/settings/limits',
  );
  const phone = html.slice(html.indexOf('lg:hidden'));
  expect(phone).toMatch(/href="\/hub\/settings"[^>]*>‹ Hub settings/u);
  expect(phone.indexOf('Show limits for')).toBeLessThan(phone.indexOf('Disk alert'));
  expect(phone).toContain('min-h-11');
});

test('Hub status links each governed checklist row to its Hub settings section', async () => {
  const html = await renderInRouter(
    <HubStatusContent
      status={{
        checks: [
          { detail: [], part: 'Alert delivery', settings: 'delivery', state: 'ok', text: ['Ok'] },
          { detail: [], part: 'Intake', state: 'ok', text: ['Ok'] },
          { detail: [], part: 'Retention', settings: 'retention', state: 'ok', text: ['Ok'] },
        ],
        details: [],
        down: undefined,
        runtime: 'recorded',
        tables: [],
        version: '1.2.3',
      }}
    />,
    '/hub',
  );
  // Each link reads its section's name to assistive technology; the visible text stays.
  const links = [...html.matchAll(/<a[^>]*href="(\/hub\/settings\/[a-z]+)"[^>]*>(.*?)<\/a>/gu)];
  expect(links.map(([, href, inner]) => [href, text(inner!).trim()])).toEqual([
    ['/hub/settings/delivery', 'View Delivery settings'],
    ['/hub/settings/retention', 'View Retention and storage settings'],
  ]);
  for (const link of links) {
    expect(link[2]!.replaceAll(/<span class="sr-only">[^<]*<\/span>/gu, '')).toBe('View settings');
  }
});
