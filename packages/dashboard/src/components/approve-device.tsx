import { DeviceChangedSchema } from '@heimdall/schema';
import { Link } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';

import { suggestedName } from '../lib/access.ts';
import type { Sent } from '../lib/operator.ts';
import { HUB_UNREACHABLE } from '../lib/operator.ts';
import { formatSpan } from '../lib/time.ts';
import { CommandLiteral } from './command-literal.tsx';
import { useOperator } from './operator.tsx';
import { OutcomeLine } from './patterns/outcome-line.tsx';
import type { Outcome } from './patterns/outcome-line.tsx';
import { TextField } from './patterns/text-field.tsx';
import { BUTTON_LOOKS } from './ui/button-look.ts';

// What stops an approval, and what to do about it: at the field to correct, or
// under the button.
export type ApprovalProblem = { code: string } | { name: string } | { outcome: Outcome };

export const approvalProblem = (
  sent: Exclude<Sent<unknown>, { kind: 'done' }>,
): ApprovalProblem => {
  if (sent.kind === 'unknown') {
    return {
      outcome: {
        detail:
          'Look for this name in Access. If it is there, revoke it from an approved device or on the Hub’s System. Then use a new code.',
        kind: 'unknown',
        text: 'The Hub did not answer, so this code may be used up.',
      },
    };
  }
  switch (sent.code) {
    case 'invalid_code': {
      return { code: 'This code is wrong, used, or expired. Check it, or get a new one.' };
    }
    case 'invalid_name': {
      return { name: 'Give a name of 1 to 40 characters. The code still works.' };
    }
    case 'name_taken': {
      return { name: 'Another approved device has this name. Give another; the code still works.' };
    }
    case 'too_many_failed_codes': {
      const wait =
        sent.retryAfterS === undefined ? 'a minute' : formatSpan(sent.retryAfterS * 1000);
      return {
        outcome: {
          detail: `Wait ${wait}, then try again. The Hub counts the codes of every browser.`,
          kind: 'failed',
          text: 'Too many wrong codes were entered.',
        },
      };
    }
    case 'cross_origin': {
      return {
        outcome: {
          detail:
            'Reload it and try again. If that does not help, check that your proxy passes the Host header on unchanged.',
          kind: 'failed',
          text: 'The dashboard did not recognize this page as its own.',
        },
      };
    }
    default: {
      return { outcome: { kind: 'failed', text: sent.error } };
    }
  }
};

const isInstalledApp = () => globalThis.matchMedia('(display-mode: standalone)').matches;

const UNSENT = {
  approved: undefined,
  asking: undefined,
  reader: undefined,
  unreachable: HUB_UNREACHABLE,
  unsupported: 'This Hub takes no changes from the dashboard. Upgrade the Hub first.',
} as const;

