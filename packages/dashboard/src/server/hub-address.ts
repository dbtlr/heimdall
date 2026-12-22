import { hubConfigPath } from './database-url.ts';

type Env = Record<string, string | undefined>;

// Where the dashboard sends changes, or why it knows of nowhere. A reason
// names a setting and never its value.
export type HubAddress = { kind: 'found'; url: URL } | { kind: 'none'; reason: string };

const none = (reason: string): HubAddress => ({ kind: 'none', reason });

const SET_URL = 'Set HEIMDALL_HUB_URL to the Hub’s address.';

// `text` as an http or https address with nothing but a path, or undefined.
const plainAddress = (text: string): URL | undefined => {
  if (!URL.canParse(text)) {
    return undefined;
  }
  const url = new URL(text);
  const bare =
    /^https?:$/u.test(url.protocol) &&
    [url.username, url.password, url.search, url.hash].every((part) => part === '');
  return bare ? url : undefined;
};

// The loopback address a Hub listening on every interface answers at.
const LOOPBACK = new Map([
  ['0.0.0.0', '127.0.0.1'],
  ['::', '::1'],
]);

const listeningAddress = ({ host, port }: { host?: unknown; port?: unknown }): HubAddress => {
  const at = host ?? '127.0.0.1';
  if (typeof at !== 'string' || at === '') {
    return none(`The Hub’s host in hub.toml is not an address. ${SET_URL}`);
  }
  const number = Number(port ?? 8080);
  if (!Number.isInteger(number) || number < 1 || number > 65_535) {
    return none(`The Hub’s port in hub.toml does not name one port. ${SET_URL}`);
  }
  const reached = LOOPBACK.get(at) ?? at;
  const url = plainAddress(
    `http://${reached.includes(':') ? `[${reached}]` : reached}:${String(number)}`,
  );
  return url === undefined || url.pathname !== '/'
    ? none(`The Hub’s host in hub.toml is not an address. ${SET_URL}`)
    : { kind: 'found', url };
};

// The Hub's address for changes: HEIMDALL_HUB_URL when set, else the `host`
// and `port` of the home hub.toml. With HEIMDALL_DATABASE_URL set and no
// address, that file can describe another Hub than the one whose data the
// dashboard shows, so there is none.
export const findHub = async (env: Env): Promise<HubAddress> => {
  if (env.HEIMDALL_HUB_URL) {
    const url = plainAddress(env.HEIMDALL_HUB_URL);
    return url === undefined
      ? none(
          'HEIMDALL_HUB_URL is not an http or https address without a user name, password, query, or fragment.',
        )
      : { kind: 'found', url };
  }
  if (env.HEIMDALL_DATABASE_URL) {
    return none(`HEIMDALL_DATABASE_URL is set without the Hub’s address. ${SET_URL}`);
  }
  const file = Bun.file(hubConfigPath(env));
  if (!(await file.exists())) {
    return listeningAddress({});
  }
  let config: object;
  try {
    config = Bun.TOML.parse(await file.text());
  } catch {
    // The parser's message can quote the file, which holds the database password.
    return none(`The dashboard cannot read hub.toml. ${SET_URL}`);
  }
  return listeningAddress(config);
};

// `findHub`, remembered once found. While there is no address it looks again on
// each call, and `warn` hears each reason once.
export const hubFinder = (env: Env, warn: (reason: string) => void) => {
  let found: URL | undefined;
  let warned: string | undefined;
  return async (): Promise<URL | undefined> => {
    if (found !== undefined) {
      return found;
    }
    const address = await findHub(env);
    if (address.kind === 'found') {
      found = address.url;
    } else if (address.reason !== warned) {
      warned = address.reason;
      warn(address.reason);
    }
    return found;
  };
};
