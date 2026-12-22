import { readDisplayName } from '@heimdall/schema';
// One working example of each shared pattern, with fictional data. The
// development gallery at /dev/patterns renders them; production builds leave
// this module out.
import { Link } from '@tanstack/react-router';
import { Ellipsis } from 'lucide-react';
import { useRef, useState } from 'react';

import type { Sent } from '../../lib/operator.ts';
import { OperatorControl, useOperator } from '../operator.tsx';
import { BUTTON_LOOKS } from '../ui/button-look.ts';
import { ActiveFilters } from './active-filters.tsx';
import { Confirmation, useConfirmation } from './confirmation.tsx';
import { ExclusiveChoice } from './exclusive-choice.tsx';
import { FilterDialog } from './filter-dialog.tsx';
import { OutcomeLine } from './outcome-line.tsx';
import { codeExpiry, ShownOnce } from './shown-once.tsx';
import { StatusLabel } from './status-label.tsx';
import { TextField } from './text-field.tsx';
import { TopBarPanel } from './top-bar-panel.tsx';
import { viewLink, ViewLinkLabel, ViewLinks } from './view-links.tsx';

const SHOW = [
  { label: 'Everything', value: 'everything' },
  { label: 'Main conversation', value: 'main' },
  { label: 'Requests with tool calls', value: 'tools' },
] as const;

export function ExclusiveChoiceExample() {
  const [show, setShow] = useState<(typeof SHOW)[number]['value']>('everything');
  return (
    <div className="space-y-2">
      <ExclusiveChoice label="Show" onChange={setShow} options={SHOW} value={show} />
      <p className="text-sm text-muted-foreground">Showing {show}.</p>
    </div>
  );
}

// The panel in a strip of the top bar's surface, holding a local choice.
export function TopBarPanelExample() {
  const [open, setOpen] = useState(false);
  const [show, setShow] = useState<(typeof SHOW)[number]['value']>('everything');
  return (
    <div className="bar-ink bar-surface flex justify-end rounded-lg px-2 py-1">
      <TopBarPanel
        current={false}
        icon={<Ellipsis aria-hidden="true" className="size-[22px]" />}
        label="Example panel"
        onOpenChange={setOpen}
        open={open}
      >
        <div className="space-y-2 p-4">
          <ExclusiveChoice label="Show" onChange={setShow} options={SHOW} value={show} />
          <p className="text-sm text-muted-foreground">Showing {show}.</p>
        </div>
      </TopBarPanel>
    </div>
  );
}

const RANGES = ['24h', '7d', '30d'] as const;

export function ViewLinksExample({ range }: { range: string | undefined }) {
  return (
    <ViewLinks label="Range">
      {RANGES.map((option) => (
        <Link
          {...viewLink((range ?? '24h') === option)}
          key={option}
          resetScroll={false}
          search={{ range: option }}
          to="/dev/patterns"
        >
          <ViewLinkLabel>{option.replace(/(\d+)/u, '$1 ')}</ViewLinkLabel>
        </Link>
      ))}
    </ViewLinks>
  );
}

const SYSTEMS = [
  { count: 3, label: 'laptop-1', value: 'laptop-1' },
  { count: 0, label: 'server-1', value: 'server-1' },
  { count: 12, label: 'a-system-with-a-long-name-1', value: 'a-system-with-a-long-name-1' },
];

export function FilterPatternsExample() {
  const filterRef = useRef<HTMLButtonElement>(null);
  const [applied, setApplied] = useState<string[]>([]);
  const [draft, setDraft] = useState<string[]>([]);
  const shown =
    draft.length === 0
      ? 15
      : SYSTEMS.filter((system) => draft.includes(system.value)).reduce(
          (sum, system) => sum + system.count,
          0,
        );
  return (
    <div className="space-y-3">
      <FilterDialog
        filterRef={filterRef}
        activeCount={applied.length}
        groups={[{ choices: SYSTEMS, key: 'system', selected: draft, title: 'System' }]}
        noun={{ one: 'Service', other: 'Services' }}
        onApply={() => setApplied(draft)}
        onClear={() => setDraft([])}
        onGroupChange={(_group, values) => setDraft(values)}
        onOpen={() => setDraft(applied)}
        shown={shown}
        title="Filter Services"
      />
      <ActiveFilters
        filterRef={filterRef}
        onClear={() => setApplied([])}
        pills={applied.map((system) => ({
          key: system,
          label: system,
          remove: () => setApplied(applied.filter((value) => value !== system)),
        }))}
      />
    </div>
  );
}

