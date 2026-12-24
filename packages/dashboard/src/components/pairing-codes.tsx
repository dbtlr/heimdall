import { PairingCodeIssuedSchema, PairingCodeWithdrawnSchema, SYSTEM_NAME } from '@heimdall/schema';
import type { PairingCodeIssued } from '@heimdall/schema';
import { useNavigate, useRouter } from '@tanstack/react-router';
import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';

import { systemNamed } from '../lib/collectors.ts';
import type { Sent } from '../lib/operator.ts';
import {
  codeKind,
  endedText,
  NO_CODES,
  shownSystem,
  watchCodes,
  withIssued,
  withWithdrawal,
} from '../lib/pairing-codes.ts';
import type { CodeKind, CodeNotes, EndedCode, WatchedCode } from '../lib/pairing-codes.ts';
import { useIsHere } from '../lib/use-is-here.ts';
import { cn } from '../lib/utils.ts';
import type { CollectorsRead } from '../server/collectors-types.ts';
import { OperatorControl, useOperator } from './operator.tsx';
import { Confirmation, useConfirmation } from './patterns/confirmation.tsx';
import { OutcomeLine, outcomeOf } from './patterns/outcome-line.tsx';
import type { Outcome } from './patterns/outcome-line.tsx';
import { codeExpiry, ShownOnce } from './patterns/shown-once.tsx';
import { TextField } from './patterns/text-field.tsx';
import { BUTTON_LOOKS } from './ui/button-look.ts';

const NO_NOTES: CodeNotes = {};

// The Pairing codes this page issues and watches, and the System it shows. The
// state belongs to the page, so leaving it drops every code.
export const usePairingCodes = (
  read: CollectorsRead,
  { selected, unpaired }: { selected: string | undefined; unpaired: string | undefined },
) => {
  const { send } = useOperator();
  const router = useRouter();
  const navigate = useNavigate();
  const isHere = useIsHere();
  const [watch, setWatch] = useState(NO_CODES);
  const system = shownSystem(read, { selected, unpaired, watch });
  const next = watchCodes(watch, { read, system });
  if (next !== watch) {
    setWatch(next);
  }
  // Names the System in the address, so it stays on screen when a change moves
  // or removes its row. A System opened from the list goes in the history.
  const select = async (name: string, { isOpening }: { isOpening: boolean }) => {
    if (name !== selected) {
      await navigate({
        replace: !isOpening,
        resetScroll: isOpening,
        search: (previous) => ({ ...previous, system: name }),
        to: '/collectors',
      });
    }
  };
  const issue = async (name: string): Promise<Sent<PairingCodeIssued>> => {
    const sent = await send({
      answers: PairingCodeIssuedSchema,
      body: { system: name },
      method: 'POST',
      path: '/pairing-codes',
    });
    if (sent.kind === 'done') {
      const { answer } = sent;
      const expiry = codeExpiry({
        expiresAt: answer.pairingCode.expiresAt,
        issuedAt: answer.change.at,
      });
      setWatch((before) => withIssued(before, { answer, expiry }));
      if (isHere()) {
        await select(name, { isOpening: name !== system });
      }
    }
    return sent;
  };
  // A code that was already used is not a refusal to show and leave: the page
  // reads its System again and says so there.
  const withdraw = async (name: string, id: string): Promise<Sent<unknown>> => {
    await select(name, { isOpening: false });
    const sent = await send({
      answers: PairingCodeWithdrawnSchema,
      method: 'DELETE',
      path: `/pairing-codes/${id}`,
    });
    const isUsed = sent.kind === 'refused' && sent.code === 'conflict';
    if (sent.kind !== 'done' && !isUsed) {
      return sent;
    }
    const isDone = sent.kind === 'done' && sent.answer.change !== null;
    const fate = isDone ? 'withdrawn' : 'over';
    setWatch((before) =>
      withWithdrawal(before, { fate: isUsed ? 'used' : fate, id, system: name }),
    );
    if (isUsed) {
      void router.invalidate();
    }
    return { answer: undefined, kind: 'done' };
  };
  return {
    issue,
    notes: (system === undefined ? undefined : next.get(system)) ?? NO_NOTES,
    select,
    system,
    withdraw,
  };
};

