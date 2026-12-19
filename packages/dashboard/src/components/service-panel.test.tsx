import { expect, test } from 'bun:test';

import { renderToStaticMarkup } from 'react-dom/server';

import type { ServiceDetail } from '../server/service-detail-types.ts';
import { ServicePanel } from './service-panel.tsx';

const NOW = Date.UTC(2026, 11, 14, 14);
const HOUR = 3_600_000;

// What the panel reads of a Service whose health check fails, with an update
// available and the latest upstream check failed.
const DETAIL: Pick<ServiceDetail, 'installed' | 'now' | 'recorded' | 'unit' | 'update'> = {
  installed: {
    missingApplication: undefined,
    upstream: 'github:grafana/grafana',
    version: 'v2.3.0',
  },
  now: NOW,
  recorded: {
    checks: [
      { check: 'supervisor', detail: '', since: NOW - 5 * HOUR, state: 'up' },
      { check: 'health', detail: 'HTTP 503', since: NOW - HOUR, state: 'unhealthy' },
    ],
    name: 'grafana',
    supervisor: 'systemd',
  },
  unit: 'grafana.service',
  update: {
    failure: { at: NOW - HOUR, reason: 'GitHub answered 502', succeededAt: NOW - 30 * HOUR },
    status: { kind: 'update', since: NOW - 2 * HOUR, source: 'upstream', version: 'v2.4.1' },
  },
};

const text = (html: string) => html.replaceAll(/<[^>]+>/gu, '').replaceAll(/\s+/gu, ' ');

test('the Service panel names each check, shows the versions as literals and keeps a failed update check', () => {
  const html = renderToStaticMarkup(<ServicePanel detail={DETAIL} />);
  // A check's words and times wait for the viewer's time zone, after hydration.
  expect(text(html)).toContain('Supervisor');
  expect(text(html)).toContain('Health');
  expect(html).toContain('<span class="font-mono">v2.3.0</span>');
  expect(html).toContain('<span class="font-mono">github:grafana/grafana</span>');
  expect(text(html)).toContain('Update v2.4.1');
  expect(html).toContain('<span class="font-mono">v2.4.1</span>');
  expect(text(html)).toContain('Last check failed');
  // Sentence-case section headings, not small capitals.
  expect(html).not.toContain('uppercase');
  expect(html).toMatch(/<h2 class="[^"]*text-base[^"]*">Checks<\/h2>/u);
});
