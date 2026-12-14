import { FleetHealthQuerySchema, FleetHealthReadSchema } from '@heimdall/schema';
import {
  createMcpHandler,
  isLegacyRequest,
  McpServer,
  WebStandardStreamableHTTPServerTransport,
} from '@modelcontextprotocol/server';
import type { CallToolResult } from '@modelcontextprotocol/server';
import type { SQL } from 'bun';

import { DASHBOARD_VERSION } from '../version.ts';
import { readFleetHealth } from './fleet-health.ts';
import { field } from './hub-rows.ts';
import { UNAVAILABLE } from './read-answer.ts';

// The dashboard's MCP server (ADR-0027): read-only tools over stateless
// Streamable HTTP, each answering from the read a page uses. The spec's MCP
// server section is the contract.

const FLEET_HEALTH_DESCRIPTION = [
  'Which Systems of the fleet need attention, and when the Hub last heard from each.',
  'For every System: its status, Last seen, the time of its newest Vitals, a count of its open',
  'Conditions at each level, and each open Condition with the level and reason the Hub set and how',
  'fresh the evidence behind it is. A System the Hub has never heard from reads never_seen, not up.',
  'Read-only. An answer holds at most 100 Systems and 200 Conditions and counts what it omitted;',
  'pass system to narrow the answer to one System, where the same caps apply.',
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
  mcp.registerTool(
    'fleet_health',
    {
      annotations: {
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: true,
      },
      description: FLEET_HEALTH_DESCRIPTION,
      inputSchema: FleetHealthQuerySchema,
      outputSchema: FleetHealthReadSchema,
      title: 'Fleet health',
    },
    async (query): Promise<CallToolResult> => {
      let answer: Awaited<ReturnType<typeof readFleetHealth>>;
      try {
        answer = await readFleetHealth(await database(), { now: now(), query });
      } catch (error) {
        onError(error);
        return refusal(UNAVAILABLE);
      }
      if (answer === undefined) {
        return refusal(`The Hub holds no System named ${JSON.stringify(query.system)}.`);
      }
      return {
        content: [{ text: JSON.stringify(answer), type: 'text' }],
        structuredContent: answer,
      };
    },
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
