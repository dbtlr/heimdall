import { expect, test } from 'bun:test';

import { renderToStaticMarkup } from 'react-dom/server';

import type { ServiceDetail, ServiceStop } from '../server/service-detail-types.ts';
import { renderInRouter } from './router-markup.tsx';
import { AvailabilityCard, AvailabilityStrip, StopsTable } from './service-stops.tsx';

const NOW = Date.UTC(2026, 11, 18, 12);
const STOPPED = '2026-12-18T09:00:00.000Z';

const stop: ServiceStop = {
  exitStatus: 3,
  ongoing: false,
  paired: true,
  receivedAt: STOPPED,
  restarts: 1,
  result: 'exit-code',
  sentAt: STOPPED,
  service: 'api',
  startedAt: '2026-12-18T09:01:00.000Z',
  stoppedAt: STOPPED,
  system: 'server-1',
};

const detail = {
  downs: [],
  existedSince: NOW - 200 * 86_400_000,
  now: NOW,
  reported: [{ from: NOW - 200 * 86_400_000, to: NOW }],
  selection: undefined,
  service: 'api',
  stops: [stop],
  system: 'server-1',
} satisfies Pick<
  ServiceDetail,
  'downs' | 'existedSince' | 'now' | 'reported' | 'selection' | 'service' | 'stops' | 'system'
>;

test('picking a stop keeps the Activity view the Service page was opened from', async () => {
  const html = await renderInRouter(
    <StopsTable detail={detail} />,
    '/systems/server-1/services/api?from=activity&range=30d&kind=stop',
  );

  expect(html).toContain(
    `href="/systems/server-1/services/api?from=activity&amp;range=30d&amp;kind=stop&amp;stop=${String(Date.parse(STOPPED))}"`,
  );
});

test('the 90-day summary includes a stop outside the 30-day phone strip', () => {
  const older = {
    ...stop,
    startedAt: '2026-11-06T09:05:00.000Z',
    stoppedAt: '2026-11-06T09:00:00.000Z',
  };
  const summary = renderToStaticMarkup(
    <AvailabilityCard detail={{ ...detail, note: undefined, stops: [older] }} />,
  );
  expect(summary).toContain('Availability · up to 90 days');
  expect(summary).toContain('1 other stop');
  const html = renderToStaticMarkup(<AvailabilityStrip detail={detail} timeZone="UTC" />);

  expect(html).toContain('Daily history · last 30 days');
  expect(html).toMatch(
    /<span class="sr-only max-sm:hidden">Availability over the last 90 days<\/span>/u,
  );
  expect(html).not.toContain('aria-label="Availability over 90 days"');
});