// Every mark with its word, and a quiet fact beside a colored mark.
export function StatusLabelExample() {
  return (
    <ul className="space-y-1 text-sm">
      <li>
        <StatusLabel mark="alert">Down 2 h</StatusLabel>
      </li>
      <li>
        <StatusLabel mark="warning">Disk 92% full</StatusLabel>
      </li>
      <li>
        <StatusLabel className="text-muted-foreground" mark="note">
          Restarted 04:15
        </StatusLabel>
      </li>
      <li>
        <StatusLabel mark="cleared">Cleared</StatusLabel>
      </li>
      <li>
        <StatusLabel className="text-muted-foreground" mark="unknown">
          Unknown
        </StatusLabel>
      </li>
    </ul>
  );
}

// One primary for the open task, quiet for the rest, and red only where a
// destructive change is confirmed. The second row cannot run.
export function ButtonLooksExample() {
  return (
    <div className="space-y-2">
      {[false, true].map((disabled) => (
        <div className="flex flex-wrap gap-2" key={String(disabled)}>
          <button className={BUTTON_LOOKS.primary} disabled={disabled} type="button">
            Save name
          </button>
          <button className={BUTTON_LOOKS.quiet} disabled={disabled} type="button">
            Rename
          </button>
          <button className={BUTTON_LOOKS.danger} disabled={disabled} type="button">
            Revoke device
          </button>
        </div>
      ))}
    </div>
  );
}

export function TextFieldExample() {
  const [name, setName] = useState('');
  const [error, setError] = useState<string>();
  return (
    <form
      className="max-w-sm space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        setError(
          readDisplayName(name) === undefined ? 'Give a name of 1 to 40 characters.' : undefined,
        );
      }}
    >
      <TextField
        autoComplete="off"
        error={error}
        hint="Shown in Access and beside each change it makes."
        label="Name for this device"
        onChange={(next) => {
          setName(next);
          setError(undefined);
        }}
        value={name}
      />
      <button className={`${BUTTON_LOOKS.primary} max-sm:w-full`} type="submit">
        Save name
      </button>
    </form>
  );
}

const pause = async () => {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, 400);
  await promise;
};

// Two subjects on one page: opening one closes the other. The first change is
// made, and the second is refused.
export function ConfirmationExample() {
  const [devices, setDevices] = useState(['Work laptop']);
  const heading = useRef<HTMLHeadingElement>(null);
  const revoke = useConfirmation();
  const unpair = useConfirmation();
  return (
    <div className="space-y-4">
      <div className="card-surface space-y-3 rounded-xl border p-4">
        <h3 className="font-semibold" ref={heading} tabIndex={-1}>
          Devices
        </h3>
        {devices.length === 0 && <p className="text-sm">No approved devices.</p>}
        {devices.map((device) => (
          <div className="flex items-center justify-between text-sm" key={device}>
            {device}
            <button {...revoke.trigger} className={BUTTON_LOOKS.quiet}>
              Revoke
            </button>
          </div>
        ))}
        <Confirmation
          asked={revoke}
          confirm="Revoke device"
          onConfirm={async (): Promise<Sent<null>> => {
            await pause();
            return { answer: null, kind: 'done' };
          }}
          onDone={() => setDevices([])}
          returnTo={heading}
          title="Revoke Work laptop?"
        >
          It goes back to read only at once. To change anything from it again, approve it with a new
          code.
        </Confirmation>
      </div>
      <div className="card-surface space-y-3 rounded-xl border p-4">
        <button {...unpair.trigger} className={BUTTON_LOOKS.quiet}>
          Unpair server-2
        </button>
        <Confirmation
          asked={unpair}
          changes={[
            'The Collector’s token stops working. Its next Report is refused.',
            'server-2 leaves Fleet and Home and moves to unpaired history.',
          ]}
          confirm="Unpair server-2"
          onConfirm={async (): Promise<Sent<null>> => {
            await pause();
            return {
              code: 'conflict',
              error: 'server-2 was paired again since. Read the page again.',
              kind: 'refused',
              retryAfterS: undefined,
            };
          }}
          stays={[
            'Its Vitals, records, Conditions and Sessions, under the usual retention.',
            'Pairing server-2 again continues the same history.',
          ]}
          title="Unpair server-2?"
        >
          This does not stop or remove the Collector on server-2. Do that on server-2 itself.
        </Confirmation>
      </div>
    </div>
  );
}

