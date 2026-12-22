const webOrigin = (text: string | null): URL | undefined => {
  if (text === null || !URL.canParse(text)) {
    return undefined;
  }
  const url = new URL(text);
  return /^https?:$/u.test(url.protocol) && url.origin === text ? url : undefined;
};

// The origin of the dashboard page that sent `request`, or undefined when
// nothing shows it came from one. A browser sets all three headers itself and
// no page can change them. `Sec-Fetch-Site` decides when it is there, since a
// proxy can rewrite `Host`. A browser leaves it out over plain HTTP, where
// `Origin` must then name the host asked for. No forwarded header is read.
export const ownOrigin = (request: Request): URL | undefined => {
  const origin = webOrigin(request.headers.get('origin'));
  if (origin === undefined) {
    return undefined;
  }
  const site = request.headers.get('sec-fetch-site');
  if (site !== null) {
    return site === 'same-origin' ? origin : undefined;
  }
  // Parsed under the origin's scheme, so a default port written out still matches.
  const host = `${origin.protocol}//${request.headers.get('host') ?? ''}`;
  return URL.canParse(host) && new URL(host).host === origin.host ? origin : undefined;
};
