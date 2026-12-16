import { NOW } from '@heimdall/hub/testing';
import type { Hub } from '@heimdall/hub/testing';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { SQL } from 'bun';

import { mcpHandler } from './mcp.ts';

// An MCP client connected over loopback to `answer`, as a client reaches the
// dashboard.
export const connectThrough = async (answer: (request: Request) => Promise<Response>) => {
  const server = Bun.serve({ fetch: answer, hostname: '127.0.0.1', port: 0 });
  const url = new URL('/mcp', server.url);
  const client = new Client({ name: 'heimdall-test', version: '0.0.0' });
  await client.connect(new StreamableHTTPClientTransport(url));
  return {
    client,
    url,
    [Symbol.asyncDispose]: async () => {
      await client.close();
      await server.stop(true);
    },
  };
};

// A client of the dashboard's MCP handler reading `database` at `NOW`.
// `errors` holds what the handler reported.
export const connect = async (database: () => Promise<SQL>) => {
  const errors: unknown[] = [];
  const handler = mcpHandler({ database, now: () => NOW, onError: (error) => errors.push(error) });
  const connected = await connectThrough((request) => handler.fetch(request));
  return {
    client: connected.client,
    errors,
    url: connected.url,
    [Symbol.asyncDispose]: () => connected[Symbol.asyncDispose](),
  };
};

export const connectTo = (h: Hub) => connect(() => Promise.resolve(h.db.sql));

export const textOf = (result: Awaited<ReturnType<Client['callTool']>>) =>
  result.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
