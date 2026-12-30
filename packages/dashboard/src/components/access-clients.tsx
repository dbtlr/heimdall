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
  draftedEdit,
  grantCount,
  GRANT_WORDS,
  grantsNotice,
  issuerName,
  lastUsedText,
  replacedNote,
  replacingWithdraws,
  revokedNotice,
  revokingWithdraws,
  savingWithdraws,
  toggledDraft,
} from '../lib/access.ts';
import type { GrantDraft } from '../lib/access.ts';
import { controlState, HUB_TOO_OLD, HUB_UNREACHABLE } from '../lib/operator.ts';
import { useDesktopWide } from '../lib/use-desktop-wide.ts';
import { useHubChange } from '../lib/use-hub-change.ts';
import { cn } from '../lib/utils.ts';
import type { AccessClient, AccessRead } from '../server/access-types.ts';
import { AccessCard } from './access-card.tsx';
import type { RowTask } from './access-card.tsx';
import { Since } from './access-devices.tsx';
import { FormFoot } from './form-foot.tsx';
import { OperatorControl, useOperator } from './operator.tsx';
import { Confirmation } from './patterns/confirmation.tsx';
import { EditBar } from './patterns/list-inspector.tsx';
import { notify } from './patterns/notice.tsx';
import { outcomeOf } from './patterns/outcome-line.tsx';
import type { Outcome } from './patterns/outcome-line.tsx';
import { ShownOnce } from './patterns/shown-once.tsx';
import { DraftLabel } from './patterns/source-label.tsx';
import { TaskButtons, TaskDialog } from './patterns/task-dialog.tsx';
import { TextField } from './patterns/text-field.tsx';
import { BUTTON_LOOKS } from './ui/button-look.ts';
import { Checkbox } from './ui/checkbox.tsx';
import { Field, FieldDescription, FieldLabel } from './ui/field.tsx';

// A client's token, by the client it is for. `note` says what else its issue changed.
export type ClientToken = {
  client: { id: string; name: string };
  note?: string | undefined;
  value: string;
};

// What a page can do to a client, each from the button that was pressed.
export type ClientCommands = Record<
  'changeGrants' | 'replaceToken' | 'revoke',
  (client: AccessClient, button: HTMLButtonElement) => void
>;

// A client whose grants are being changed, and how many the page already said were not
// saved.
export type Granting = { client: AccessClient; unsaved: number };

// How many of a client's grants a closed editor left unsaved, by the client's id.
type Unsaved = (id: string) => number;

type Look = 'card' | 'page';

const NO_DRAFT: GrantDraft = {};

const unsavedText = (count: number) => `${grantCount(count)} not saved`;

const BOX = 'mt-px size-[18px] flex-none';