// The code and name that make this browser an approved device.
function ApprovalForm() {
  const { access, send } = useOperator();
  const codeInput = useRef<HTMLInputElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const [code, setCode] = useState('');
  // Undefined until the person changes the suggestion.
  const [typedName, setTypedName] = useState<string>();
  const [suggestion, setSuggestion] = useState('');
  const [isPending, setPending] = useState(false);
  const [redeemed, setRedeemed] = useState<string>();
  const [problem, setProblem] = useState<ApprovalProblem>();
  const name = typedName ?? suggestion;
  useEffect(() => {
    setSuggestion(
      suggestedName({
        isInstalled: isInstalledApp(),
        touchPoints: navigator.maxTouchPoints,
        userAgent: navigator.userAgent,
      }),
    );
  }, []);
  const submit = async () => {
    setPending(true);
    setProblem(undefined);
    const sent = await send({
      answers: DeviceChangedSchema,
      body: { code, name },
      method: 'POST',
      path: '/devices',
    });
    setPending(false);
    if (sent.kind === 'done') {
      setRedeemed(sent.answer.device.name);
      return;
    }
    const found = approvalProblem(sent);
    setProblem(found);
    if ('code' in found) {
      codeInput.current?.focus();
    } else if ('name' in found) {
      nameInput.current?.focus();
    }
  };
  const isLost = redeemed !== undefined && access.kind === 'reader';
  const stopped = UNSENT[access.kind];
  let outcome: Outcome | undefined;
  if (isPending) {
    outcome = { kind: 'working', text: 'Asking the Hub…' };
  } else if (isLost) {
    outcome = {
      detail: `Allow cookies for this address. Then revoke ${redeemed} in Access from an approved device, or on the Hub’s System, and use a new code.`,
      kind: 'failed',
      text: 'The Hub approved this device, but the browser did not keep the approval.',
    };
  } else if (problem !== undefined && 'outcome' in problem) {
    ({ outcome } = problem);
  } else if (stopped !== undefined) {
    outcome = { kind: 'failed', text: stopped };
  }
  return (
    <form
      className="max-w-md space-y-3 rounded-xl border p-4 card-surface"
      onSubmit={(event) => {
        event.preventDefault();
        if (!isPending && stopped === undefined) {
          void submit();
        }
      }}
    >
      <TextField
        autoCapitalize="characters"
        autoComplete="off"
        autoCorrect="off"
        error={problem !== undefined && 'code' in problem ? problem.code : undefined}
        inputClassName="font-mono text-lg tracking-[0.1em] lg:text-lg"
        label="Approval code"
        onChange={(next) => {
          setCode(next);
          setProblem(undefined);
        }}
        ref={codeInput}
        required
        spellCheck={false}
        value={code}
      />
      <TextField
        autoComplete="off"
        error={problem !== undefined && 'name' in problem ? problem.name : undefined}
        hint="Shown in Access and beside each change it makes."
        label="Name for this device"
        onChange={(next) => {
          setTypedName(next);
          setProblem(undefined);
        }}
        ref={nameInput}
        value={name}
      />
      <div>
        <button
          aria-disabled={isPending || stopped !== undefined}
          className={`${BUTTON_LOOKS.primary} w-full`}
          type="submit"
        >
          Approve this device
        </button>
        <OutcomeLine className="not-empty:pt-3" outcome={outcome} />
      </div>
    </form>
  );
}

function WhereToGetACode() {
  return (
    <section aria-labelledby="approve-where" className="max-w-md text-[13px]">
      <h2 className="pt-6 pb-2 text-base font-semibold" id="approve-where">
        Where to get a code
      </h2>
      <ul className="list-disc space-y-1 pl-4 marker:text-muted-foreground">
        <li>
          On an approved device: More › Access › <b>Approve another device</b>.
        </li>
        <li>
          On the Hub’s System, for a first device or to recover access:
          <CommandLiteral onPage>heimdall-hub access approve</CommandLiteral>
        </li>
      </ul>
      <p className="mt-3 text-xs text-muted-foreground">
        A code works once and expires after 10 minutes. A Pairing code does not work here.
      </p>
      <p className="mt-2 text-xs text-muted-foreground">
        A home-screen app is its own device. If the browser is approved and the app is not, the app
        needs its own code.
      </p>
    </section>
  );
}

// Says that this browser is approved. After an approval made here it takes
// focus, because the form that held it is gone.
function Approved({ isNew, name }: { isNew: boolean; name: string }) {
  const line = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (isNew) {
      line.current?.focus();
    }
  }, [isNew]);
  return (
    <>
      <p
        className="mt-1 max-w-md rounded-sm text-sm wrap-anywhere focus-visible:outline-2 focus-visible:outline-offset-4"
        ref={line}
        tabIndex={-1}
      >
        This browser is approved as {name}. It can make changes now.
      </p>
      <Link className="flex min-h-11 w-fit items-center text-sm text-link" to="/access">
        Open Access
      </Link>
    </>
  );
}

// Approve this device: how a browser that can only read becomes one that can
// make changes.
export function ApproveDevice() {
  const { access } = useOperator();
  const [wasReader, setWasReader] = useState(false);
  useEffect(() => {
    if (access.kind === 'reader') {
      setWasReader(true);
    }
  }, [access.kind]);
  return (
    <>
      <Link
        className="mt-1 flex min-h-11 w-fit items-center text-sm text-link lg:hidden"
        to="/more"
      >
        ‹ More
      </Link>
      <h1 className="pt-1 text-2xl font-semibold lg:pt-6">Approve this device</h1>
      {access.kind === 'approved' ? (
        <Approved isNew={wasReader} name={access.device.name} />
      ) : (
        <>
          <p className="mt-1 mb-4 max-w-md text-sm text-muted-foreground">
            This browser can read everything. To make changes from it, enter an approval code.
          </p>
          <ApprovalForm />
          <WhereToGetACode />
        </>
      )}
    </>
  );
}
