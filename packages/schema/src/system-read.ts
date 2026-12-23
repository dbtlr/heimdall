import { z } from 'zod';

import { SERVICE_CHECK_KINDS, SERVICE_CHECK_STATES } from './checks-section.ts';
import { FleetHealthReadSchema, FleetHealthSystemSchema } from './fleet-health-read.ts';
import { ServiceStopsReadSchema } from './service-stops-section.ts';

// One System's MCP answers carry the same status as fleet_health.
const TIME = FleetHealthReadSchema.shape.now;
const COUNT = z.int().nonnegative();
const SYSTEM = z.string().min(1).max(253).describe('One System by its exact name, paired or not.');
const header = {
  now: TIME,
  ...FleetHealthSystemSchema.pick({ lastSeenAt: true, sleeps: true, status: true, system: true })
    .shape,
};

export const SYSTEM_RANGES = ['6h', '12h', '24h', '7d', '30d', '1y'] as const;
const RANGE = z.enum(SYSTEM_RANGES);
const windowFields = { from: TIME, range: RANGE, to: TIME };

export const SYSTEM_MAX_DISKS = 64;
export const SystemVitalsQuerySchema = z.strictObject({
  range: RANGE.optional().describe(
    'Window width, by default 12h. A window that ends before now must start within the rollups’ retention window, which hub_settings gives as rollupDays.',
  ),
  system: SYSTEM,
  until: z
    .string()
    .optional()
    .describe(
      'Window end as an ISO 8601 instant with Z or an offset. Defaults to now and cannot go past it.',
    ),
});

const disk = z.strictObject({ mount: z.string(), totalBytes: z.number(), usedBytes: z.number() });
const sample = z.strictObject({
  at: TIME,
  cpuBusyPercent: z.number(),
  disks: z.array(disk).max(SYSTEM_MAX_DISKS),
  load: z.array(z.number()).length(3),
  memoryTotalBytes: z.number(),
  memoryUsedBytes: z.number(),
  uptimeSeconds: z.number(),
});
const point = z.strictObject({
  at: TIME,
  cpuPercent: z.number().nullable(),
  load1: z.number().nullable(),
  memoryPercent: z.number().nullable(),
  samples: COUNT,
});

export const SystemVitalsReadSchema = z.strictObject({
  ...header,
  cpuCores: COUNT.nullable(),
  gaps: z.array(z.strictObject({ from: TIME, to: TIME })).max(90),
  latest: sample.nullable(),
  limits: z.strictObject({
    cpuPercent: z.number().nullable(),
    memoryPercent: z.number().nullable(),
  }),
  omitted: z.strictObject({ disks: COUNT }),
  points: z.array(point).max(181),
  window: z.strictObject({
    ...windowFields,
    bucketMs: z.int().positive(),
    source: z.enum(['samples', 'rollups']),
  }),
});
export type SystemVitalsQuery = z.infer<typeof SystemVitalsQuerySchema>;
export type SystemVitalsRead = z.infer<typeof SystemVitalsReadSchema>;

// The Collector's own process on one System: its CPU in percent of all the
// System's cores and its resident memory, never the whole System's Vitals.
export const COLLECTOR_USAGE_MAX_POINTS = 181;
export const COLLECTOR_USAGE_MAX_GAPS = 90;
export const CollectorUsageQuerySchema = z.strictObject(SystemVitalsQuerySchema.shape);

const spread = z.strictObject({
  average: z.number().describe('Over every sample in the bucket.'),
  highest: z.number().describe('The highest single sample in the bucket.'),
});
const usagePoint = z.strictObject({
  at: TIME,
  cpuPercent: spread,
  rssBytes: spread,
  samples: COUNT,
});
export const CollectorUsageReadSchema = z.strictObject({
  ...header,
  cpuCores: COUNT.nullable(),
  gaps: z.array(z.strictObject({ from: TIME, to: TIME })).max(COLLECTOR_USAGE_MAX_GAPS),
  latest: z.strictObject({ at: TIME, cpuPercent: z.number(), rssBytes: z.number() }).nullable(),
  omitted: z.strictObject({ gaps: COUNT }),
  points: z.array(usagePoint).max(COLLECTOR_USAGE_MAX_POINTS),
  window: z.strictObject({ ...windowFields, bucketMs: z.int().positive() }),
});
export type CollectorUsageQuery = z.infer<typeof CollectorUsageQuerySchema>;
export type CollectorUsageRead = z.infer<typeof CollectorUsageReadSchema>;