export type PairingCodes = ReturnType<typeof usePairingCodes>;

function Command({ children }: { children: string }) {
  return (
    <code className="font-mono text-[12.5px] wrap-anywhere" translate="no">
      {children}
    </code>
  );
}

// What makes the Collector report with its new token.
function StartCollector({ isReplacement, system }: { isReplacement: boolean; system: string }) {
  return isReplacement ? (
    <>
      On {system}, restart the Collector’s Service with{' '}
      <Command>heimdall-collector service restart</Command>. Until then it keeps sending the old
      token, which the Hub refuses.
    </>
  ) : (
    <>
      On {system}, start the Collector with <Command>heimdall-collector service install</Command>,
      or <Command>heimdall-collector service restart</Command> if its Service is installed.
    </>
  );
}

// The code just issued, with its command and what comes after it.
function IssuedCode({
  isReplacement,
  shown,
  system,
}: {
  isReplacement: boolean;
  shown: NonNullable<WatchedCode['shown']>;
  system: string;
}) {
  const title = `${isReplacement ? 'Replacement' : 'Pairing'} code for ${system}`;
  return (
    <div className="space-y-3 pb-3 text-[13px]">
      <div className="flex items-baseline justify-between gap-x-4">
        <h3 className="text-base font-semibold wrap-anywhere">{title}</h3>
        <span className="flex-none text-xs text-muted-foreground">Shown once</span>
      </div>
      <ShownOnce
        command={`heimdall-collector pair ${shown.value}`}
        copyLabel="Copy command"
        expiry={shown.expiry}
        kind="code"
        label={title}
        value={shown.value}
      />
      <ol className="list-decimal space-y-1 pl-5 marker:text-muted-foreground">
        <li>
          Run the command on {system}.
          {isReplacement &&
            ' The current token works until then, and stops working once the code is redeemed.'}
        </li>
        <li>
          <StartCollector isReplacement={isReplacement} system={system} />
        </li>
      </ol>
      <p className="text-muted-foreground">
        After you leave, this page shows only the System and expiry.
      </p>
    </div>
  );
}

// What became of the last code. One that was used adds the step after it, until
// the new pairing has a Report.
function CodeEnded({
  ended,
  isPaired,
  isSilent,
  system,
}: {
  ended: EndedCode | undefined;
  isPaired: boolean;
  isSilent: boolean;
  system: string;
}) {
  const outcome: Outcome | undefined =
    ended === undefined
      ? undefined
      : {
          ...(ended.fate === 'used' &&
            isSilent && {
              detail: <StartCollector isReplacement={ended.replaces} system={system} />,
            }),
          kind: ended.asked === 'late' ? 'failed' : 'done',
          text: endedText(ended, { isPaired, system }),
        };
  return <OutcomeLine className="not-empty:pb-3" outcome={outcome} />;
}

const ISSUE: Record<CodeKind, string> = {
  again: 'Issue Pairing code',
  new: 'Issue Pairing code',
  replacement: 'Issue replacement code',
};

const WAITING: Outcome = { kind: 'working', text: 'Waiting for the Hub…' };

// The outcome of an issue the Hub refused or did not answer. A code whose
// answer was lost can wait with nobody holding it.
const issueOutcome = (sent: Sent<PairingCodeIssued>, system: string): Outcome | undefined => {
  const outcome = outcomeOf(sent);
  return outcome?.kind === 'unknown'
    ? {
        ...outcome,
        detail: `If a code waits for ${system} now, nobody has seen it. Issue another to replace it.`,
      }
    : outcome;
};

// The button that asks to withdraw the waiting code of `system`, for what else on the
// page leads to it.
export const withdrawAnchor = (system: string) => `withdraw-code-${system}`;

