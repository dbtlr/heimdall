import {
  CLIENT_GRANTS,
  ClientChangedSchema,
  ClientTokenSchema,
  DELETING_GRANTS,
  RemovedSchema,
} from '@heimdall/schema';
import type { ClientGrant } from '@heimdall/schema';
import { Link } from '@tanstack/react-router';
import { Check, ChevronRight, Minus } from 'lucide-react';
import { useId, useState } from 'react';
import type { ReactNode, RefObject } from 'react';

import {
  draftedGrants,
  grantCount,
  GRANT_WORDS,
  issuerName,
  lastUsedText,
  toggledDraft,
  unsavedDraft,
} from '../lib/access.ts';
import type { GrantDraft } from '../lib/access.ts';
import { controlState } from '../lib/operator.ts';
import { useDesktopWide } from '../lib/use-desktop-wide.ts';
import { useHubChange } from '../lib/use-hub-change.ts';
import { cn } from '../lib/utils.ts';
import type { AccessClient, AccessRead } from '../server/access-types.ts';
import { AccessCard, settleWith } from './access-card.tsx';
import { Since } from './access-devices.tsx';
import { OperatorControl, useOperator } from './operator.tsx';
import { Confirmation, useConfirmation } from './patterns/confirmation.tsx';
import { OutcomeLine, outcomeOf } from './patterns/outcome-line.tsx';
import type { Outcome } from './patterns/outcome-line.tsx';
import { ShownOnce } from './patterns/shown-once.tsx';
import { TextField } from './patterns/text-field.tsx';
import { BUTTON_LOOKS } from './ui/button-look.ts';
import { Checkbox } from './ui/checkbox.tsx';
import { Field, FieldDescription, FieldLabel } from './ui/field.tsx';

// A client's token in the one place it is ever shown, by the client it is for.
export type ClientToken = { client: { id: string; name: string }; value: string };

// What the page keeps of its clients while it is open: the tokens just issued,
// and the grants changed but not saved, by client. `readGrants` asks what the
// Hub holds now, and answers undefined when that cannot be read.
export type ClientsState = {
  drafts: Readonly<Record<string, GrantDraft>>;
  onRevoked: (client: AccessClient, outcome: Outcome) => void;
  onToken: (token: ClientToken) => void;
  // Takes a client's token off the page: it ended, or may have.
  onTokenLost: (id: string) => void;
  readGrants: (id: string) => Promise<readonly ClientGrant[] | undefined>;
  setDraft: (id: string, draft: GrantDraft) => void;
  tokens: Readonly<Record<string, ClientToken>>;
};

type Look = 'card' | 'page';

const NO_DRAFT: GrantDraft = {};

// One grant, to tick or, without `onToggle`, to read. Both take the same space,
// so the row stays where it is when the Hub says which it is.
function GrantRow({
  grant,
  isBlocked,
  isGranted,
  onToggle,
}: {
  grant: ClientGrant;
  isBlocked: boolean;
  isGranted: boolean;
  onToggle: (() => void) | undefined;
}) {
  const { hint, label } = GRANT_WORDS[grant];
  const box = 'mt-px size-[18px] flex-none';
  if (onToggle === undefined) {
    const Mark = isGranted ? Check : Minus;
    return (
      <li className="flex min-h-11 gap-3.5 py-2.5">
        <Mark
          aria-hidden="true"
          className={cn(box, isGranted ? 'text-foreground' : 'text-muted-foreground')}
        />
        <span className="min-w-0">
          <span className="block text-sm">
            {label}
            <span className="sr-only">: {isGranted ? 'allowed' : 'not allowed'}</span>
          </span>
          <span className="block pt-0.5 text-xs text-muted-foreground">{hint}</span>
        </span>
      </li>
    );
  }
  return (
    <li>
      <Field className="relative min-h-11 flex-row gap-3.5 py-2.5">
        <Checkbox
          checked={isGranted}
          className={cn(box, 'relative z-10')}
          disabled={isBlocked}
          onCheckedChange={onToggle}
        />
        <span className="min-w-0">
          <FieldLabel className="block pb-0 text-sm text-foreground after:absolute after:inset-0">
            {label}
          </FieldLabel>
          <FieldDescription className="pt-0.5">{hint}</FieldDescription>
        </span>
      </Field>
    </li>
  );
}

