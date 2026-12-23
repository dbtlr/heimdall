import { expect, test } from 'bun:test';

import type { HubSettingsRead } from '@heimdall/schema';

import type { SettingsSection } from '../lib/hub-settings.ts';
import { NO_PRICES } from '../lib/limit-testing.ts';
import type { HubSettingsPage } from '../server/hub-settings-page.ts';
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
  cleared: [],
  paired: ['laptop-1', 'server-1'],
  prices: NO_PRICES,
  reach: undefined,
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
      dashboard: null,
      failingSince: '2026-10-06T11:40:00.000Z',
      lastPushAt: '2026-10-06T11:31:00.000Z',
      notPushed: 2,
      on: true,
      openDeliveries: 1,
      server: 'ntfy.example.net',
      source: 'file',
      state: 'failing',
      stored: [],
      token: 'set',
      topic: 'set',
      unreadable: [],
      version: {
        ...ACTIVE,
        activeSince: null,
        activeVersion: null,
        state: 'unknown',
        storedVersion: null,
      },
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
      version: {
        activeSince: null,
        activeVersion: null,
        problem: null,
        startupIgnored: false,
        state: 'unknown',
        storedVersion: null,
      },
    },
    retention: {
      databaseBytes: 4_500_000_000,
      jobRunDays: { source: 'builtin', value: 90 },
      oldestRollupAt: null,
      oldestSampleAt: null,
      rawVitalsDays: { source: 'builtin', value: 14 },
      rollupDays: { source: 'builtin', value: 365 },
      serviceStopDays: { source: 'builtin', value: 90 },
      stored: [],
      transcriptBytes: 3_300_000_000,
      version: {
        activeSince: null,
        activeVersion: 1,
        problem: null,
        startupIgnored: false,
        state: 'active',
        storedVersion: 1,
      },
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

const wordsOf = async (section: SettingsSection | undefined, item?: string) =>
  text(
    await renderInRouter(
      <HubSettingsContent item={item} page={settings()} section={section} />,
      '/hub/settings',
    ),
  );

test('each value reads with its source in words, and secrets never render', async () => {
  // Desktop opens the first section until the address names one.
  const delivery = await wordsOf(undefined);
  expect(delivery).toMatch(/Server ntfy\.example\.net .* Access token Set .*Source: hub\.toml/u);
  expect(delivery).toContain('Not pushed 2 alerts');
  expect(await wordsOf('prices')).toContain('Off, no list is fetched Source: Built-in');
  const startup = await wordsOf('startup');
  expect(startup).toContain('Connected, address hidden Source: Environment');
  expect(startup).toContain('Values read, path not shown');
  expect(await wordsOf('retention')).toContain('14 days Source: Built-in');
  expect(await wordsOf('limits')).toMatch(
    /Built-in note 70% warning 80% alert 90% , replaced by › Fleet default note 70% warning 80% alert 92% Source: Alert imported/u,
  );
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
  const words = text(html);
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

const renderLimits = (item?: string) =>
  renderInRouter(
    <HubSettingsContent item={item} page={settings()} section="limits" />,
    '/hub/settings/limits',
  );

test('a phone page has a way back to the page above it, and one kind has its own title', async () => {
  const list = await renderLimits();
  expect(list).toMatch(/href="\/hub\/settings"[^>]*>‹ Hub settings/u);
  expect(list.indexOf('Show limits for')).toBeLessThan(list.indexOf('>Disk<'));
  const kind = await renderLimits('memory');
  expect(kind).not.toContain('‹ Hub settings');
  expect(kind).toMatch(/href="\/hub\/settings\/limits#limit-memory"[^>]*>‹ Condition limits/u);
  expect(kind).toMatch(/<h2[^>]*>Memory<\/h2>/u);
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
    // One child, so that the flex row keeps the space on screen.
    expect(link[2]!.replaceAll(/<span class="sr-only">[^<]*<\/span>/gu, '')).toBe(
      '<span>View settings</span>',
    );
  }
});
