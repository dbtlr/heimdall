import {
  CollectorUsageQuerySchema,
  CollectorUsageReadSchema,
  CollectorsQuerySchema,
  CollectorsReadSchema,
  FleetHealthQuerySchema,
  FleetHealthReadSchema,
  HubRefreshPassesQuerySchema,
  HubSettingsQuerySchema,
  HubSettingsReadSchema,
  HubRefreshPassesReadSchema,
  HubStatisticsDailyQuerySchema,
  HubStatisticsDailyReadSchema,
  HubStatisticsQuerySchema,
  HubStatisticsReadSchema,
  SessionCostsQuerySchema,
  SessionCostsReadSchema,
  SystemJobsQuerySchema,
  SystemJobsReadSchema,
  SystemServicesQuerySchema,
  SystemServicesReadSchema,
  SystemVitalsQuerySchema,
  SystemVitalsReadSchema,
} from '@heimdall/schema';
import {
  createMcpHandler,
  isLegacyRequest,
  McpServer,
  WebStandardStreamableHTTPServerTransport,
} from '@modelcontextprotocol/server';
import type { CallToolResult } from '@modelcontextprotocol/server';
import type { SQL } from 'bun';

import { DASHBOARD_VERSION } from '../version.ts';
import { readCollectorsAnswer } from './collectors-answer.ts';
import { readFleetHealth } from './fleet-health.ts';
import { field } from './hub-rows.ts';
import { readHubSettings } from './hub-settings.ts';
import { UNAVAILABLE } from './read-answer.ts';
import { readSessionCosts } from './session-costs.ts';
import { readHubRefreshPasses, readHubStatistics, readHubStatisticsDaily } from './statistics.ts';
import {
  readCollectorUsage,
  readSystemJobs,
  readSystemServices,
  readSystemVitals,
} from './system-read.ts';

// The dashboard's MCP server: read-only tools over stateless
// Streamable HTTP, each answering from the read a page uses.

const FLEET_HEALTH_DESCRIPTION = [
  'Which Systems of the fleet need attention, and when the Hub last heard from each.',
  'For every System: its status, Last seen, the time of its newest Vitals, a count of its open',
  'Conditions at each level, and each open Condition with the level and reason the Hub set and how',
  'fresh the evidence behind it is. A System the Hub has never heard from reads never_seen, not up.',
  'Read-only. An answer holds at most 100 Systems and 200 Conditions and counts what it omitted;',
  'pass system to narrow the answer to one System, where the same caps apply.',
].join(' ');

const COLLECTORS_DESCRIPTION = [
  "Each System's pairing and Collector, and the Pairing codes waiting.",
  'Per System: its state, when it paired, its first accepted Report (unknown for a pairing older',
  'than the recording), its last accepted Report and Last seen, which a rejected Report or a transcript',
  'upload also moves, Collector version and platform, clock offset, transcripts waiting, the Hub’s',
  'Stale System and Reports rejected Conditions, and whether sleep is inferred. A code is named by its',
  'System and expiry, never its value. Read-only. At most 100 Systems and 100 codes, counting what was',
  'omitted; pass system to narrow, where the same caps apply.',
].join(' ');

// A tool result that refuses or fails, in one sentence.
const refusal = (text: string): CallToolResult => ({
  content: [{ text, type: 'text' }],
  isError: true,
});

type McpInput = {
  database: () => Promise<SQL>;
  now: () => number;
  // Told of a read that failed, before the tool answers that it cannot, and of
  // a request the transport of the 2026-07-28 revision rejected.
  onError: (error: unknown) => void;
};

