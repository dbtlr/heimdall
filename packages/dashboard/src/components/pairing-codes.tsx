import { PairingCodeIssuedSchema, PairingCodeWithdrawnSchema, SYSTEM_NAME } from '@heimdall/schema';
import type { PairingCodeIssued } from '@heimdall/schema';
import { useNavigate, useRouter } from '@tanstack/react-router';
import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';

import { systemNamed } from '../lib/collectors.ts';
import { controlState } from '../lib/operator.ts';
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
import type { CodeNotes, EndedCode } from '../lib/pairing-codes.ts';
import { useIsHere } from '../lib/use-is-here.ts';
import { cn } from '../lib/utils.ts';
import type { CollectorsRead } from '../server/collectors-types.ts';
import { FormFoot } from './form-foot.tsx';
import { OperatorControl, useOperator } from './operator.tsx';
import { Confirmation, useConfirmation } from './patterns/confirmation.tsx';
import { notify } from './patterns/notice.tsx';
import { OutcomeLine, outcomeOf } from './patterns/outcome-line.tsx';
import type { Outcome } from './patterns/outcome-line.tsx';
import { codeExpiry, ShownOnce } from './patterns/shown-once.tsx';
import { TaskButtons, TaskDialog } from './patterns/task-dialog.tsx';
import { TextField } from './patterns/text-field.tsx';
import { BUTTON_LOOKS } from './ui/button-look.ts';

const NO_NOTES: CodeNotes = {};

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

// What became of the last code. One that was used adds the step after it, until
// the new pairing has a Report.
const endedOutcome = (ended: EndedCode, read: CollectorsRead, system: string): Outcome => {
  const { row } = systemNamed(read, system);
  return {
    ...(ended.fate === 'used' &&
      row?.firstReport?.kind === 'pending' && {
        detail: <StartCollector isReplacement={ended.replaces} system={system} />,
      }),
    kind: ended.asked === 'late' ? 'failed' : 'done',
    text: endedText(ended, { isPaired: codeKind(row) === 'replacement', system }),
  };
};

// The code whose dialog is open, or was last.
type OpenedCode = { id: string; isOpen: boolean; replaces: boolean; system: string };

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
  const notes = (system === undefined ? undefined : next.get(system)) ?? NO_NOTES;
  const [opened, setOpened] = useState<OpenedCode>();
  const close = () => setOpened((code) => code && { ...code, isOpen: false });
  // Shows the code that waits for the System on screen again.
  const reopen = () => {
    if (notes.waiting !== undefined && system !== undefined) {
      const { id, replaces } = notes.waiting;
      setOpened({ id, isOpen: true, replaces, system });
    }
  };
  // Another System on screen closes the dialog of this one's code.
  useEffect(
    () => () => setOpened((code) => (code?.system === system ? undefined : code)),
    [system],
  );
  const { ended } = notes;
  // The code's own dialog says it while it is open. A replacement code that ended with
  // the pairing this page ended is part of that, which has a notice of its own.
  const tell = useEffectEvent(() => {
    const isUnpaired =
      ended?.replaces === true &&
      system !== undefined &&
      system === unpaired &&
      systemNamed(read, system).row?.pairingId === undefined;
    if (
      ended !== undefined &&
      system !== undefined &&
      !isUnpaired &&
      !(opened?.isOpen === true && opened.id === ended.id)
    ) {
      notify(endedOutcome(ended, read, system), { about: system });
    }
  });
  useEffect(() => {
    tell();
  }, [ended]);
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
        const { id, paired } = answer.pairingCode;
        setOpened({ id, isOpen: true, replaces: paired, system: name });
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
    if (isDone) {
      close();
    }
    if (isUsed) {
      void router.invalidate();
    }
    return { answer: undefined, kind: 'done' };
  };
  return {
    close,
    issue,
    notes,
    opened,
    // The button that issues a code and then shows it again.
    opener: useRef<HTMLButtonElement>(null),
    reopen,
    select,
    system,
    withdraw,
  };
};

export type PairingCodes = ReturnType<typeof usePairingCodes>;

// The button that asks to withdraw the waiting code of `system`, for what else on the
// page leads to it.
export const withdrawAnchor = (system: string) => `withdraw-code-${system}`;

