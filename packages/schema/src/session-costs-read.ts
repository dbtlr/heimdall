import { z } from 'zod';

import { FleetHealthReadSchema } from './fleet-health-read.ts';

const TIME = FleetHealthReadSchema.shape.now;
const COUNT = z.int().nonnegative();
const RANGE = z.enum(['today', '7d', '30d']);
const BY = z.enum(['project', 'system', 'model', 'harness']);
const SORT = z.enum(['cost', 'started', 'duration', 'requests']);
const PAGE = z.int().positive();
const KEY = z.string().min(1).nullable();
export const SESSION_COSTS_MAX_MODELS = 10;
export const SESSION_COSTS_MAX_ROWS = 50;

export const SessionCostsQuerySchema = z.strictObject({
  by: BY.optional().describe('Breakdown dimension, by default project.'),
  page: PAGE.optional().describe('Page of 25 Sessions, starting at 1.'),
  project: z.string().min(1).optional().describe('Exact project name as shown on Agents.'),
  range: RANGE.optional().describe(
    'Today from local midnight, or the trailing 7 or 30 days. Defaults to today.',
  ),
  sort: SORT.optional().describe(
    'Descending order after running Sessions come first. Defaults to cost.',
  ),
  system: z
    .string()
    .min(1)
    .optional()
    .describe('Exact System name recorded with the Session, paired or not.'),
  timeZone: z
    .string()
    .min(1)
    .optional()
    .describe('IANA time zone for today and chart buckets. Defaults to UTC.'),
});

const amounts = {
  pricedCostUsd: z.number(),
  unpricedRequests: COUNT,
};
const totals = {
  ...amounts,
  costUsd: z
    .number()
    .nullable()
    .describe('Null if any requests are unpriced. In that case pricedCostUsd is a lower bound.'),
  requests: COUNT,
};
const row = z.strictObject({ ...totals, key: KEY });
const session = z.strictObject({
  ...totals,
  firstRequestAt: TIME,
  harness: z.string(),
  lastRequestAt: TIME,
  models: z.array(KEY).max(SESSION_COSTS_MAX_MODELS),
  project: KEY,
  running: z.boolean(),
  sessionId: z.string(),
  source: z.string(),
  system: z.string(),
  topModel: KEY,
});

export const SessionCostsReadSchema = z.strictObject({
  breakdown: z.strictObject({
    by: BY,
    rows: z.array(row).max(SESSION_COSTS_MAX_ROWS),
  }),
  buckets: z.array(z.strictObject({ ...amounts, from: TIME, to: TIME })),
  now: TIME,
  omitted: z.strictObject({ models: COUNT, rows: COUNT, sessions: COUNT }),
  page: PAGE,
  pages: PAGE,
  period: z.strictObject({ from: TIME, range: RANGE, timeZone: z.string(), to: TIME }),
  sessions: z.array(session).max(25),
  sort: SORT,
  totals: z.strictObject({ ...totals, sessions: COUNT, systems: COUNT }),
});
export type SessionCostsQuery = z.infer<typeof SessionCostsQuerySchema>;
export type SessionCostsRead = z.infer<typeof SessionCostsReadSchema>;
