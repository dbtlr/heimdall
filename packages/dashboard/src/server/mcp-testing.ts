import { NOW } from '@heimdall/hub/testing';
import type { Hub } from '@heimdall/hub/testing';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { SQL } from 'bun';

import { hubCaller } from './hub-call.ts';
import { mcpHandler } from './mcp.ts';

// An MCP client connected over loopback to `answer`, as a client reaches the
// dashboard.
export const connectThrough = async (
  answer: (request: Request) => Promise<Response>,
  headers: Record<string, string> = {},
) => {
  const server = Bun.serve({ fetch: answer, hostname: '127.0.0.1', port: 0 });
  const url = new URL('/mcp', server.url);
  const client = new Client({ name: 'heimdall-test', version: '0.0.0' });
  await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }));
  return {
    client,
    url,
    [Symbol.asyncDispose]: async () => {
      await client.close();
      await server.stop(true);
    },
  };
};

// A client of the dashboard's MCP handler reading `database` at `now`.
// `errors` holds what the handler reported. The client sends `headers` with
// every request, and a change goes to `hub`, which is nowhere unless given.
export const connect = async (
  database: () => Promise<SQL>,
  now = NOW,
  {
    headers,
    hub,
    timeoutMs = 5000,
  }: { headers?: Record<string, string>; hub?: URL; timeoutMs?: number } = {},
) => {
  const errors: unknown[] = [];
  const onError = (error: unknown) => errors.push(error);
  const handler = mcpHandler({
    callHub: hubCaller({ hub: () => Promise.resolve(hub), onError, timeoutMs }),
    database,
    now: () => now,
    onError,
  });
  const connected = await connectThrough((request) => handler.fetch(request), headers);
  return {
    client: connected.client,
    errors,
    url: connected.url,
    [Symbol.asyncDispose]: () => connected[Symbol.asyncDispose](),
  };
};

export const connectTo = (h: Hub, now = NOW) => connect(() => Promise.resolve(h.db.sql), now);

export const textOf = (result: Awaited<ReturnType<Client['callTool']>>) =>
  result.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