// Withdrawing the code that waits for `system`: the `trigger`, and the `question`, which
// stands outside of any control, so a browser that was revoked keeps it.
const useWithdrawal = (
  codes: PairingCodes,
  {
    heading,
    isPaired,
    system,
    trigger,
  }: {
    heading: RefObject<HTMLHeadingElement | null>;
    isPaired: boolean;
    system: string;
    trigger: { className: string; id?: string };
  },
): { question: ReactNode; trigger: ReactNode } => {
  const asked = useConfirmation();
  // The code the question is about, which a refresh can replace meanwhile.
  const [target, setTarget] = useState<string>();
  const { waiting } = codes.notes;
  const { close, isOpen } = asked;
  useEffect(() => {
    if (isOpen && waiting?.id !== target) {
      close(heading);
    }
  }, [close, heading, isOpen, target, waiting?.id]);
  return {
    question: (
      <Confirmation
        asked={asked}
        confirm="Withdraw code"
        onConfirm={() => codes.withdraw(system, target ?? '')}
        operation="withdraw_pairing_code"
        returnTo={heading}
        title={`Withdraw the code for ${system}?`}
      >
        It stops working at once.{' '}
        {isPaired
          ? `${system} keeps its current token, so its Collector is left alone.`
          : 'You can issue another.'}
      </Confirmation>
    ),
    trigger: waiting !== undefined && (
      <OperatorControl operation="withdraw_pairing_code">
        {(blocked) => (
          <button
            {...asked.trigger}
            {...trigger}
            disabled={blocked !== undefined}
            onClick={() => {
              setTarget(waiting.id);
              asked.trigger.onClick();
            }}
          >
            Withdraw code
          </button>
        )}
      </OperatorControl>
    ),
  };
};

// The code just issued, in a dialog of its own, with its command and what comes after
// it. Once the code no longer works, what became of it stands there instead.
export function PairingCodeDialog({
  codes,
  heading,
  read,
}: {
  codes: PairingCodes;
  heading: RefObject<HTMLHeadingElement | null>;
  read: CollectorsRead;
}) {
  const {
    notes: { ended, waiting },
    opened = { id: '', isOpen: false, replaces: false, system: '' },
    opener,
    close,
  } = codes;
  const { id, isOpen, replaces, system } = opened;
  const withdrawal = useWithdrawal(codes, {
    heading,
    isPaired: codeKind(systemNamed(read, system).row) === 'replacement',
    system,
    trigger: { className: cn(BUTTON_LOOKS.text, '-ml-2 underline') },
  });
  const title = `${replaces ? 'Replacement' : 'Pairing'} code for ${system}`;
  const shown = waiting?.id === id ? waiting.shown : undefined;
  return (
    <TaskDialog
      foot={
        <TaskButtons>
          <button className={BUTTON_LOOKS.primary} onClick={close} type="button">
            Done
          </button>
        </TaskButtons>
      }
      isKept
      isOpen={isOpen}
      onClose={close}
      returnTo={[opener, heading]}
      title={title}
    >
      <OutcomeLine
        // Out of the layout while it is empty, and still there for a screen reader.
        className="empty:m-0"
        outcome={ended?.id === id ? endedOutcome(ended, read, system) : undefined}
      />
      {shown !== undefined && (
        <>
          <ShownOnce
            command={`heimdall-collector pair ${shown.value}`}
            copyLabel="Copy command"
            expiry={shown.expiry}
            kind="code"
            label={title}
            value={shown.value}
          />
          <ol className="list-decimal space-y-1 pl-5 text-[13px] marker:text-muted-foreground">
            <li>
              Run the command on {system}.
              {replaces &&
                ' The current token works until then, and stops working once the code is redeemed.'}
            </li>
            <li>
              <StartCollector isReplacement={replaces} system={system} />
            </li>
          </ol>
          <div className="text-[13px] text-muted-foreground">
            You can show the code again until you leave this page.
            {withdrawal.trigger}
          </div>
        </>
      )}
      {withdrawal.question}
    </TaskDialog>
  );
}

const WAITING: Outcome = { kind: 'working', text: 'Waiting for the Hub…' };

// The outcome of an issue the Hub refused or did not answer; undefined for a code, whose
// dialog shows it. One whose answer was lost can wait with nobody holding it.
const issueOutcome = (sent: Sent<PairingCodeIssued>, system: string): Outcome | undefined => {
  const outcome = outcomeOf(sent);
  return outcome?.kind === 'unknown'
    ? {
        ...outcome,
        detail: `If a code waits for ${system} now, nobody has seen it. Issue another to replace it.`,
      }
    : outcome;
};

