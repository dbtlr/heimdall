import { Link, useLocation, useNavigate } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';

import { ACCESS_SECTIONS, changeWords, cursorText, unsavedDraft } from '../lib/access.ts';
import type { AccessSection, GrantDraft } from '../lib/access.ts';
import { controlState, HUB_UNREACHABLE } from '../lib/operator.ts';
import { useIsHere } from '../lib/use-is-here.ts';
import { cn } from '../lib/utils.ts';
import { isDesktopWide } from '../lib/viewport.ts';
import type {
  AccessChange,
  AccessClient,
  AccessDevice,
  AccessRead,
} from '../server/access-types.ts';
import { AccessCard, firstShown, useRowTask } from './access-card.tsx';
import {
  AddClient,
  ClientPage,
  ClientsCard,
  EditGrants,
  ReplaceToken,
  RevokeClient,
  TokenDialog,
} from './access-clients.tsx';
import type { ClientCommands, ClientToken, Granting } from './access-clients.tsx';
import { DevicePage, DevicesCard, RenameDevice, RevokeDevice } from './access-devices.tsx';
import type { DeviceCommands, Revoking } from './access-devices.tsx';
import { DateTime } from './date-time.tsx';
import { useOperator } from './operator.tsx';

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

// The grants changed but not saved, by client, while the page is open.
const useGrantDrafts = (clients: readonly AccessClient[]) => {
  const [drafts, setDrafts] = useState<Readonly<Record<string, GrantDraft>>>({});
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
  return { drafts, setDraft };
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
  // The title of a device's or a client's own page on a phone.
  const title = useRef<HTMLHeadingElement>(null);
  const isOverview = view.kind === 'overview';
  const listed = read?.clients ?? NO_CLIENTS;
  const first = useFirstClient(listed);
  const selected = view.kind === 'client' ? view.id : first;
  const { drafts, setDraft } = useGrantDrafts(listed);
  const [token, setToken] = useState<ClientToken>();
  const tokenOpener = useRef<HTMLButtonElement>(null);
  const renaming = useRowTask<AccessDevice>();
  const revokingDevice = useRowTask<Revoking>();
  const adding = useRowTask<null>();
  const granting = useRowTask<Granting>();
  const replacing = useRowTask<AccessClient>();
  const revokingClient = useRowTask<AccessClient>();
  const isHere = useIsHere();
  const isClientOpened = useRef(view.kind === 'client');
  useEffect(() => {
    if (isClientOpened.current && isDesktopWide() === true) {
      document.getElementById('clients')?.scrollIntoView({ block: 'start' });
    }
  }, []);
  // Back to the lists from the page of what was just revoked. A person who has left
  // Access meanwhile stays where they went.
  const toLists = async () => {
    if (isHere()) {
      await navigate({
        replace: true,
        resetScroll: false,
        search: (previous) => previous,
        to: '/access',
      });
    }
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
  // The draft a closed editor left. While one is open, the page goes on saying what it
  // said before.
  const unsaved = (id: string) => {
    if (controlState(access, 'set_client_grants') === 'hidden') {
      return 0;
    }
    return granting.asked.isOpen && granting.subject?.client.id === id
      ? granting.subject.unsaved
      : Object.keys(drafts[id] ?? {}).length;
  };
  const showToken = (next: ClientToken, { asked }: { asked: typeof adding.asked }) => {
    tokenOpener.current = asked.trigger.ref.current;
    setToken(next);
  };
  const deviceCommands: DeviceCommands = { rename: renaming.open, revoke: revokingDevice.open };
  const clientCommands: ClientCommands = {
    changeGrants: (client, button) =>
      granting.open({ client, unsaved: unsaved(client.id) }, button),
    replaceToken: replacing.open,
    revoke: revokingClient.open,
  };
  const deviceHeading = firstShown(devices, title);
  const clientHeading = firstShown(clients, title);
  const granted = granting.subject;
  const editing = listed.find(({ id }) => id === granted?.client.id) ?? granted?.client;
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
          <DevicePage commands={deviceCommands} heading={title} id={view.id} read={read} />
        </div>
      )}
      {view.kind === 'client' && (
        <div className="lg:hidden">
          <ClientPage
            added={token?.client}
            commands={clientCommands}
            heading={title}
            id={view.id}
            read={read}
            unsaved={unsaved}
          />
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
            commands={deviceCommands}
            heading={devices}
            read={read}
            {...(!isOverview && { className: 'max-lg:hidden' })}
          />
          <ClientsCard
            added={token?.client.id}
            commands={clientCommands}
            heading={clients}
            isWanted={view.kind === 'client'}
            onAdd={(button) => adding.open(null, button)}
            read={read}
            selected={selected}
            unsaved={unsaved}
            {...(!isOverview && { className: 'max-lg:hidden' })}
          />
          <ChangesCard
            isLatest={isLatest}
            read={read}
            {...(!isOverview && { className: 'max-lg:hidden' })}
          />
        </div>
      </div>
      <RenameDevice heading={deviceHeading} key={`rename-${renaming.opening}`} task={renaming} />
      <RevokeDevice heading={deviceHeading} onGone={toLists} task={revokingDevice} />
      <AddClient
        key={`add-${adding.opening}`}
        onAdded={(added) => {
          showToken(added, adding);
          if (isHere()) {
            void navigate({
              params: { clientId: added.client.id },
              resetScroll: isDesktopWide() !== true,
              search: (previous) => previous,
              to: '/access/clients/$clientId',
            });
          }
        }}
        returnTo={clientHeading}
        task={adding}
      />
      {editing !== undefined && (
        <EditGrants
          client={editing}
          draft={drafts[editing.id]}
          heading={clientHeading}
          key={`grants-${granting.opening}`}
          onDraft={(draft) => setDraft(editing.id, draft)}
          readGrants={async () => {
            try {
              return (await reread())?.clients.find(({ id }) => id === editing.id)?.grants;
            } catch {
              return undefined;
            }
          }}
          task={granting}
        />
      )}
      <ReplaceToken
        heading={clientHeading}
        onToken={(next) => showToken(next, replacing)}
        task={replacing}
      />
      <RevokeClient heading={clientHeading} onGone={toLists} task={revokingClient} />
      <TokenDialog
        onClose={() => setToken(undefined)}
        returnTo={[firstShown(tokenOpener, clients, title)]}
        token={token}
      />
    </>
  );
}
