import { createFileRoute } from '@tanstack/react-router';

import { hubFinder } from '../server/hub-address.ts';
import { operatorHandler } from '../server/operator.ts';

// To stderr, which the Service appends to its log.
const warn = (message: string) => {
  console.error('Changes to the Hub:', message);
};

const handler = operatorHandler({ hub: hubFinder(process.env, warn), onError: warn });

// The operator API as a browser reaches it: every request goes on to the Hub,
// which alone decides who may change its state.
export const Route = createFileRoute('/api/v1/operator/$')({
  server: {
    handlers: {
      ANY: ({ request }) => handler(request),
    },
  },
});
