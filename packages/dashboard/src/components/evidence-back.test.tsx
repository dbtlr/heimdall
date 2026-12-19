import { expect, test } from 'bun:test';

import { EvidenceBack } from './evidence-back.tsx';
import { renderInRouter } from './router-markup.tsx';

const PIN = Date.UTC(2026, 11, 17, 23, 58);

test('an evidence page opened from Activity leads back to the same range, filters and pin, and still to its System', async () => {
  const view = {
    kind: 'stop' as const,
    pin: PIN,
    pinOn: 'server-1',
    range: '30d' as const,
    system: 'server-1',
  };
  const html = await renderInRouter(
    <EvidenceBack
      fallback={{ label: 'Services', to: '/services' }}
      system="server-1"
      view={view}
    />,
    '/systems/server-1/services/api',
  );

  expect(html).toContain(
    `href="/activity?kind=stop&amp;pin=${String(PIN)}&amp;pinOn=server-1&amp;range=30d&amp;system=server-1"`,
  );
  expect(html).toContain('‹ Activity');
  expect(html).not.toContain('aria-current');
  expect(html).toMatch(/href="\/systems\/server-1"/u);
});

test('an evidence page opened from anywhere else keeps its usual way back', async () => {
  const html = await renderInRouter(
    <EvidenceBack
      fallback={{ label: 'Services', to: '/services' }}
      system="server-1"
      view={undefined}
    />,
    '/systems/server-1/services/api',
  );

  expect(html).toContain('href="/services"');
  expect(html).not.toContain('/activity');
});

test('a Service opened from filtered Services leads back to the same filters', async () => {
  const html = await renderInRouter(
    <EvidenceBack
      fallback={{ label: 'Services', search: { status: ['down'] }, to: '/services' }}
      system="server-1"
      view={undefined}
    />,
    '/systems/server-1/services/api',
  );

  expect(html).toContain('href="/services?status=%5B%22down%22%5D"');
  expect(html).toContain('‹ Services');
});
