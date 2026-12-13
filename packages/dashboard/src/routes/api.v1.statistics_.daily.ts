import { createFileRoute } from '@tanstack/react-router';

import { database } from '../server/database.ts';
import { onlyGet } from '../server/only-get.ts';
import { statisticsDailyAnswer } from '../server/statistics.ts';

// The scale statistics' stored daily readings, a page at a time (ADR-0026).
export const Route = createFileRoute('/api/v1/statistics_/daily')({
  server: {
    handlers: {
      ANY: onlyGet,
      GET: ({ request }) =>
        statisticsDailyAnswer({
          database,
          // To stderr, which the Service appends to its log beside the 503 line.
          onError: (error) => {
            console.error('The daily statistics read failed:', error);
          },
          url: new URL(request.url),
        }),
    },
  },
});