const SUBJECT = z.string().min(1).max(256);
const condition = z.strictObject({ id: z.string(), raisedAt: TIME, reason: z.string() });
export const SYSTEM_MAX_SERVICES = 200;
export const SYSTEM_MAX_STOPS = 200;
export const SystemServicesQuerySchema = z.strictObject({
  range: RANGE.optional().describe(
    'Stop history, by default 24h. Ongoing stops are always included.',
  ),
  service: SUBJECT.optional().describe(
    'One Service by exact name, including a Service known only by its stops.',
  ),
  system: SYSTEM,
});

const check = z.strictObject({
  check: z.enum(SERVICE_CHECK_KINDS),
  detail: z.string(),
  since: TIME,
  state: z.enum(SERVICE_CHECK_STATES),
});
const service = z.strictObject({
  checks: z.array(check).max(SERVICE_CHECK_KINDS.length),
  down: condition.nullable(),
  latestStopAt: TIME.nullable(),
  recorded: z.boolean(),
  restarted: condition.nullable(),
  service: z.string(),
  status: z.enum(['down', 'unknown', 'up']),
  stopsInWindow: COUNT,
  supervisor: z.enum(['systemd', 'systemd-user', 'launchd', 'docker', 'none']).nullable(),
  version: z.string().nullable(),
});
const stop = z.strictObject({
  ...ServiceStopsReadSchema.shape.stops.element.omit({ paired: true, sentAt: true, system: true })
    .shape,
  receivedAt: TIME,
  startedAt: TIME.nullable(),
  stoppedAt: TIME,
});
export const SystemServicesReadSchema = z.strictObject({
  ...header,
  checksAt: TIME.nullable(),
  omitted: z.strictObject({ services: COUNT, stops: COUNT }),
  services: z.array(service).max(SYSTEM_MAX_SERVICES),
  stops: z.array(stop).max(SYSTEM_MAX_STOPS),
  window: z.strictObject(windowFields),
});
export type SystemServicesQuery = z.infer<typeof SystemServicesQuerySchema>;
export type SystemServicesRead = z.infer<typeof SystemServicesReadSchema>;

export const SYSTEM_MAX_JOBS = 200;
export const SYSTEM_MAX_RUNS = 14;
export const SystemJobsQuerySchema = z.strictObject({
  job: SUBJECT.optional().describe('One recorded job by exact name.'),
  system: SYSTEM,
});
const run = z.strictObject({
  exitStatus: z.int().min(0).max(255),
  finishedAt: TIME,
  startedAt: TIME,
});
const job = z.strictObject({
  failing: condition.nullable(),
  graceMinutes: COUNT,
  job: z.string(),
  latestRun: run.nullable(),
  missed: z.array(TIME).max(SYSTEM_MAX_RUNS).nullable(),
  nextDueAt: TIME.nullable(),
  omittedRuns: COUNT.nullable(),
  overdue: condition.nullable(),
  runs: z.array(run).max(SYSTEM_MAX_RUNS).nullable(),
  runsKnown: z.boolean(),
  state: z.enum(['failing', 'overdue', 'ok', 'due']),
  stateSince: TIME.nullable(),
  wasDueAt: TIME.nullable(),
});
export const SystemJobsReadSchema = z.strictObject({
  ...header,
  jobs: z.array(job).max(SYSTEM_MAX_JOBS),
  omitted: z.strictObject({ jobs: COUNT }),
  runsAt: TIME.nullable(),
  timeZone: z.string().nullable(),
});
export type SystemJobsQuery = z.infer<typeof SystemJobsQuerySchema>;
export type SystemJobsRead = z.infer<typeof SystemJobsReadSchema>;
