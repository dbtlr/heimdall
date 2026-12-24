import { OPERATOR_PATH, OperatorErrorCodeSchema, OperatorSelfSchema } from '@heimdall/schema';
import type { ChangeRecord, OperatorCaller, OperatorErrorCode } from '@heimdall/schema';
import type { z } from 'zod';

// Who this browser is to the Hub, and how it asks for a change. The token
// stays in a cookie no script can read; the Hub alone decides. Nothing here
// logs or stores a request or an answer.

// What the page knows of this browser. `asking` lasts until the first answer.
// A `reader` was never approved, or is `revoked`: it sent a token the Hub no
// longer knows. While the Hub is `unreachable`, `operations` are the ones this
// browser could use last, so it is not taken for a reader. An `unsupported`
// Hub predates changes from the dashboard.
export type Access =
  | { device: OperatorCaller; kind: 'approved'; operations: readonly string[] }
  | { kind: 'asking' }
  | { kind: 'reader'; revoked: boolean }
  | { kind: 'unreachable'; operations: readonly string[] }
  | { kind: 'unsupported' };

// How a control for `operation` stands. `remembered` is known only to this
// browser's storage, so CSS decides until the Hub answers. `blocked` shows the
// control but disables it.
export type ControlState = 'blocked' | 'hidden' | 'remembered' | 'usable';

export const controlState = (access: Access, operation: string): ControlState => {
  switch (access.kind) {
    case 'asking': {
      return 'remembered';
    }
    case 'approved': {
      return access.operations.includes(operation) ? 'usable' : 'hidden';
    }
    case 'unreachable': {
      return access.operations.includes(operation) ? 'blocked' : 'hidden';
    }
    default: {
      return 'hidden';
    }
  }
};

// Beside a control the Hub's absence disables.
export const HUB_UNREACHABLE =
  'The dashboard can’t reach the Hub, so nothing can be changed right now.';

// Where this browser keeps the names of the operations it could use last. They
// are a hint for the first frame and give no authority.
export const OPERATIONS_KEY = 'heimdall:operations';

// Shows the controls this browser could use last, before the body paints, so an
// approved page has its final layout from the first frame. It leaves the markup
// alone, which hydration compares. It refers to nothing outside itself, because
// the early script carries its source text.
export function revealRemembered(key: string): void {
  try {
    const names = (localStorage.getItem(key) ?? '')
      .split(' ')
      .filter((name) => /^[a-z_]+$/.test(name));
    if (names.length > 0) {
      const sheet = new CSSStyleSheet();
      const selector = names.map((name) => `[data-operation="${name}"]`).join(',');
      // oxlint-disable-next-line node/no-sync -- a style sheet's method, not a blocking file call.
      sheet.replaceSync(`${selector}{display:contents}`);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    }
  } catch {
    // Storage or the style sheet is refused: the controls wait for the answer.
  }
}

export const operationsScript = `(${revealRemembered.toString()})(${JSON.stringify(OPERATIONS_KEY)})`;

export type OperatorHost = {
  fetch: (path: string, init: RequestInit) => Promise<Response>;
  // The operations this browser could use last, kept across page loads.
  memory: { read: () => readonly string[]; write: (operations: readonly string[]) => void };
  // Reads the page again after a change that was made, or may have been.
  reread: () => void;
};

export type Change<T> = {
  // What the change answers, such as `SilenceSetSchema`.
  answers: z.ZodType<T>;
  body?: object;
  method: 'DELETE' | 'POST' | 'PUT';
  // Below the operator API's base path, such as `/silences/7`.
  path: string;
};

// What came of a change. `done` is the Hub's answer: its `change` is the record,
// or null when nothing needed to change. A record can itself read `failed` or
// `unknown` for an operation that acts outside the Hub. `refused` changed
// nothing. After `unknown`, it may or may not have been made. Both `error`s are
// sentences to show.
export type Sent<T> =
  | { answer: T; kind: 'done' }
  | {
      code: OperatorErrorCode | 'other';
      details?: Readonly<Record<string, unknown>>;
      error: string;
      kind: 'refused';
      retryAfterS: number | undefined;
    }
  | { error: string; kind: 'unknown' };

const UNKNOWN: Sent<never> = {
  error:
    'The Hub did not answer, so this may or may not have happened. Check what the page shows now before you try again.',
  kind: 'unknown',
};

export const HUB_TOO_OLD = 'This Hub version cannot do that, so nothing changed. Upgrade the Hub.';

// The page's own words where the Hub's sentence speaks to a program.
const WORDS: Partial<Record<OperatorErrorCode, string>> = {
  unauthorized: 'This browser is no longer approved, so nothing changed.',
  unknown_operation: HUB_TOO_OLD,
};