// The grants that only change what the Hub holds, then those that delete history.
const isDeleting = (grant: ClientGrant) => DELETING_GRANTS.some((each) => each === grant);
const GRANT_GROUPS: readonly { grants: readonly ClientGrant[]; note?: string; title: string }[] = [
  {
    grants: CLIENT_GRANTS.filter((grant) => !isDeleting(grant)),
    title: 'Changes this client may make',
  },
  {
    grants: DELETING_GRANTS,
    note: 'Each of these deletes history for good, and nobody is asked first.',
    title: 'History this client may delete',
  },
];

function GrantGroup({
  children,
  look,
  note,
  title,
}: {
  children: ReactNode;
  look: Look;
  note?: string | undefined;
  title: string;
}) {
  const id = useId();
  const isPage = look === 'page';
  return (
    <div>
      <h4 className={cn('font-semibold', isPage ? 'pt-2 text-base' : 'text-sm')} id={id}>
        {title}
      </h4>
      {note !== undefined && (
        <p className="pt-0.5 text-[13px] text-muted-foreground" id={`${id}-note`}>
          {note}
        </p>
      )}
      <ul
        aria-describedby={note === undefined ? undefined : `${id}-note`}
        aria-labelledby={id}
        className={cn('divide-y', isPage && 'mt-2 rounded-xl border px-4 card-surface')}
      >
        {children}
      </ul>
    </div>
  );
}

function TokenPanel({ look, token }: { look: Look; token: ClientToken }) {
  return (
    <ShownOnce
      className="wrap-anywhere"
      copyLabel="Copy token"
      // A second token takes focus as the first did.
      key={token.value}
      kind="token"
      label={`Token for ${token.client.name}`}
      on={look}
      value={token.value}
    >
      Put it in the client’s configuration. If it is lost, replace the token: the old one stops
      working at once.
    </ShownOnce>
  );
}

function ReplaceQuestion({
  asked,
  client,
  state,
}: {
  asked: ReturnType<typeof useConfirmation>;
  client: AccessClient;
  state: ClientsState;
}) {
  const { send } = useOperator();
  return (
    <Confirmation
      asked={asked}
      changes={[
        'The token it uses now stops working at once.',
        'It can change nothing until it has the new token.',
      ]}
      confirm="Replace token"
      onConfirm={async () => {
        const sent = await send({
          answers: ClientTokenSchema,
          body: {},
          method: 'POST',
          path: `/clients/${client.id}/token`,
        });
        if (sent.kind === 'unknown') {
          state.onTokenLost(client.id);
        }
        return sent;
      }}
      onDone={(answer) => state.onToken({ client: answer.client, value: answer.token })}
      stays={['Its name and grants.', 'What it can read, which needs no token.']}
      title={`Replace the token of ${client.name}?`}
    >
      The new token shows once. If it does not appear, replace the token again.
    </Confirmation>
  );
}

