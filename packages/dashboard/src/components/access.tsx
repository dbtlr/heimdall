import { Link, useLocation, useNavigate } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';

import { ACCESS_SECTIONS, changeWords, cursorText, unsavedDraft } from '../lib/access.ts';
import type { AccessSection, GrantDraft } from '../lib/access.ts';
import { HUB_UNREACHABLE } from '../lib/operator.ts';
import { useIsHere } from '../lib/use-is-here.ts';
import { cn } from '../lib/utils.ts';
import { isDesktopWide } from '../lib/viewport.ts';
import type { AccessChange, AccessClient, AccessRead } from '../server/access-types.ts';
import { AccessCard } from './access-card.tsx';
import { ClientPage, ClientsCard } from './access-clients.tsx';
import type { ClientsState, ClientToken } from './access-clients.tsx';
import { DevicePage, DevicesCard } from './access-devices.tsx';
import { DateTime } from './date-time.tsx';
import { useOperator } from './operator.tsx';
import type { Outcome } from './patterns/outcome-line.tsx';

// What the address opens. From 1024 px every view is the whole page, with the
// client it names selected. Below, a device or a client opens alone, with a way
// back.
export type AccessView = { id: string; kind: 'client' | 'device' } | { kind: 'overview' };

const BACK = 'mt-1 flex min-h-11 w-fit items-center text-sm text-link lg:hidden';

const LEDE =
  'Anyone on this network can read the dashboard. Changes need an approved device, or a client with a grant for that change.';

// The section the address points at: the one its hash names, which only the
// browser knows, or else `opened`, which holds what the address opens.
const useCurrentSection = (opened: AccessSection): AccessSection => {
  const hash = useLocation({ select: (location) => location.hash });
  const [named, setNamed] = useState<AccessSection>();
  useEffect(() => {
    setNamed(ACCESS_SECTIONS.find(({ key }) => key === hash)?.key);
  }, [hash]);
  return named ?? opened;
};

