import { expect, test } from 'bun:test';

import { EmptyFleetScene } from './fleet-scenes.tsx';
import { renderInRouter } from './router-markup.tsx';

const hrefs = (html: string) => [...html.matchAll(/href="([^"]*)"/gu)].map(([, href]) => href);

test('each empty fleet says what it lacks and points to its next step', async () => {
  const setup = await renderInRouter(<EmptyFleetScene empty={{ kind: 'setup' }} />, '/activity');
  expect(setup).toContain('Welcome to Heimdall');
  expect(hrefs(setup)).toEqual([
    'https://github.com/dbtlr/heimdall/blob/main/docs/collectors/pair.md',
  ]);

  const history = await renderInRouter(
    <EmptyFleetScene empty={{ kind: 'history' }} />,
    '/activity',
  );
  expect(history).toContain('No Systems paired');
  expect(hrefs(history)[0]).toBe('/activity');

  const one = await renderInRouter(
    <EmptyFleetScene empty={{ kind: 'waiting', names: ['laptop-1'] }} />,
    '/activity',
  );
  expect(one).toContain('Waiting for the first Report');
  expect(one).toContain('The Hub has paired laptop-1.');
  expect(hrefs(one)[0]).toBe('/systems/laptop-1');

  const here = await renderInRouter(
    <EmptyFleetScene current="laptop-1" empty={{ kind: 'waiting', names: ['laptop-1'] }} />,
    '/systems/laptop-1',
  );
  expect(hrefs(here)).toEqual([
    'https://github.com/dbtlr/heimdall/blob/main/docs/troubleshooting/README.md#the-dashboard-has-no-new-readings',
  ]);

  const several = await renderInRouter(
    <EmptyFleetScene
      empty={{ kind: 'waiting', names: ['laptop-1', 'server-1', 'server-2', 'server-3'] }}
    />,
    '/activity',
  );
  expect(several).toContain('The Hub has paired 4 Systems.');
  expect(several).toContain('their Collectors are running');
});
