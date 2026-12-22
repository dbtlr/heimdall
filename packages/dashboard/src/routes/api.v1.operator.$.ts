import { createFileRoute } from '@tanstack/react-router';

import { callHub, warn } from '../server/hub-call.ts';
import { operatorHandler } from '../server/operator.ts';

const handler = operatorHandler({ callHub, onError: warn });

// The operator API as a browser reaches it: every request goes on to the Hub,
// which alone decides who may change its state.
export const Route = createFileRoute('/api/v1/operator/$')({
  server: {
    handlers: {
      ANY: ({ request }) => handler(request),
    },
  },
});