// One grant, to read.
function GrantRow({ grant, isGranted }: { grant: ClientGrant; isGranted: boolean }) {
  const { hint, label } = GRANT_WORDS[grant];
  const Mark = isGranted ? Check : Minus;
  return (
    <li className="flex min-h-11 gap-3.5 py-2.5">
      <Mark
        aria-hidden="true"
        className={cn(BOX, isGranted ? 'text-foreground' : 'text-muted-foreground')}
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

// One grant, to tick. A dashed box is not saved, and says what the Hub holds. `effect`
// says what else saving it changes.
function GrantBox({
  drafted,
  effect,
  grant,
  isDisabled,
  isGranted,
  onToggle,
}: {
  drafted: boolean | undefined;
  effect: string | undefined;
  grant: ClientGrant;
  isDisabled: boolean;
  isGranted: boolean;
  onToggle: () => void;
}) {
  const { hint, label } = GRANT_WORDS[grant];
  return (
    <li>
      <Field className="relative min-h-11 flex-row gap-3.5 py-2.5">
        <Checkbox
          checked={drafted ?? isGranted}
          className={cn(
            BOX,
            'relative z-10',
            drafted !== undefined &&
              'border-dashed border-foreground bg-clip-padding data-checked:border-foreground',
          )}
          disabled={isDisabled}
          onCheckedChange={onToggle}
        />
        <span className="min-w-0">
          <FieldLabel className="block pb-0 text-sm text-foreground after:absolute after:inset-0">
            {label}
          </FieldLabel>
          <FieldDescription className="pt-0.5">
            {hint}
            {drafted !== undefined && ` Active: ${isGranted ? 'allowed' : 'not allowed'}.`}
            {effect !== undefined && ` ${effect}`}
          </FieldDescription>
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

// A client's token in the one place it is ever shown. Closing it drops the token.
export function TokenDialog({
  onClose,
  returnTo,
  token,
}: {
  onClose: () => void;
  returnTo: readonly RefObject<HTMLElement | null>[];
  token: ClientToken | undefined;
}) {
  return (
    <TaskDialog
      foot={
        <TaskButtons>
          <button className={BUTTON_LOOKS.primary} onClick={onClose} type="button">
            Done
          </button>
        </TaskButtons>
      }
      isKept
      isOpen={token !== undefined}
      onClose={onClose}
      returnTo={returnTo}
      title={`Token for ${token?.client.name ?? ''}`}
    >
      {token !== undefined && (
        <>
          <ShownOnce
            className="wrap-anywhere"
            copyLabel="Copy token"
            kind="token"
            label={`Token for ${token.client.name}`}
            value={token.value}
          >
            Put it in the client’s configuration. It works until you replace or revoke it. If it is
            lost, use Replace token to get another.
          </ShownOnce>
          {token.note !== undefined && <p>{token.note}</p>}
        </>
      )}
    </TaskDialog>
  );
}

// Asks before a client's token is replaced. The new one goes to `onToken`.
export function ReplaceToken({
  heading,
  onToken,
  task: { asked, subject: client },
}: {
  heading: RefObject<HTMLElement | null>;
  onToken: (token: ClientToken) => void;
  task: RowTask<AccessClient>;
}) {
  const { send } = useOperator();
  const withdraws = replacingWithdraws(client?.pairingCodes ?? []);
  return (
    <Confirmation
      asked={asked}
      changes={[
        'The token it uses now stops working at once.',
        'It can change nothing until it has the new token.',
        ...(withdraws === undefined ? [] : [withdraws]),
      ]}
      confirm="Replace token"
      // Not `useHubChange`: the token shows even if the page cannot be read again.
      onConfirm={() =>
        send({
          answers: ClientTokenSchema,
          body: {},
          method: 'POST',
          path: `/clients/${client?.id ?? ''}/token`,
        })
      }
      onDone={({ change, client: replaced, token }) =>
        onToken({
          client: replaced,
          note: change === null ? undefined : replacedNote(replaced.name, change),
          value: token,
        })
      }
      operation="replace_client_token"
      returnTo={heading}
      stays={['Its name and grants.', 'What it can read, which needs no token.']}
      title={`Replace the token of ${client?.name ?? ''}?`}
    >
      The new token shows once. If it does not appear, replace the token again.
    </Confirmation>
  );
}

// Asks before it revokes a client. `onGone` moves to a page that outlives the client.
export function RevokeClient({
  heading,
  onGone,
  task: { asked, subject: client },
}: {
  heading: RefObject<HTMLElement | null>;
  onGone: () => Promise<void>;
  task: RowTask<AccessClient>;
}) {
  const change = useHubChange();
  const name = client?.name ?? '';
  return (
    <Confirmation
      asked={asked}
      confirm="Revoke client"
      onConfirm={async () => {
        const sent = await change({
          answers: RemovedSchema,
          method: 'DELETE',
          path: `/clients/${client?.id ?? ''}`,
        });
        if (sent.kind === 'done') {
          await onGone();
        }
        return sent;
      }}
      onDone={({ change: made }) => notify(revokedNotice(name, made))}
      operation="revoke_client"
      returnTo={heading}
      title={`Revoke ${name}?`}
    >
      Its token stops working at once, for good. It can still read. To let it make changes again,
      add it as a new client. What it already changed stays.{' '}
      {revokingWithdraws(client?.pairingCodes ?? [])}
    </Confirmation>
  );
}

// The editor of a client's grants. Its draft is the page's, which keeps it when the
// editor closes.
export function EditGrants({
  client,
  draft = NO_DRAFT,
  heading,
  onDraft,
  task: { asked },
}: {
  client: AccessClient;
  draft: GrantDraft | undefined;
  heading: RefObject<HTMLElement | null>;
  onDraft: (draft: GrantDraft) => void;
  task: RowTask<Granting>;
}) {
  const { access } = useOperator();
  const change = useHubChange();
  const [isPending, setPending] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>();
  const unsaved = Object.keys(draft).length;
  const state = controlState(access, 'set_client_grants');
  const isRevoked = state === 'hidden';
  const save = async () => {
    setPending(true);
    setOutcome(undefined);
    const sent = await change({
      answers: ClientChangedSchema,
      body: draftedEdit(draft),
      method: 'PUT',
      path: `/clients/${client.id}/grants`,
    });
    setPending(false);
    if (sent.kind === 'done') {
      onDraft(NO_DRAFT);
      asked.close();
      notify(grantsNotice(client.name, sent.answer.change));
    } else if (sent.kind === 'refused' && sent.code === 'invalid_request') {
      // How a Hub answers that takes only a whole list of grants.
      setOutcome({ kind: 'failed', text: HUB_TOO_OLD });
    } else {
      setOutcome(outcomeOf(sent));
    }
  };
  return (
    <TaskDialog
      foot={
        <EditBar
          apply="Save grants"
          blocked={state === 'blocked' ? HUB_UNREACHABLE : undefined}
          canApply={unsaved > 0}
          draft={unsaved === 0 ? undefined : unsavedText(unsaved)}
          isPending={isPending}
          isRevoked={isRevoked}
          onApply={() => {
            void save();
          }}
          onClose={asked.close}
          onDiscard={() => {
            setOutcome(undefined);
            onDraft(NO_DRAFT);
          }}
          outcome={
            outcome ??
            (isRevoked
              ? { kind: 'failed', text: 'This browser is no longer approved, so nothing changed.' }
              : undefined)
          }
          working="Saving grants…"
        />
      }
      isHeld={isPending}
      isOpen={asked.isOpen}
      onClose={asked.close}
      placement="side"
      returnTo={[asked.trigger.ref, heading]}
      title={`Grants of ${client.name}`}
    >
      {GRANT_GROUPS.map((group) => (
        <GrantGroup key={group.title} look="card" note={group.note} title={group.title}>
          {group.grants.map((grant) => (
            <GrantBox
              drafted={draft[grant]}
              effect={
                grant === 'pairing_codes' && draft[grant] === false
                  ? savingWithdraws(client.pairingCodes)
                  : undefined
              }
              grant={grant}
              isDisabled={state === 'blocked' || isRevoked}
              isGranted={client.grants.includes(grant)}
              key={grant}
              onToggle={() => {
                // What is being saved holds still until its answer.
                if (!isPending) {
                  setOutcome(undefined);
                  onDraft(toggledDraft(client.grants, draft, grant));
                }
              }}
            />
          ))}
        </GrantGroup>
      ))}
    </TaskDialog>
  );
}

// One client: what it may change, and what this browser can do to it.
function ClientDetail({
  client,
  commands,
  look,
  now,
  unsaved,
}: {
  client: AccessClient;
  commands: ClientCommands;
  look: Look;
  now: number;
  unsaved: number;
}) {
  const isPage = look === 'page';
  const command = (
    operation: string,
    label: string,
    run: ClientCommands['revoke'],
    className?: string,
  ) => (
    <OperatorControl operation={operation}>
      {(blocked) => (
        <button
          aria-haspopup="dialog"
          className={cn(BUTTON_LOOKS.quiet, className)}
          disabled={blocked !== undefined}
          onClick={({ currentTarget }) => run(client, currentTarget)}
          type="button"
        >
          {label}
        </button>
      )}
    </OperatorControl>
  );
  return (
    <div className={cn('space-y-3', isPage ? 'pt-3' : 'p-4 pt-3')}>
      {!isPage && (
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <h3 className="min-w-0 text-base font-semibold wrap-anywhere">{client.name}</h3>
          <AddedBy client={client} now={now} />
        </div>
      )}
      {GRANT_GROUPS.map((group) => (
        <GrantGroup key={group.title} look={look} note={group.note} title={group.title}>
          {group.grants.map((grant) => (
            <GrantRow grant={grant} isGranted={client.grants.includes(grant)} key={grant} />
          ))}
        </GrantGroup>
      ))}
      {unsaved > 0 && (
        <p>
          <DraftLabel>{unsavedText(unsaved)}</DraftLabel>
        </p>
      )}
      <div className={cn('gap-2 empty:hidden', isPage ? 'grid grid-cols-2' : 'flex flex-wrap')}>
        {command(
          'set_client_grants',
          'Change grants',
          commands.changeGrants,
          isPage ? 'col-span-2' : 'mr-auto',
        )}
        {command('replace_client_token', 'Replace token', commands.replaceToken)}
        {command('revoke_client', 'Revoke client', commands.revoke)}
      </div>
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

// Names a new client. Its token goes to `onAdded`.
export function AddClient({
  onAdded,
  returnTo,
  task: { asked },
}: {
  onAdded: (token: ClientToken) => void;
  returnTo: RefObject<HTMLElement | null>;
  task: RowTask<null>;
}) {
  const { access, send } = useOperator();
  const canAdd = controlState(access, 'create_client') === 'usable';
  const form = useId();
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
      asked.close();
      onAdded({ client: sent.answer.client, value: sent.answer.token });
    } else if (sent.kind === 'unknown') {
      setOutcome({
        detail: `If ${name} is in the list, its token is lost. Open it and use Replace token.`,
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
    <TaskDialog
      foot={
        <FormFoot
          form={form}
          isPending={isPending}
          onClose={asked.close}
          operation="create_client"
          outcome={isPending ? { kind: 'working', text: 'Adding the client…' } : outcome}
          send="Add client"
        />
      }
      isHeld={isPending}
      isOpen={asked.isOpen}
      onClose={asked.close}
      returnTo={[asked.trigger.ref, returnTo]}
      title="Add a client"
    >
      <form
        id={form}
        onSubmit={(event) => {
          event.preventDefault();
          if (!isPending && canAdd) {
            void add();
          }
        }}
      >
        <TextField
          autoCapitalize="none"
          autoComplete="off"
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
      </form>
    </TaskDialog>
  );
}

function ClientRow({
  client,
  isSelected,
  now,
  unsaved,
}: {
  client: AccessClient;
  isSelected: boolean;
  now: number;
  unsaved: number;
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
          {unsaved > 0 && <DraftLabel>{unsavedText(unsaved)}</DraftLabel>}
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
  added,
  className,
  commands,
  heading,
  isWanted,
  onAdd,
  read,
  selected,
  unsaved,
}: {
  // The client whose token shows, which the page may not have read yet.
  added: string | undefined;
  className?: string;
  commands: ClientCommands;
  heading: RefObject<HTMLHeadingElement | null>;
  // Whether the address names the selected client.
  isWanted: boolean;
  onAdd: (button: HTMLButtonElement) => void;
  read: AccessRead;
  selected: string | undefined;
  unsaved: Unsaved;
}) {
  const isWide = useDesktopWide();
  const client = read.clients.find(({ id }) => id === selected);
  const more = read.omitted.clients;
  let detail: ReactNode = null;
  if (isWide !== false) {
    if (client !== undefined) {
      detail = (
        <ClientDetail
          client={client}
          commands={commands}
          look="card"
          now={read.now}
          unsaved={unsaved(client.id)}
        />
      );
    } else if (isWanted && added !== selected) {
      detail = <p className="p-4 text-sm text-muted-foreground">{NO_CLIENT}</p>;
    }
  }
  return (
    <AccessCard
      aside={
        <OperatorControl operation="create_client">
          {(blocked) => (
            <button
              aria-haspopup="dialog"
              className={BUTTON_LOOKS.quiet}
              disabled={blocked !== undefined}
              onClick={({ currentTarget }) => onAdd(currentTarget)}
              type="button"
            >
              Add client
            </button>
          )}
        </OperatorControl>
      }
      heading={heading}
      section="clients"
      {...(className !== undefined && { className })}
    >
      <p className="-mt-1.5 px-4 pb-4 text-sm text-muted-foreground">
        MCP clients and provisioners, each with its own token. A new client can only read until a
        device grants it a change.
      </p>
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
                  unsaved={unsaved(each.id)}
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

const NO_CLIENT = 'No client is at this address. It may have been revoked.';

// A client's own page on a phone.
export function ClientPage({
  added,
  commands,
  heading,
  id,
  read,
  unsaved,
}: {
  // The client whose token shows, which the page may not have read yet.
  added: ClientToken['client'] | undefined;
  commands: ClientCommands;
  heading: RefObject<HTMLHeadingElement | null>;
  id: string;
  read: AccessRead;
  unsaved: Unsaved;
}) {
  const isWide = useDesktopWide();
  const client = read.clients.find((each) => each.id === id);
  if (isWide === true) {
    return null;
  }
  const name = client?.name ?? (added?.id === id ? added.name : undefined);
  return (
    <>
      <h1
        className="rounded-sm pt-1 text-2xl font-semibold wrap-anywhere focus-visible:outline-2 focus-visible:outline-offset-4"
        ref={heading}
        tabIndex={-1}
      >
        {name ?? 'Client not found'}
      </h1>
      {name === undefined && <p className="mt-1 text-sm text-muted-foreground">{NO_CLIENT}</p>}
      {client !== undefined && (
        <>
          <p className="mt-1">
            <AddedBy client={client} now={read.now} />
          </p>
          <p className="text-xs text-muted-foreground">
            {lastUsedText(client.lastUsedAt, read.now)}.
          </p>
          <ClientDetail
            client={client}
            commands={commands}
            look="page"
            now={read.now}
            unsaved={unsaved(client.id)}
          />
        </>
      )}
    </>
  );
}