// The selected System's Pairing code, straight after its timeline: the code
// just issued, what became of the last one, and the controls to issue or
// withdraw one. It takes no space for a reader. `isFirst` and `isLast` leave
// out the rule on that side.
export function PairingCodeSection({
  codes,
  heading,
  isFirst,
  isLast,
  read,
  system,
}: {
  codes: PairingCodes;
  heading: RefObject<HTMLHeadingElement | null>;
  isFirst: boolean;
  isLast: boolean;
  read: CollectorsRead;
  system: string;
}) {
  const asked = useConfirmation();
  // The code the question is about, which a refresh can replace meanwhile.
  const [target, setTarget] = useState<string>();
  const [outcome, setOutcome] = useState<Outcome>();
  const { ended, waiting } = codes.notes;
  const { row } = systemNamed(read, system);
  const kind = codeKind(row);
  const isPaired = kind === 'replacement';
  const { close, isOpen } = asked;
  useEffect(() => {
    if (isOpen && waiting?.id !== target) {
      close(heading);
    }
  }, [close, heading, isOpen, target, waiting?.id]);
  // A code that ends takes its panel along, and the focus that was in it.
  useEffect(() => {
    if (ended !== undefined) {
      setOutcome(undefined);
      if (document.activeElement === document.body) {
        heading.current?.focus({ preventScroll: true });
      }
    }
  }, [ended, heading]);
  const issue = async () => {
    if (outcome?.kind === 'working') {
      return;
    }
    setOutcome(WAITING);
    setOutcome(issueOutcome(await codes.issue(system), system));
  };
  const shown = waiting?.shown;
  const hasContent =
    shown !== undefined || ended !== undefined || outcome !== undefined || asked.isOpen;
  const frame = cn(
    'px-4 py-4 sm:px-[var(--inset,1.25rem)]',
    !isFirst && 'border-t',
    !isLast && 'border-b',
  );
  return (
    <div className={cn(hasContent && frame)}>
      {shown !== undefined && (
        <IssuedCode
          isReplacement={waiting?.replaces === true}
          key={waiting?.id}
          shown={shown}
          system={system}
        />
      )}
      <CodeEnded
        ended={ended}
        isPaired={isPaired}
        isSilent={row?.firstReport?.kind === 'pending'}
        system={system}
      />
      <Confirmation
        asked={asked}
        confirm="Withdraw code"
        onConfirm={() => codes.withdraw(system, target ?? '')}
        returnTo={heading}
        title={`Withdraw the code for ${system}?`}
      >
        It stops working at once.{' '}
        {isPaired
          ? `${system} keeps its current token, so its Collector is left alone.`
          : 'You can issue another.'}
      </Confirmation>
      {!asked.isOpen && (
        <OperatorControl operation="issue_pairing_code">
          {(blocked) => (
            <div className={cn(!hasContent && frame)}>
              {blocked !== undefined && (
                <p className="pb-2 text-[13px] text-muted-foreground lg:hidden">{blocked}</p>
              )}
              <div className="flex flex-wrap items-center gap-2 max-sm:flex-col max-sm:items-stretch">
                {waiting !== undefined && (
                  <OperatorControl operation="withdraw_pairing_code">
                    {(held) => (
                      <button
                        {...asked.trigger}
                        className={BUTTON_LOOKS.quiet}
                        disabled={held !== undefined}
                        id={withdrawAnchor(system)}
                        onClick={() => {
                          setTarget(waiting.id);
                          asked.trigger.onClick();
                        }}
                      >
                        Withdraw code
                      </button>
                    )}
                  </OperatorControl>
                )}
                {shown === undefined && (
                  <button
                    aria-disabled={outcome?.kind === 'working' || blocked !== undefined}
                    className={BUTTON_LOOKS.quiet}
                    onClick={() => {
                      if (blocked === undefined) {
                        void issue();
                      }
                    }}
                    type="button"
                  >
                    {waiting === undefined ? ISSUE[kind] : 'Issue another code'}
                  </button>
                )}
                {waiting !== undefined && isPaired && (
                  <span className="text-xs text-muted-foreground">
                    Withdrawing leaves the working Collector alone.
                  </span>
                )}
              </div>
            </div>
          )}
        </OperatorControl>
      )}
      <OutcomeLine className="not-empty:pt-2" keepsFocus outcome={outcome} />
    </div>
  );
}

const NAME_RULE =
  'Use 1 to 63 lowercase letters, digits, and hyphens between them, such as laptop-3.';

// What a code for `name` would do, from what the page last read.
const nameHint = (read: CollectorsRead, name: string): string => {
  const { code, row } = systemNamed(read, name);
  const kind = codeKind(row);
  if (kind === 'replacement') {
    return `${name} is already paired, so this is a replacement code. Its Collector keeps reporting until the code is redeemed.`;
  }
  if (code !== undefined) {
    return `A code already waits for ${name}. This one replaces it.`;
  }
  return kind === 'again'
    ? `${name} was unpaired. Pairing it again continues its history.`
    : 'The name every page shows for this System.';
};