// Longer than the 30 seconds the dashboard waits for the Hub.
const TIMEOUT_MS = 35_000;

type Answer = { body: unknown; response: Response };

const field = (body: unknown, key: string): unknown =>
  typeof body === 'object' && body !== null ? Reflect.get(body, key) : undefined;

// The answer to one request, or undefined when none came back whole.
const answerTo = async (
  host: OperatorHost,
  path: string,
  init: RequestInit,
): Promise<Answer | undefined> => {
  try {
    const response = await host.fetch(`${OPERATOR_PATH}${path}`, {
      ...init,
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return { body: await response.json(), response };
  } catch {
    return undefined;
  }
};

const readAccess = async (host: OperatorHost, remembered: readonly string[]): Promise<Access> => {
  const answer = await answerTo(host, '/self', { method: 'GET' });
  const code = field(answer?.body, 'code');
  if (answer?.response.status === 401 && code === 'unauthorized') {
    return { kind: 'reader', revoked: true };
  }
  if (answer?.response.status === 404 && code === 'unknown_operation') {
    return { kind: 'unsupported' };
  }
  const self = OperatorSelfSchema.safeParse(answer?.body).data;
  if (answer?.response.ok !== true || self === undefined) {
    return { kind: 'unreachable', operations: remembered };
  }
  return self.caller === null
    ? { kind: 'reader', revoked: false }
    : { device: self.caller, kind: 'approved', operations: self.operations };
};

const sentFrom = <T>(answer: Answer | undefined, answers: z.ZodType<T>): Sent<T> => {
  if (answer === undefined) {
    return UNKNOWN;
  }
  const { body, response } = answer;
  if (response.ok) {
    const parsed = answers.safeParse(body);
    return parsed.success ? { answer: parsed.data, kind: 'done' } : UNKNOWN;
  }
  const error = field(body, 'error');
  if (response.status >= 500 || typeof error !== 'string') {
    return UNKNOWN;
  }
  const code = OperatorErrorCodeSchema.safeParse(field(body, 'code')).data ?? 'other';
  const retryAfter = response.headers.get('retry-after');
  const details = Object.fromEntries(
    Object.entries(Object(body)).filter(([key]) => key !== 'code' && key !== 'error'),
  );
  return {
    code,
    ...(Object.keys(details).length > 0 && { details }),
    error: (code === 'other' ? undefined : WORDS[code]) ?? error,
    kind: 'refused',
    retryAfterS: retryAfter === null ? undefined : Number(retryAfter),
  };
};

// One page load's session: it holds the answer every control shares, and sends
// changes.
export const operatorSession = (host: OperatorHost) => {
  let access: Access = { kind: 'asking' };
  let turn = 0;
  const listeners = new Set<() => void>();

  // Asks the Hub who this browser is. The last answer holds until this one
  // comes, and only the newest request's answer counts.
  const ask = async (): Promise<void> => {
    turn += 1;
    const mine = turn;
    const last = 'operations' in access ? access.operations : host.memory.read();
    const next = await readAccess(host, last);
    if (mine !== turn) {
      return;
    }
    access = next;
    if (next.kind !== 'unreachable') {
      host.memory.write(next.kind === 'approved' ? next.operations : []);
    }
    for (const listener of listeners) {
      listener();
    }
  };

  // Sends one change. It has asked who this browser is again before it answers,
  // unless the Hub refused for another reason, so a page never shows a revoked
  // browser as approved, nor a newly approved one as a reader.
  const send = async <T extends { change: ChangeRecord | null }>({
    answers,
    body,
    method,
    path,
  }: Change<T>): Promise<Sent<T>> => {
    const answer = await answerTo(host, path, {
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      method,
    });
    const sent = sentFrom(answer, answers);
    if (sent.kind !== 'refused') {
      host.reread();
    }
    if (
      sent.kind !== 'refused' ||
      sent.code === 'unauthorized' ||
      sent.code === 'unknown_operation'
    ) {
      await ask();
    }
    return sent;
  };

  // Reads what the Hub works out itself, which needs no credential: its answer, or
  // undefined when it gave none.
  const read = async <T>(path: string, answers: z.ZodType<T>): Promise<T | undefined> => {
    const answer = await answerTo(host, path, { method: 'GET' });
    return answer?.response.ok === true ? answers.safeParse(answer.body).data : undefined;
  };

  return {
    access: () => access,
    ask,
    read,
    send,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};

export type OperatorSession = ReturnType<typeof operatorSession>;
