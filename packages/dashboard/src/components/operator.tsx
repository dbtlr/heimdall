import { ScriptOnce, useRouter } from '@tanstack/react-router';
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';
import type { ReactNode } from 'react';

import {
  controlState,
  HUB_UNREACHABLE,
  OPERATIONS_KEY,
  operationsScript,
  operatorSession,
} from '../lib/operator.ts';
import type { Access, OperatorSession } from '../lib/operator.ts';
import { browser } from './auto-refresh.tsx';

// Storage can be denied, as in a private window: the hint is then lost, and an
// approved page waits for the Hub's answer to show its controls.
const memory = {
  read: (): readonly string[] => {
    try {
      return (localStorage.getItem(OPERATIONS_KEY) ?? '').split(' ').filter((name) => name !== '');
    } catch {
      return [];
    }
  },
  write: (operations: readonly string[]) => {
    try {
      if (operations.length > 0) {
        localStorage.setItem(OPERATIONS_KEY, operations.join(' '));
      } else {
        localStorage.removeItem(OPERATIONS_KEY);
      }
    } catch {
      // Nothing to keep it in.
    }
  },
};

const ASKING: Access = { kind: 'asking' };

type Operator = Pick<OperatorSession, 'read' | 'send'> & { access: Access };

const OperatorContext = createContext<Operator>({
  access: { kind: 'reader', revoked: false },
  read: () => Promise.resolve(undefined),
  send: () => Promise.reject(new Error('Render an OperatorProvider above this.')),
});

// Who this browser is to the Hub, `read` for what the Hub works out itself, and `send`,
// which asks for a change. The whole page shares them.
export const useOperator = (): Operator => useContext(OperatorContext);

// The inline script that shows the controls this browser could use last before
// the body paints. It removes itself, so hydration never sees it.
export function OperatorScript() {
  return <ScriptOnce>{operationsScript}</ScriptOnce>;
}

// How often a visible page asks again while the Hub does not answer.
const RETRY_EVERY_MS = 30_000;

// Asks the Hub once for each page load who this browser is, and again after a
// change. A test passes its own `session`.
export function OperatorProvider({
  children,
  session: given,
}: {
  children: ReactNode;
  session?: OperatorSession;
}) {
  const router = useRouter();
  const [session] = useState(
    () =>
      given ??
      operatorSession({
        fetch: (path, init) => fetch(path, init),
        memory,
        reread: () => {
          void router.invalidate();
        },
      }),
  );
  const access = useSyncExternalStore(session.subscribe, session.access, () => ASKING);
  useEffect(() => {
    void session.ask();
  }, [session]);
  const isUnreachable = access.kind === 'unreachable';
  useEffect(
    () =>
      isUnreachable
        ? browser.repeat(() => {
            if (!browser.isHidden()) {
              void session.ask();
            }
          }, RETRY_EVERY_MS)
        : undefined,
    [isUnreachable, session],
  );
  const operator = useMemo(
    () => ({ access, read: session.read, send: session.send }),
    [access, session],
  );
  return <OperatorContext value={operator}>{children}</OperatorContext>;
}

// A control that starts `operation`, shown only to a browser that can use it.
// It takes no space otherwise. Until the Hub answers, the page's style sheets
// hide it from a reader and show it where this browser could use it last, so
// neither page moves when the answer comes. `children` gets the sentence that
// says why the control is disabled while the Hub cannot be reached, or
// undefined. Wrap what opens a task, never a code or a token.
export function OperatorControl({
  children,
  operation,
}: {
  children: (blocked: string | undefined) => ReactNode;
  operation: string;
}) {
  const state = controlState(useOperator().access, operation);
  return state === 'hidden' ? null : (
    <div data-operation={operation} data-shown={state === 'remembered' ? undefined : ''}>
      {children(state === 'blocked' ? HUB_UNREACHABLE : undefined)}
    </div>
  );
}
