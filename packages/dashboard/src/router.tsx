import { createRouter } from '@tanstack/react-router';

import { keepReadingsOf } from './lib/kept-readings.ts';
import { ROUTER_OPTIONS } from './router-options.tsx';
import { routeTree } from './routeTree.gen.ts';

// Start calls this for every request on the server, and once in the browser,
// whose router keeps a page's readings through a failed refresh.
export const getRouter = () => {
  const router = createRouter({ ...ROUTER_OPTIONS, routeTree });
  if (typeof document !== 'undefined') {
    keepReadingsOf(router);
  }
  return router;
};
