import { once } from 'node:events';

import {
  keepLogRotated,
  listenHostCheck,
  listenOrFail,
  listenPortCheck,
  runtimeLog,
  servicePaths,
} from '@heimdall/service';
import type { RuntimeLog } from '@heimdall/service';
import { Command, escapeControlCharacters } from '@loomcli/core';
import { configInput } from '@loomcli/plugins/config/extension';

// The app Vite built: one handler that renders the pages, answers the server
// functions and API routes, and serves the static assets.
export type BuiltServer = { fetch: (request: Request) => Promise<Response> | Response };

const describeError = (error: unknown) => (error instanceof Error ? error.message : String(error));

const isPage = ({ headers }: Response) =>
  (headers.get('content-type') ?? '').toLowerCase().startsWith('text/html');

// The caching the dashboard's answers need for a page to always load the
// build the server runs. A page answer goes out no-cache, so a browser asks
// again on every load. A failed answer goes out no-store whatever it says, so
// a browser never keeps one: a script chunk a newer build no longer has would
// otherwise stay missing under the year-long caching its path is given. Any
// other answer, or a page that names its own caching, is left as it is.
const cachingFor = (response: Response): string | undefined => {
  if (response.status >= 400) {
    return 'no-store';
  }
  return isPage(response) && !response.headers.has('cache-control') ? 'no-cache' : undefined;
};

// No page of any origin may show the dashboard in a frame. A frame on another
// host of the same domain would hold an approved browser's cookie, and could
// place the dashboard's own controls under a press meant for something else.
const UNFRAMED = "frame-ancestors 'none'";

const withPageHeaders = (response: Response): Response => {
  const caching = cachingFor(response);
  if (caching === undefined && !isPage(response)) {
    return response;
  }
  const headers = new Headers(response.headers);
  if (caching !== undefined) {
    headers.set('cache-control', caching);
  }
  if (isPage(response)) {
    headers.append('content-security-policy', UNFRAMED);
  }
  return new Response(response.body, {
    headers,
    status: response.status,
    statusText: response.statusText,
  });
};

// The built app's handler, with a warning logged for each request it answers
// with a server error, so a failing page leaves a line in the log. The page
// itself shows the cause. A failed health check is left out, as the Hub leaves
// it out, so an outage does not log on every poll. Pages go out no-cache and
// refuse to be framed, and failed answers go out no-store.
const answeringWith =
  (app: BuiltServer, log: RuntimeLog, clean: (message: string) => string) =>
  async (request: Request): Promise<Response> => {
    const response = await app.fetch(request);
    const { pathname } = new URL(request.url);
    if (response.status >= 500 && pathname !== '/api/health') {
      await log.warn(clean(`${request.method} ${pathname} answered ${String(response.status)}.`));
    }
    return withPageHeaders(response);
  };

// `heimdall-dashboard serve`: serves the built app until systemd or a terminal
// stops it. Each setting comes from its flag, then its variable, then
// dashboard.toml. The database URL is not one of them: the app reads the Hub's
// own, from hub.toml, on its first request. Its runtime lines start with their
// time, and it rotates its supervised log before its first line, then about
// once a day. `idleTimeout` (seconds) is how long the server lets a connection
// sit silent; tests shorten it.
export const serveCommand = (loadServer: () => Promise<BuiltServer>, idleTimeout = 60) =>
  new Command('serve', { description: "Serve the dashboard from the Hub's database." })
    .option('host', {
      default: '127.0.0.1',
      description: 'Address to listen on.',
      env: 'HEIMDALL_DASHBOARD_HOST',
      extensions: [configInput({ path: 'host' })],
      type: 'string',
      validate: listenHostCheck,
    })
    .option('port', {
      default: '3000',
      description: 'TCP port to listen on; 0 picks a free one.',
      env: 'HEIMDALL_DASHBOARD_PORT',
      extensions: [configInput({ path: 'port' })],
      type: 'string',
      validate: listenPortCheck,
    })
    .action(async ({ host, options, out, signal, style }) => {
      const clean = (message: string) => style.escape(escapeControlCharacters(message));
      const log = runtimeLog({
        fatal: (line) => out.fatal(line),
        print: (line) => out.print(line),
      });
      const stopRotating = await keepLogRotated({
        onError: (error) => {
          void log.warn(clean(`Could not rotate the log: ${describeError(error)}`));
        },
        path: servicePaths('dashboard', host.home).log,
      });
      try {
        const app = await loadServer().catch((error: unknown) =>
          log.fatal(
            clean(
              `Could not load the built dashboard (${describeError(error)}). If it is missing, build it with bun run --cwd packages/dashboard build.`,
            ),
          ),
        );
        const server = listenOrFail({
          fail: (message) => log.fatal(clean(message)),
          fetch: answeringWith(app, log, clean),
          hostname: options.host,
          // Page queries allow 30 seconds before they time out, then rendering
          // still has to send the response instead of losing the connection.
          idleTimeout,
          port: options.port,
        });
        try {
          await log.info(clean(`Listening on ${server.url.href}.`));
          if (!signal.aborted) {
            await once(signal, 'abort');
          }
        } finally {
          await server.stop();
        }
      } finally {
        await stopRotating();
      }
    });