// One client: its token while it shows, what it may change, and the rest.
function ClientDetail({
  client,
  look,
  now,
  state,
}: {
  client: AccessClient;
  look: Look;
  now: number;
  state: ClientsState;
}) {
  const { access } = useOperator();
  const change = useHubChange();
  const replace = useConfirmation();
  const revoke = useConfirmation();
  const [isPending, setPending] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>();
  const draft = state.drafts[client.id] ?? NO_DRAFT;
  const unsaved = Object.keys(unsavedDraft(client.grants, draft)).length;
  const token = state.tokens[client.id];
  const grants = controlState(access, 'set_client_grants');
  // A draft shows only in boxes to tick. Everyone else reads what the Hub holds.
  const isDraft = grants === 'usable' || grants === 'blocked';
  const save = async () => {
    if (isPending || unsaved === 0) {
      return;
    }
    setPending(true);
    setOutcome(undefined);
    // The Hub takes the whole list, so the changes go on top of the one it holds
    // now: the page's can miss a grant that another device just removed.
    const held = await state.readGrants(client.id);
    if (held === undefined) {
      setPending(false);
      setOutcome({
        kind: 'failed',
        text: 'The dashboard could not read this client again, so nothing was saved. Try again.',
      });
      return;
    }
    const sent = await change({
      answers: ClientChangedSchema,
      body: { grants: draftedGrants(held, draft) },
      method: 'PUT',
      path: `/clients/${client.id}/grants`,
    });
    setPending(false);
    if (sent.kind === 'done') {
      state.setDraft(client.id, NO_DRAFT);
      setOutcome({ kind: 'done', text: 'Grants saved.' });
    } else {
      setOutcome(outcomeOf(sent));
    }
  };
  const isPage = look === 'page';
  const wide = isPage ? 'w-full' : '';
  // Beside Save in the card. On a phone they stand below what came of it.
  const others = (
    <>
      <OperatorControl operation="replace_client_token">
        {(blocked) => (
          <button
            {...replace.trigger}
            className={BUTTON_LOOKS.quiet}
            disabled={blocked !== undefined}
          >
            Replace token
          </button>
        )}
      </OperatorControl>
      <OperatorControl operation="revoke_client">
        {(blocked) => (
          <button
            {...revoke.trigger}
            className={BUTTON_LOOKS.quiet}
            disabled={blocked !== undefined}
          >
            Revoke client
          </button>
        )}
      </OperatorControl>
    </>
  );
  const count = unsaved === 0 ? undefined : `${grantCount(unsaved)} not saved`;
  return (
    <div className={cn('space-y-3', isPage ? 'pt-3' : 'p-4 pt-3')}>
      {!isPage && (
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <h3 className="min-w-0 text-base font-semibold wrap-anywhere">{client.name}</h3>
          <AddedBy client={client} now={now} />
        </div>
      )}
      {token !== undefined && <TokenPanel look={look} token={token} />}
      {GRANT_GROUPS.map((group) => (
        <GrantGroup key={group.title} look={look} note={group.note} title={group.title}>
          {group.grants.map((grant) => (
            <GrantRow
              grant={grant}
              isBlocked={grants === 'blocked'}
              isGranted={(isDraft ? draft[grant] : undefined) ?? client.grants.includes(grant)}
              key={grant}
              onToggle={
                isDraft
                  ? () => {
                      // What is being saved holds still until its answer.
                      if (!isPending) {
                        setOutcome(undefined);
                        state.setDraft(client.id, toggledDraft(client.grants, draft, grant));
                      }
                    }
                  : undefined
              }
            />
          ))}
        </GrantGroup>
      ))}
      <OperatorControl operation="set_client_grants">
        {(blocked) => (
          <div
            className={cn(
              'flex flex-wrap items-center gap-2',
              isPage ? 'flex-col items-start' : 'border-t pt-3',
            )}
          >
            {isPage && (
              <span className="min-h-5 text-[13px]" role="status">
                {count}
              </span>
            )}
            <button
              aria-disabled={isPending || unsaved === 0 || blocked !== undefined}
              className={cn(BUTTON_LOOKS.primary, wide)}
              onClick={() => {
                if (blocked === undefined) {
                  void save();
                }
              }}
              type="button"
            >
              Save grants
            </button>
            <button
              aria-disabled={isPending || unsaved === 0}
              className={cn(BUTTON_LOOKS.quiet, wide)}
              disabled={blocked !== undefined}
              onClick={() => {
                if (!isPending) {
                  state.setDraft(client.id, NO_DRAFT);
                }
              }}
              type="button"
            >
              Discard
            </button>
            {!isPage && (
              <span className="pl-1 text-[13px]" role="status">
                {count}
              </span>
            )}
            {!isPage && <span className="ml-auto flex gap-2">{others}</span>}
          </div>
        )}
      </OperatorControl>
      <OutcomeLine
        className="not-empty:pt-3"
        keepsFocus
        outcome={isPending ? { kind: 'working', text: 'Saving grants…' } : outcome}
      />
      {isPage && (
        <OperatorControl operation="set_client_grants">
          {() => <div className="mt-3 grid grid-cols-2 gap-2">{others}</div>}
        </OperatorControl>
      )}
      <ReplaceQuestion asked={replace} client={client} state={state} />
      <Confirmation
        asked={revoke}
        confirm="Revoke client"
        onConfirm={async () =>
          settleWith(
            await change({
              answers: RemovedSchema,
              method: 'DELETE',
              path: `/clients/${client.id}`,
            }),
            {
              done: `${client.name} revoked.`,
              lost: `${client.name} may or may not be revoked`,
              say: (said) => state.onRevoked(client, said),
            },
          )
        }
        title={`Revoke ${client.name}?`}
      >
        Its token stops working at once, for good. It can still read. To let it make changes again,
        add it as a new client. What it already changed stays. A Pairing code it issued still works
        until it is used or expires. You can withdraw it under Collectors.
      </Confirmation>
    </div>
  );
}

