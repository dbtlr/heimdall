import { createFileRoute } from '@tanstack/react-router';

import { database } from '../server/database.ts';
import { mcpHandler } from '../server/mcp.ts';

const handler = mcpHandler({
  database,
  now: Date.now,
  // To stderr, which the Service appends to its log.
  onError: (error) => {
    console.error('The MCP server failed:', error);
  },
});

// The dashboard's MCP server (ADR-0027): Streamable HTTP, stateless, so POST
// carries every message and the handler answers GET and DELETE with 405.
export const Route = createFileRoute('/mcp')({
  server: {
    handlers: {
      ANY: ({ request }) => handler.fetch(request),
    },
  },
});