const server = ({ database, now, onError }: McpInput) => {
  const mcp = new McpServer(
    { name: 'heimdall', version: DASHBOARD_VERSION },
    { capabilities: { tools: { listChanged: false } } },
  );
  const annotations = {
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
    readOnlyHint: true,
  };
  const answer = async <Query extends object>(
    query: Query,
    read: (
      sql: SQL,
      input: { query: Query; now: number },
    ) => Promise<Record<string, unknown> | string | undefined>,
  ): Promise<CallToolResult> => {
    try {
      const result = await read(await database(), { now: now(), query });
      if (result === undefined) {
        return refusal(`The Hub holds no System named ${JSON.stringify(field(query, 'system'))}.`);
      }
      if (typeof result === 'string') {
        return refusal(result);
      }
      return {
        content: [{ text: JSON.stringify(result), type: 'text' }],
        structuredContent: result,
      };
    } catch (error) {
      onError(error);
      return refusal(UNAVAILABLE);
    }
  };
  mcp.registerTool(
    'fleet_health',
    {
      annotations,
      description: FLEET_HEALTH_DESCRIPTION,
      inputSchema: FleetHealthQuerySchema,
      outputSchema: FleetHealthReadSchema,
      title: 'Fleet health',
    },
    (query) => answer(query, readFleetHealth),
  );
  mcp.registerTool(
    'collectors',
    {
      annotations,
      description: COLLECTORS_DESCRIPTION,
      inputSchema: CollectorsQuerySchema,
      outputSchema: CollectorsReadSchema,
      title: 'Collectors',
    },
    (query) => answer(query, readCollectorsAnswer),
  );
  mcp.registerTool(
    'collector_usage',
    {
      annotations,
      description:
        "The Collector's own process on one System, not the whole System: CPU in percent of all its cores and resident memory in bytes, each bucket's average over its samples and highest sample, with gaps where the Hub has no Report, and the latest sample. Up to 181 points and 90 gaps. Shorten range to see narrower buckets.",
      inputSchema: CollectorUsageQuerySchema,
      outputSchema: CollectorUsageReadSchema,
      title: 'Collector usage',
    },
    (query) => answer(query, readCollectorUsage),
  );
  mcp.registerTool(
    'system_vitals',
    {
      annotations,
      description:
        'CPU, memory and load averages, sample counts and gaps for one System. Up to 181 points. Shorten range to see peaks. The latest sample is independent of the window and lists up to 64 disks.',
      inputSchema: SystemVitalsQuerySchema,
      outputSchema: SystemVitalsReadSchema,
      title: 'System Vitals',
    },
    (query) => answer(query, readSystemVitals),
  );
  mcp.registerTool(
    'system_services',
    {
      annotations,
      description:
        'Current Service status, latest checks and open down and restart Conditions on one System. A restart alone does not mean down. Up to 200 Services and 200 newest stops. Narrow by service or range.',
      inputSchema: SystemServicesQuerySchema,
      outputSchema: SystemServicesReadSchema,
      title: 'System Services',
    },
    (query) => answer(query, readSystemServices),
  );
  mcp.registerTool(
    'system_jobs',
    {
      annotations,
      description:
        'Recorded jobs on one System, their state, next scheduled time, latest runs and missed times. Up to 200 jobs and 14 runs per job. Narrow by job. A null history means earlier runs are unknown.',
      inputSchema: SystemJobsQuerySchema,
      outputSchema: SystemJobsReadSchema,
      title: 'System jobs',
    },
    (query) => answer(query, readSystemJobs),
  );
  mcp.registerTool(
    'hub_statistics',
    {
      annotations,
      description:
        "Doctor's latest readings for all 13 Hub statistics, including quality, levels and pending collection. A missing reading is null. These levels describe capacity, separate from System health.",
      inputSchema: HubStatisticsQuerySchema,
      outputSchema: HubStatisticsReadSchema,
      title: 'Hub statistics',
    },
    (query) => answer(query, readHubStatistics),
  );
  mcp.registerTool(
    'hub_statistics_daily',
    {
      annotations,
      description:
        'Up to 100 daily Doctor readings and 100 gaps. Use inclusive UTC days (YYYY-MM-DD) and statistic to narrow gaps. Pass next as after to continue readings. Every page covers the same gap range.',
      inputSchema: HubStatisticsDailyQuerySchema,
      outputSchema: HubStatisticsDailyReadSchema,
      title: 'Daily Hub statistics',
    },
    (query) => answer(query, readHubStatisticsDaily),
  );
  mcp.registerTool(
    'hub_refresh_passes',
    {
      annotations,
      description:
        'Read up to 200 Hub refresh passes in execution order. Pass next as after to continue. Outcomes, Hub runs and skipped ordinals cover the whole window; a skipped ordinal has no stored pass. Only the last 14 days are retained.',
      inputSchema: HubRefreshPassesQuerySchema,
      outputSchema: HubRefreshPassesReadSchema,
      title: 'Hub refresh passes',
    },
    (query) => answer(query, readHubRefreshPasses),
  );
  mcp.registerTool(
    'hub_settings',
    {
      annotations,
      description:
        'What the running Hub applied when it started and where each value came from: builtin, file (hub.toml), flag, environment or unknown. Delivery state, Condition limits from built-in to fleet default to each System that sets its own (up to 100, omitted counted), timer passes, retention and storage. Never database URLs, topics, tokens or paths.',
      inputSchema: HubSettingsQuerySchema,
      outputSchema: HubSettingsReadSchema,
      title: 'Hub settings',
    },
    (query) => answer(query, readHubSettings),
  );
  mcp.registerTool(
    'session_costs',
    {
      annotations,
      description:
        'Agents list-price estimates in USD, including subagents. A null costUsd means pricedCostUsd is a lower bound. Period totals and chart cover every matching Session. Up to 50 breakdown rows and 25 Sessions per page, each with up to 10 models.',
      inputSchema: SessionCostsQuerySchema,
      outputSchema: SessionCostsReadSchema,
      title: 'Session list-price costs',
    },
    (query) => answer(query, readSessionCosts),
  );
  return mcp;
};

// One request of a client on a protocol revision from 2025, answered with one
// JSON body by a server and transport of its own. The SDK's own stateless
// serving of those revisions answers over an event stream instead.
const answerLegacy = async (input: McpInput, request: Request): Promise<Response> => {
  const mcp = server(input);
  const transport = new WebStandardStreamableHTTPServerTransport({
    enableJsonResponse: true,
    sessionIdGenerator: undefined,
  });
  await mcp.connect(transport);
  try {
    return await transport.handleRequest(request);
  } finally {
    await mcp.close();
  }
};

// The answer to a request to listen for changes. The server sends no
// notification, and the SDK would answer the request with an event stream.
const refuseListening = (id: unknown): Response =>
  Response.json({
    error: { code: -32_601, message: 'This server sends no notifications to listen for.' },
    id: typeof id === 'string' || typeof id === 'number' ? id : null,
    jsonrpc: '2.0',
  });

// The handler `/mcp` answers with. Each request gets a server of its own, so
// nothing is kept between requests, and only POST carries a message.
export const mcpHandler = (input: McpInput): { fetch: (request: Request) => Promise<Response> } => {
  const current = createMcpHandler(() => server(input), {
    legacy: 'reject',
    onerror: input.onError,
  });
  return {
    fetch: async (request) => {
      if (request.method !== 'POST') {
        return new Response('Only POST is answered here.', {
          headers: { allow: 'POST', 'content-type': 'text/plain; charset=utf-8' },
          status: 405,
        });
      }
      const message: unknown = await request
        .clone()
        .json()
        .catch(() => undefined);
      if (field(message, 'method') === 'subscriptions/listen') {
        return refuseListening(field(message, 'id'));
      }
      return (await isLegacyRequest(request))
        ? answerLegacy(input, request)
        : current.fetch(request);
    },
  };
};