// The selected System's Pairing code, straight after its timeline: the controls to issue
// one, show it again, or withdraw it. It takes no space for a reader. `isFirst` and
// `isLast` leave out the rule on that side.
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
  const [isIssuing, setIssuing] = useState(false);
  const { waiting } = codes.notes;
  const isPaired = codeKind(systemNamed(read, system).row) === 'replacement';
  const withdrawal = useWithdrawal(codes, {
    heading,
    isPaired,
    system,
    trigger: { className: BUTTON_LOOKS.quiet, id: withdrawAnchor(system) },
  });
  const issue = async () => {
    setIssuing(true);
    const outcome = issueOutcome(await codes.issue(system), system);
    setIssuing(false);
    if (outcome !== undefined) {
      notify(outcome, { about: system });
    }
  };
  const isShowable = waiting?.shown !== undefined;
  let label = isPaired ? 'Issue replacement code' : 'Issue Pairing code';
  if (waiting !== undefined) {
    label = isShowable ? 'Show code' : 'Issue another code';
  }
  return (
    <>
      <OperatorControl operation="issue_pairing_code">
        {(blocked) => {
          const isHeld = !isShowable && (isIssuing || blocked !== undefined);
          return (
            <div
              className={cn(
                'px-4 py-4 sm:px-[var(--inset,1.25rem)]',
                !isFirst && 'border-t',
                !isLast && 'border-b',
              )}
            >
              {blocked !== undefined && (
                <p className="pb-2 text-[13px] text-muted-foreground lg:hidden">{blocked}</p>
              )}
              <div className="flex flex-wrap items-center gap-2 max-sm:flex-col max-sm:items-stretch max-sm:*:data-operation:grid">
                <button
                  aria-disabled={isHeld}
                  aria-haspopup="dialog"
                  className={BUTTON_LOOKS.quiet}
                  onClick={() => {
                    if (isShowable) {
                      codes.reopen();
                    } else if (!isHeld) {
                      void issue();
                    }
                  }}
                  ref={codes.opener}
                  type="button"
                >
                  {label}
                </button>
                {withdrawal.trigger}
                {waiting !== undefined && isPaired && (
                  <span className="text-xs text-muted-foreground">
                    Withdrawing leaves the working Collector alone.
                  </span>
                )}
              </div>
            </div>
          );
        }}
      </OperatorControl>
      {withdrawal.question}
    </>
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

// Names a System, then issues its code, whose own dialog takes the place of this one.
function NewSystem({
  codes,
  isOpen,
  onClose,
  opener,
  read,
}: {
  codes: PairingCodes;
  isOpen: boolean;
  onClose: () => void;
  opener: RefObject<HTMLButtonElement | null>;
  read: CollectorsRead;
}) {
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string>();
  const [isPending, setPending] = useState(false);
  const [sent, setSent] = useState<Sent<PairingCodeIssued>>();
  // What the code would do, as it stood when it was asked for: a read of the new
  // code would otherwise speak of it as one that waited before.
  const [asked, setAsked] = useState<string>();
  const name = typed.trim();
  const isReplacement = codeKind(systemNamed(read, name).row) === 'replacement';
  const canIssue = controlState(useOperator().access, 'issue_pairing_code') === 'usable';
  const submit = async () => {
    if (isPending || !canIssue) {
      return;
    }
    if (!SYSTEM_NAME.test(name)) {
      setError(NAME_RULE);
      form.current?.querySelector('input')?.focus();
      return;
    }
    setPending(true);
    setAsked(nameHint(read, name));
    const answer = await codes.issue(name);
    setPending(false);
    setSent(answer);
    if (answer.kind === 'done') {
      onClose();
    } else {
      setAsked(undefined);
    }
  };
  return (
    <TaskDialog
      foot={
        <FormFoot
          form={id}
          isPending={isPending}
          onClose={onClose}
          operation="issue_pairing_code"
          outcome={isPending ? WAITING : sent && issueOutcome(sent, name)}
          send={isReplacement ? 'Issue replacement code' : 'Issue code'}
        />
      }
      isHeld={isPending}
      isOpen={isOpen}
      onClose={onClose}
      returnTo={[opener]}
      startsInField
      title="Issue a code for a new System"
    >
      <form
        id={id}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
        ref={form}
      >
        <TextField
          autoCapitalize="none"
          autoComplete="off"
          error={error}
          hint={<span aria-live="polite">{asked ?? nameHint(read, name)}</span>}
          label="System name"
          onChange={(next) => {
            setTyped(next);
            setError(undefined);
            setSent(undefined);
          }}
          readOnly={isPending}
          spellCheck={false}
          value={typed}
        />
      </form>
    </TaskDialog>
  );
}

// The page's control to issue a code by name: `trigger` for its header, and the `dialog`
// it opens, which starts empty each time.
export const useNewSystem = (
  read: CollectorsRead,
  codes: PairingCodes,
): { dialog: ReactNode; trigger: ReactNode } => {
  const [isOpen, setOpen] = useState(false);
  const [opening, setOpening] = useState(0);
  const opener = useRef<HTMLButtonElement>(null);
  return {
    dialog: (
      <NewSystem
        codes={codes}
        isOpen={isOpen}
        key={opening}
        onClose={() => setOpen(false)}
        opener={opener}
        read={read}
      />
    ),
    trigger: (
      <OperatorControl operation="issue_pairing_code">
        {(blocked) => (
          <div className="flex flex-none flex-col gap-1 pb-5 lg:items-end lg:pt-4 lg:pb-0">
            <button
              aria-haspopup="dialog"
              className={BUTTON_LOOKS.quiet}
              disabled={blocked !== undefined}
              onClick={() => {
                setOpening(opening + 1);
                setOpen(true);
              }}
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