// A token on the page, and a code with its command on a card. Both are fictional.
export function ShownOnceExample() {
  const [expiry] = useState(() =>
    codeExpiry({ expiresAt: '2026-01-01T00:10:00Z', issuedAt: '2026-01-01T00:00:09Z' }),
  );
  const [isShown, setShown] = useState(false);
  return (
    <div className="space-y-4">
      <button className={BUTTON_LOOKS.quiet} onClick={() => setShown(!isShown)} type="button">
        {isShown ? 'Leave the page' : 'Issue a code and a token'}
      </button>
      {isShown && (
        <>
          <div className="card-surface space-y-3 rounded-xl border p-4">
            <h3 className="font-semibold">laptop-3</h3>
            <ShownOnce
              command="heimdall-collector pair 7K3M-Q9XA"
              copyLabel="Copy command"
              expiry={expiry}
              kind="code"
              label="Pairing code for laptop-3"
              value="7K3M-Q9XA"
            />
          </div>
          <ShownOnce
            copyLabel="Copy token"
            kind="token"
            label="Token for maintenance-agent"
            on="page"
            value="example-token-that-is-as-long-as-a-real-one"
          >
            Put it in the client’s configuration. If it is lost, replace the token: the old one
            stops working at once.
          </ShownOnce>
        </>
      )}
    </div>
  );
}

export function OutcomeLineExample() {
  return (
    <ul className="space-y-3">
      <li>
        <OutcomeLine outcome={{ kind: 'working', text: 'Sending a test message…' }} />
      </li>
      <li>
        <OutcomeLine
          outcome={{
            detail: 'Check your ntfy app for it.',
            kind: 'done',
            text: 'Test sent at 14:29.',
          }}
        />
      </li>
      <li>
        <OutcomeLine
          outcome={{
            detail: 'Check the token in hub.toml, then restart the Hub.',
            kind: 'failed',
            text: 'Test not sent: ntfy refused the token (403).',
          }}
        />
      </li>
      <li>
        <OutcomeLine
          outcome={{
            detail: 'Check your ntfy app before you send another.',
            kind: 'unknown',
            text: 'ntfy did not answer, so the test may have been sent.',
          }}
        />
      </li>
    </ul>
  );
}

const WHO = {
  approved: 'Approved.',
  asking: 'Asking the Hub…',
  reader: 'Not approved: this browser can read.',
  unreachable: 'The Hub cannot be reached.',
  unsupported: 'This Hub takes no changes from the dashboard.',
} as const;

// What the running Hub says of this browser, and one control only an approved
// device sees.
export function OperatorExample() {
  const { access } = useOperator();
  return (
    <div className="space-y-2 text-sm">
      <p>{WHO[access.kind]}</p>
      <OperatorControl operation="set_silence">
        {(blocked) => (
          <div className="flex flex-wrap items-center gap-x-3">
            <button className={BUTTON_LOOKS.quiet} disabled={blocked !== undefined} type="button">
              Silence alerts
            </button>
            {blocked !== undefined && <span className="text-muted-foreground">{blocked}</span>}
          </div>
        )}
      </OperatorControl>
      <p className="text-muted-foreground">The next line stays where it is.</p>
    </div>
  );
}