function AddedBy({ client, now }: { client: AccessClient; now: number }) {
  return (
    <span className="text-xs wrap-anywhere text-muted-foreground">
      Added by {issuerName(client.creator)}, <Since at={client.createdAt} isInline now={now} />
    </span>
  );
}

// Names a new client. Its token shows on the client's own page.
function AddClientForm({
  onAdded,
  onCancel,
}: {
  onAdded: (token: ClientToken) => void;
  onCancel: () => void;
}) {
  const { send } = useOperator();
  const [name, setName] = useState('');
  const [isPending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [outcome, setOutcome] = useState<Outcome>();
  const add = async () => {
    setPending(true);
    setOutcome(undefined);
    // Not `useHubChange`: the token shows even if the page cannot be read again.
    const sent = await send({
      answers: ClientTokenSchema,
      body: { name },
      method: 'POST',
      path: '/clients',
    });
    setPending(false);
    if (sent.kind === 'done') {
      onAdded({ client: sent.answer.client, value: sent.answer.token });
    } else if (sent.kind === 'unknown') {
      setOutcome({
        detail: `If ${name} is in the list, its token is lost. Revoke it, then add it again.`,
        kind: 'unknown',
        text: 'The Hub did not answer, so the client may have been added.',
      });
    } else if (sent.code === 'invalid_name' || sent.code === 'name_taken') {
      setError(sent.error);
    } else {
      setOutcome(outcomeOf(sent));
    }
  };
  return (
    <form
      className="space-y-3 border-t p-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!isPending) {
          void add();
        }
      }}
    >
      <TextField
        autoCapitalize="none"
        autoComplete="off"
        autoFocus
        className="max-w-md"
        error={error}
        hint="Name it after the program, such as deploy-agent. It cannot be renamed."
        label="Client name"
        onChange={(next) => {
          setName(next);
          setError(undefined);
        }}
        required
        value={name}
      />
      <div>
        <div className="flex flex-wrap gap-2 max-sm:flex-col">
          <button aria-disabled={isPending} className={BUTTON_LOOKS.primary} type="submit">
            Add client
          </button>
          <button className={BUTTON_LOOKS.quiet} onClick={onCancel} type="button">
            Cancel
          </button>
        </div>
        <OutcomeLine
          className="not-empty:pt-2"
          outcome={isPending ? { kind: 'working', text: 'Adding the client…' } : outcome}
        />
      </div>
    </form>
  );
}

function ClientRow({
  client,
  isSelected,
  now,
}: {
  client: AccessClient;
  isSelected: boolean;
  now: number;
}) {
  const grants = client.grants.length === 0 ? 'Read only' : grantCount(client.grants.length);
  const used = lastUsedText(client.lastUsedAt, now);
  return (
    <li className="border-t first:border-t-0">
      <Link
        aria-current={isSelected ? 'true' : undefined}
        className={cn(
          'flex min-h-[53px] items-center justify-between gap-3 px-4 py-2 hover:text-link lg:border-l-2 lg:border-transparent lg:pl-3.5',
          isSelected && 'lg:border-select lg:bg-secondary',
        )}
        params={{ clientId: client.id }}
        search={(previous) => previous}
        to="/access/clients/$clientId"
      >
        <span className="min-w-0">
          <span className={cn('block text-sm wrap-anywhere', isSelected && 'lg:font-semibold')}>
            {client.name}
          </span>
          <span className="block text-xs text-muted-foreground">
            <span className="lg:hidden">{used} · </span>
            {grants}
          </span>
        </span>
        <span className="hidden flex-none self-start pt-0.5 text-xs text-muted-foreground lg:block">
          {used}
        </span>
        <ChevronRight
          aria-hidden="true"
          className="size-4 flex-none text-muted-foreground lg:hidden"
        />
      </Link>
    </li>
  );
}

