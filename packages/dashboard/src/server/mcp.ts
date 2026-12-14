import { FleetHealthQuerySchema, FleetHealthReadSchema } from '@heimdall/schema';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import type { CallToolResult, McpHttpHandler } from '@modelcontextprotocol/server';
import type { SQL } from 'bun';

import { DASHBOARD_VERSION } from '../version.ts';
import { readFleetHealth } from './fleet-health.ts';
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
  'pass system to read one System in full.',
].join(' ');

// A tool result that refuses or fails, in one sentence.
const refusal = (text: string): CallToolResult => ({
  content: [{ text, type: 'text' }],
  isError: true,
});

type McpInput = {
  database: () => Promise<SQL>;
  now: () => number;
  // Told of a read that failed, before the tool answers that it cannot.
  onError: (error: unknown) => void;
};

const server = ({ database, now, onError }: McpInput) => {
  const mcp = new McpServer({ name: 'heimdall', version: DASHBOARD_VERSION });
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

// The handler `/mcp` answers with. Each request gets a server of its own, so
// nothing is kept between requests.
export const mcpHandler = (input: McpInput): McpHttpHandler =>
  createMcpHandler(() => server(input), { onerror: input.onError });