function SectionNavigation({ opened }: { opened: AccessSection }) {
  const current = useCurrentSection(opened);
  return (
    <nav aria-label="Access sections" className="sticky top-4 self-start max-lg:hidden">
      <ul className="space-y-0.5">
        {ACCESS_SECTIONS.map(({ key, label }) => (
          <li key={key}>
            <Link
              // Every section is on this one page, so its own mark says which.
              activeOptions={{ includeHash: true }}
              aria-current={key === current ? 'page' : undefined}
              className={cn(
                'flex min-h-11 items-center rounded-md border-l-2 border-transparent px-3 text-sm hover:text-link',
                key === current && 'border-link bg-secondary font-semibold text-link',
              )}
              hash={key}
              resetScroll={false}
              search={(previous) => previous}
              to="."
            >
              {label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

function ChangeRow({ change, now }: { change: AccessChange; now: number }) {
  const { by, reason, text } = changeWords(change);
  return (
    <li className="grid min-h-11 grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 border-t px-4 py-2.5 text-[13px] lg:grid-cols-[7rem_minmax(0,2fr)_minmax(0,1fr)]">
      <DateTime
        at={change.lastAt}
        className="text-muted-foreground max-lg:order-2"
        format="dated"
        now={now}
      />
      <span className="min-w-0 wrap-anywhere max-lg:order-1 max-lg:text-sm">
        {text}
        {reason !== undefined && (
          <span className="block text-[13px] text-muted-foreground">{reason}</span>
        )}
      </span>
      <span className="min-w-0 wrap-anywhere text-muted-foreground max-lg:order-3 max-lg:col-span-full">
        {by}
      </span>
    </li>
  );
}

const PAGE_LINK = 'inline-flex min-h-11 items-center text-[13px] text-link';

function ChangePages({ isLatest, read }: { isLatest: boolean; read: AccessRead }) {
  const { next, omitted } = read;
  return (
    <span className="flex flex-wrap gap-x-4">
      {!isLatest && (
        <Link className={PAGE_LINK} hash="changes" resetScroll={false} search={{}} to=".">
          Show latest changes
        </Link>
      )}
      {next !== undefined && (
        <Link
          className={PAGE_LINK}
          hash="changes"
          resetScroll={false}
          search={{ before: cursorText(next) }}
          to="."
        >
          Show earlier changes ({omitted.changes.toLocaleString('en-US')})
        </Link>
      )}
    </span>
  );
}

function ChangesCard({
  className,
  isLatest,
  read,
}: {
  className?: string;
  isLatest: boolean;
  read: AccessRead;
}) {
  const hasPages = !isLatest || read.next !== undefined;
  const pages = <ChangePages isLatest={isLatest} read={read} />;
  return (
    <AccessCard
      aside={<span className="max-lg:hidden">{pages}</span>}
      section="changes"
      {...(className !== undefined && { className })}
    >
      {read.changes.length === 0 ? (
        <p className="border-t px-4 py-3 text-sm text-muted-foreground">
          {isLatest
            ? 'No changes yet. The Hub records each one for a year.'
            : 'No earlier changes. The Hub keeps each one for a year.'}
        </p>
      ) : (
        <ol>
          {read.changes.map((change) => (
            <ChangeRow change={change} key={change.id} now={read.now} />
          ))}
        </ol>
      )}
      {hasPages && <div className="border-t px-4 py-1 lg:hidden">{pages}</div>}
    </AccessCard>
  );
}

const isEmpty = (draft: GrantDraft) => Object.keys(draft).length === 0;

// The tokens shown once and the grants not saved, by client, while the page is
// open.
const useClients = (clients: readonly AccessClient[]) => {
  const [tokens, setTokens] = useState<ClientsState['tokens']>({});
  const [drafts, setDrafts] = useState<ClientsState['drafts']>({});
  const setDraft = (id: string, draft: GrantDraft) => {
    setDrafts(({ [id]: _dropped, ...rest }) => (isEmpty(draft) ? rest : { ...rest, [id]: draft }));
  };
  // What somebody else changed to the same is no longer this browser's to save.
  for (const { grants, id } of clients) {
    const draft = drafts[id] ?? {};
    const left = unsavedDraft(grants, draft);
    if (Object.keys(left).length < Object.keys(draft).length) {
      setDraft(id, left);
    }
  }
  return {
    drafts,
    dropToken: (id: string) => setTokens(({ [id]: _dropped, ...rest }) => rest),
    setDraft,
    showToken: (token: ClientToken) =>
      setTokens((before) => ({ ...before, [token.client.id]: token })),
    tokens,
  };
};

// The client that opens beside the list when the address names none: the first
// one listed, for as long as it is listed, so a newer one never takes the place
// of what the person is reading.
const useFirstClient = (clients: readonly AccessClient[]): string | undefined => {
  const [held, setHeld] = useState<string>();
  const first = clients.some(({ id }) => id === held) ? held : clients[0]?.id;
  if (first !== held) {
    setHeld(first);
  }
  return first;
};

const NO_CLIENTS: readonly AccessClient[] = [];

// Access: who may change what the Hub holds, and what they changed. Everyone
// can read it. The controls show only to a browser that can use them.
export function AccessContent({
  isLatest,
  read,
  reread,
  view,
}: {
  // Whether the newest page of changes is shown.
  isLatest: boolean;
  read: AccessRead | undefined;
  // Reads Access again, for a change that builds on what the Hub holds now.
  reread: () => Promise<AccessRead | undefined>;
  view: AccessView;
}) {
  const navigate = useNavigate();
  const { access } = useOperator();
  const devices = useRef<HTMLHeadingElement>(null);
  const clients = useRef<HTMLHeadingElement>(null);
  const [said, setSaid] = useState<Outcome>();
  const [clientSaid, setClientSaid] = useState<Outcome>();
  const isOverview = view.kind === 'overview';
  const listed = read?.clients ?? NO_CLIENTS;
  const first = useFirstClient(listed);
  const selected = view.kind === 'client' ? view.id : first;
  const { dropToken, showToken, ...kept } = useClients(listed);
  const isHere = useIsHere();
  const isClientOpened = useRef(view.kind === 'client');
  useEffect(() => {
    if (isClientOpened.current && isDesktopWide() === true) {
      document.getElementById('clients')?.scrollIntoView({ block: 'start' });
    }
  }, []);
  // Back to the lists, where `heading`'s section says what came of the change.
  // A person who has left Access meanwhile stays where they went.
  const returnTo = async (heading: RefObject<HTMLElement | null>, say: () => void) => {
    if (isHere()) {
      await navigate({
        replace: true,
        resetScroll: false,
        search: (previous) => previous,
        to: '/access',
      });
      say();
      heading.current?.focus();
    }
  };
  const clientsState: ClientsState = {
    ...kept,
    onRevoked: ({ id }, outcome) => {
      if (outcome.kind === 'done') {
        dropToken(id);
      }
      void returnTo(clients, () => setClientSaid(outcome));
    },
    onToken: showToken,
    onTokenLost: dropToken,
    readGrants: async (id) => {
      try {
        return (await reread())?.clients.find((client) => client.id === id)?.grants;
      } catch {
        return undefined;
      }
    },
  };
  if (read === undefined) {
    return (
      <>
        <Link className={BACK} to="/more">
          ‹ More
        </Link>
        <h1 className="pt-1 text-2xl font-semibold lg:pt-6">Access</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          This Hub is older than approved devices and clients. Upgrade the Hub to use them.
        </p>
      </>
    );
  }
  return (
    <>
      {isOverview ? (
        <Link className={BACK} to="/more">
          ‹ More
        </Link>
      ) : (
        <Link className={BACK} search={(previous) => previous} to="/access">
          ‹ Access
        </Link>
      )}
      {view.kind === 'device' && (
        <div className="lg:hidden">
          <DevicePage
            heading={devices}
            id={view.id}
            onRevoked={(outcome) => {
              void returnTo(devices, () => setSaid(outcome));
            }}
            read={read}
          />
        </div>
      )}
      {view.kind === 'client' && (
        <div className="lg:hidden">
          <ClientPage id={view.id} read={read} state={clientsState} />
        </div>
      )}
      <div className={cn(!isOverview && 'max-lg:hidden')}>
        <h1 className="pt-1 text-2xl font-semibold lg:pt-6">Access</h1>
        <p className="mt-1 mb-5 max-w-[80ch] text-sm text-muted-foreground">{LEDE}</p>
      </div>
      {access.kind === 'unreachable' && access.operations.length > 0 && (
        <p className="mb-4 text-sm max-lg:mt-3" role="status">
          {HUB_UNREACHABLE}
        </p>
      )}
      <div className="grid gap-5 lg:grid-cols-[13rem_minmax(0,1fr)]">
        <SectionNavigation opened={view.kind === 'client' ? 'clients' : 'devices'} />
        <div className="min-w-0 space-y-5">
          <DevicesCard
            heading={devices}
            outcome={said}
            read={read}
            say={setSaid}
            {...(!isOverview && { className: 'max-lg:hidden' })}
          />
          <ClientsCard
            heading={clients}
            isWanted={view.kind === 'client'}
            onAdded={(token) => {
              showToken(token);
              if (isHere()) {
                void navigate({
                  params: { clientId: token.client.id },
                  resetScroll: isDesktopWide() !== true,
                  search: (previous) => previous,
                  to: '/access/clients/$clientId',
                });
              }
            }}
            outcome={clientSaid}
            read={read}
            say={setClientSaid}
            selected={selected}
            state={clientsState}
            {...(!isOverview && { className: 'max-lg:hidden' })}
          />
          <ChangesCard
            isLatest={isLatest}
            read={read}
            {...(!isOverview && { className: 'max-lg:hidden' })}
          />
        </div>
      </div>
    </>
  );
}