// Every client, with the selected one beside the list from 1024 px. On a phone
// a client opens its own page.
export function ClientsCard({
  className,
  heading,
  isWanted,
  onAdded,
  outcome,
  read,
  say,
  selected,
  state,
}: {
  className?: string;
  heading: RefObject<HTMLHeadingElement | null>;
  // Whether the address names the selected client.
  isWanted: boolean;
  onAdded: (token: ClientToken) => void;
  outcome: Outcome | undefined;
  read: AccessRead;
  say: (outcome: Outcome | undefined) => void;
  selected: string | undefined;
  state: ClientsState;
}) {
  const isWide = useDesktopWide();
  const [isAdding, setAdding] = useState(false);
  const client = read.clients.find(({ id }) => id === selected);
  const more = read.omitted.clients;
  let detail: ReactNode = null;
  if (isWide !== false) {
    if (client !== undefined) {
      detail = (
        <ClientDetail client={client} key={client.id} look="card" now={read.now} state={state} />
      );
    } else if (isWanted) {
      detail = <MissingClient look="card" token={state.tokens[selected ?? '']} />;
    }
  }
  return (
    <AccessCard
      aside={
        <OperatorControl operation="create_client">
          {(blocked) => (
            <button
              aria-expanded={isAdding}
              className={BUTTON_LOOKS.quiet}
              disabled={blocked !== undefined}
              onClick={() => {
                say(undefined);
                setAdding(!isAdding);
              }}
              type="button"
            >
              Add client
            </button>
          )}
        </OperatorControl>
      }
      heading={heading}
      outcome={outcome}
      section="clients"
      {...(className !== undefined && { className })}
    >
      <p className="-mt-1.5 px-4 pb-4 text-sm text-muted-foreground">
        MCP clients and provisioners, each with its own token. A new client can only read until a
        device grants it a change.
      </p>
      {isAdding && (
        <AddClientForm
          onAdded={(token) => {
            setAdding(false);
            onAdded(token);
          }}
          onCancel={() => {
            setAdding(false);
            heading.current?.focus();
          }}
        />
      )}
      {read.clients.length === 0 && detail === null ? (
        <p className="border-t px-4 py-3 text-sm text-muted-foreground">
          No clients yet. Reading needs none.
        </p>
      ) : (
        <div className="border-t lg:grid lg:grid-cols-[300px_minmax(0,1fr)]">
          <div className="lg:border-r">
            <ul>
              {read.clients.map((each) => (
                <ClientRow
                  client={each}
                  isSelected={each.id === selected}
                  key={each.id}
                  now={read.now}
                />
              ))}
            </ul>
            {more > 0 && (
              <p className="border-t px-4 py-3 text-xs text-muted-foreground">
                {String(more)} older {more === 1 ? 'client is' : 'clients are'} not shown. On the
                Hub’s System, <code className="font-mono">heimdall-hub access clients</code> lists
                them all.
              </p>
            )}
          </div>
          <div className="min-w-0 max-lg:hidden">{detail}</div>
        </div>
      )}
    </AccessCard>
  );
}

// An address whose client is not in what the page last read: revoked, or added
// a moment ago with its token still to show.
function MissingClient({ look, token }: { look: Look; token: ClientToken | undefined }) {
  return (
    <div className={cn('space-y-3', look === 'card' && 'p-4')}>
      {token === undefined ? (
        <p className="text-sm text-muted-foreground">
          No client is at this address. It may have been revoked.
        </p>
      ) : (
        <>
          <p className="text-base font-semibold wrap-anywhere">{token.client.name}</p>
          <TokenPanel look={look} token={token} />
        </>
      )}
    </div>
  );
}

// A client's own page on a phone.
export function ClientPage({
  id,
  read,
  state,
}: {
  id: string;
  read: AccessRead;
  state: ClientsState;
}) {
  const isWide = useDesktopWide();
  const client = read.clients.find((each) => each.id === id);
  if (isWide === true) {
    return null;
  }
  if (client === undefined) {
    return (
      <>
        <h1 className="pt-1 pb-1 text-2xl font-semibold">
          {state.tokens[id] === undefined ? 'Client not found' : 'New client'}
        </h1>
        <MissingClient look="page" token={state.tokens[id]} />
      </>
    );
  }
  return (
    <>
      <h1 className="pt-1 text-2xl font-semibold wrap-anywhere">{client.name}</h1>
      <p className="mt-1">
        <AddedBy client={client} now={read.now} />
      </p>
      <p className="text-xs text-muted-foreground">{lastUsedText(client.lastUsedAt, read.now)}.</p>
      <ClientDetail client={client} key={client.id} look="page" now={read.now} state={state} />
    </>
  );
}
