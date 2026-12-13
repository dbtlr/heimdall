import { createFileRoute } from '@tanstack/react-router';

import { database } from '../server/database.ts';
import { onlyGet } from '../server/only-get.ts';
import { statisticsAnswer } from '../server/statistics.ts';

// Each scale statistic's latest reading, for agents (ADR-0026).
export const Route = createFileRoute('/api/v1/statistics')({
  server: {
    handlers: {
      ANY: onlyGet,
      GET: () =>
        statisticsAnswer({
          database,
          now: Date.now(),
          // To stderr, which the Service appends to its log beside the 503 line.
          onError: (error) => {
            console.error('The statistics read failed:', error);
          },
        }),
    },
  },
});