// Names a System, then issues its code. The code itself shows with the System,
// which the page then selects.
function NewSystem({
  codes,
  id,
  onClose,
  onIssued,
  read,
}: {
  codes: PairingCodes;
  id: string;
  onClose: () => void;
  onIssued: () => void;
  read: CollectorsRead;
}) {
  const form = useRef<HTMLFormElement>(null);
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string>();
  const [outcome, setOutcome] = useState<Outcome>();
  // What the code would do, as it stood when it was asked for: a read of the new
  // code would otherwise speak of it as one that waited before.
  const [asked, setAsked] = useState<string>();
  useEffect(() => {
    form.current?.querySelector('input')?.focus();
  }, []);
  const name = typed.trim();
  const isPending = outcome?.kind === 'working';
  const isReplacement = codeKind(systemNamed(read, name).row) === 'replacement';
  const submit = async () => {
    if (isPending) {
      return;
    }
    if (!SYSTEM_NAME.test(name)) {
      setError(NAME_RULE);
      form.current?.querySelector('input')?.focus();
      return;
    }
    setOutcome(WAITING);
    setAsked(nameHint(read, name));
    const sent = await codes.issue(name);
    if (sent.kind === 'done') {
      onIssued();
    } else {
      setAsked(undefined);
      setOutcome(issueOutcome(sent, name));
    }
  };
  const cancel = () => {
    if (!isPending) {
      onClose();
    }
  };
  return (
    <form
      aria-labelledby={`${id}-title`}
      className="card-surface space-y-3 rounded-xl border p-4 sm:px-5"
      id={id}
      onKeyDown={({ key }) => {
        if (key === 'Escape') {
          cancel();
        }
      }}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      ref={form}
    >
      <h2 className="text-base font-semibold" id={`${id}-title`}>
        New System
      </h2>
      <TextField
        autoCapitalize="none"
        autoComplete="off"
        error={error}
        hint={<span aria-live="polite">{asked ?? nameHint(read, name)}</span>}
        label="System name"
        onChange={(next) => {
          setTyped(next);
          setError(undefined);
        }}
        readOnly={isPending}
        spellCheck={false}
        value={typed}
      />
      <div>
        <div className="flex flex-wrap gap-2 max-sm:flex-col">
          <button aria-disabled={isPending} className={BUTTON_LOOKS.primary} type="submit">
            {isReplacement ? 'Issue replacement code' : 'Issue code'}
          </button>
          <button
            aria-disabled={isPending}
            className={BUTTON_LOOKS.quiet}
            onClick={cancel}
            type="button"
          >
            Cancel
          </button>
        </div>
        <OutcomeLine className="not-empty:pt-2" outcome={outcome} />
      </div>
    </form>
  );
}

// The page's control to issue a code by name: `trigger` for its header, and
// `form`, which stands in the inspector's column while it is open.
export const useNewSystem = (
  read: CollectorsRead,
  codes: PairingCodes,
): { form: ReactNode; trigger: ReactNode } => {
  const id = useId();
  const [isOpen, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpen(false);
    opener.current?.focus();
  };
  return {
    form: isOpen ? (
      <NewSystem
        codes={codes}
        id={id}
        onClose={close}
        onIssued={() => setOpen(false)}
        read={read}
      />
    ) : undefined,
    trigger: (
      <OperatorControl operation="issue_pairing_code">
        {(blocked) => (
          <div className="flex flex-none flex-col gap-1 pb-5 lg:items-end lg:pt-4 lg:pb-0">
            <button
              aria-controls={isOpen ? id : undefined}
              aria-expanded={isOpen}
              className={BUTTON_LOOKS.quiet}
              disabled={blocked !== undefined}
              onClick={() => (isOpen ? close() : setOpen(true))}
              ref={opener}
              type="button"
            >
              Issue code for a new System
            </button>
            {blocked !== undefined && (
              <p className="text-[13px] text-muted-foreground">{blocked}</p>
            )}
          </div>
        )}
      </OperatorControl>
    ),
  };
};
