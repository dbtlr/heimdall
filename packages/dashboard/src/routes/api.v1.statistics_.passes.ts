import { createFileRoute } from '@tanstack/react-router';

import { database } from '../server/database.ts';
import { onlyGet } from '../server/only-get.ts';
import { statisticsPassesAnswer } from '../server/statistics.ts';

// The refresh passes the Hub keeps, in a bounded range (ADR-0026).
export const Route = createFileRoute('/api/v1/statistics_/passes')({
  server: {
    handlers: {
      ANY: onlyGet,
      GET: ({ request }) =>
        statisticsPassesAnswer({
          database,
          // To stderr, which the Service appends to its log beside the 503 line.
          onError: (error) => {
            console.error('The refresh passes read failed:', error);
          },
          url: new URL(request.url),
        }),
    },
  },
});
