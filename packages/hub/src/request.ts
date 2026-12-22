// RFC 9110 reads the scheme name in any case.
const BEARER = /^Bearer +(?<token>\S+)$/iu;

// The token of a request's bearer credential, or undefined without one.
export const bearerToken = (request: Request): string | undefined =>
  BEARER.exec(request.headers.get('authorization') ?? '')?.groups?.token;

export const parseJson = (body: string): { kind: 'json'; value: unknown } | { kind: 'invalid' } => {
  try {
    return { kind: 'json', value: JSON.parse(body) };
  } catch {
    return { kind: 'invalid' };
  }
};
