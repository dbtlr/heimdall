import { SystemUnpairedSchema } from '@heimdall/schema';
import { Link } from '@tanstack/react-router';
import { useEffect, useEffectEvent, useState } from 'react';
import type { ReactNode, RefObject } from 'react';

import type { Sent } from '../lib/operator.ts';
import { unpairingText } from '../lib/unpairing.ts';
import type { Unpairing } from '../lib/unpairing.ts';
import { useHubChange } from '../lib/use-hub-change.ts';
import { cn } from '../lib/utils.ts';
import type { CollectorRow, CollectorsRead } from '../server/collectors-types.ts';
import { DateTime } from './date-time.tsx';
import { OperatorControl } from './operator.tsx';
import type { PairingCodes } from './pairing-codes.tsx';
import { Confirmation, useConfirmation } from './patterns/confirmation.tsx';
import { notify } from './patterns/notice.tsx';
import { BUTTON_LOOKS } from './ui/button-look.ts';

// What to do on a System that was unpaired, and where its history is.
function StopCollector({ system }: { system: string }) {
  return (
    <>
      If its Collector still runs, stop it on {system} with{' '}
      <code className="font-mono text-[12.5px] wrap-anywhere" translate="no">
        heimdall-collector service uninstall
      </code>
      .{' '}
      <Link
        className="flex min-h-11 w-fit items-center text-sm text-link hover:underline"
        params={{ name: system }}
        to="/systems/$name"
      >
        View its history
      </Link>
    </>
  );
}

// The page's question before an unpairing, and what came of the last one. They belong to
// the page, since unpairing a System takes away the inspector that asked. `last` is kept
// from the moment the Hub is asked, so a System that leaves with the change stays on
// screen. A notice says what came of it once a read no longer shows that pairing. An
// answer that was lost stays with the question until a read shows no pairing.
export const useUnpairing = (read: CollectorsRead) => {
  const change = useHubChange();
  const asked = useConfirmation();
  const [target, setTarget] = useState<CollectorRow>();
  const [last, setLast] = useState<Unpairing>();
  const rowNow = read.collectors.find(({ name }) => name === target?.name);
  const isOver = rowNow?.pairingId === undefined;
  const isSettled =
    last !== undefined &&
    last.outcome !== 'asked' &&
    (last.outcome === 'unknown' ? asked.isOpen && isOver : rowNow?.pairingId !== last.pairingId);
  const tell = useEffectEvent(() => {
    const said = last && unpairingText(last, read);
    if (said !== undefined && last !== undefined) {
      const hasHistory = rowNow !== undefined && isOver;
      notify(
        { ...said, ...(hasHistory && { detail: <StopCollector system={last.system} /> }) },
        { about: last.system },
      );
    }
  });
  useEffect(() => {
    if (isSettled) {
      tell();
    }
  }, [isSettled, last]);
  const unpair = async ({ name: system, pairingId = '' }: CollectorRow): Promise<Sent<unknown>> => {
    setLast({ outcome: 'asked', pairingId, system });
    const sent = await change({
      answers: SystemUnpairedSchema,
      method: 'DELETE',
      path: `/pairings/${pairingId}`,
    });
    if (sent.kind === 'refused') {
      setLast(undefined);
    } else {
      const answered = sent.kind === 'done' && sent.answer.change !== null ? 'done' : 'nothing';
      setLast({ outcome: sent.kind === 'unknown' ? 'unknown' : answered, pairingId, system });
    }
    return sent;
  };
  return {
    ask: (row: CollectorRow) => {
      setTarget(row);
      setLast(undefined);
      asked.open();
    },
    asked,
    // Whether the System the question is about holds no token any more.
    isMoot: isOver && last?.outcome !== 'asked',
    last,
    // As the page shows the pairing now, or as it was when the question was asked.
    target: rowNow?.pairingId === target?.pairingId ? rowNow : target,
    unpair,
  };
};

type Unpair = ReturnType<typeof useUnpairing>;

const changesOf = (row: CollectorRow, now: number): ReactNode[] => [
  'The Collector’s token stops working. Its next Report is refused.',
  ...(row.replacementId === undefined ? [] : ['The waiting replacement code is withdrawn.']),
  ...(row.silencedUntil === undefined
    ? []
    : [
        <>
          Its silence until <DateTime at={row.silencedUntil} format="ahead" now={now} /> ends.
        </>,
      ]),
  row.lastSeenAt === undefined
    ? `${row.name} leaves Fleet and Home.`
    : `${row.name} leaves Fleet and Home and moves to unpaired history.`,
];

const staysOf = ({ lastSeenAt, name }: CollectorRow): string[] =>
  lastSeenAt === undefined
    ? // An earlier purge can have kept some, which this page lists only without a pairing.
      [
        `Transcripts kept from an earlier pairing, if any. ${name} has sent nothing since it was paired.`,
      ]
    : [
        'Its Vitals, records, Conditions and Sessions, under the usual retention.',
        `Pairing ${name} again continues the same history.`,
      ];

// The last part of a paired System's inspector, which asks. `card` is the look of a part
// of the inspector. A reader sees nothing.
export function UnpairSystem({
  card,
  row,
  unpairing: { ask, asked },
}: {
  card: string;
  row: CollectorRow;
  unpairing: Unpair;
}) {
  return (
    <OperatorControl operation="unpair_system">
      {(blocked) => (
        <div className={cn(card, 'mt-3 px-4 py-4 sm:px-5 lg:mt-0')}>
          <button
            {...asked.trigger}
            className={cn(BUTTON_LOOKS.quiet, 'wrap-anywhere max-sm:w-full')}
            disabled={blocked !== undefined}
            onClick={() => ask(row)}
          >
            Unpair {row.name}
          </button>
        </div>
      )}
    </OperatorControl>
  );
}

// Asks once, then ends the pairing the question was about, and never one that replaced
// it meanwhile. A System that somebody else unpairs, or that leaves the screen, takes the
// question with it.
export function UnpairQuestion({
  codes: { select, system },
  heading,
  now,
  unpairing: { asked, isMoot, target, unpair },
}: {
  codes: PairingCodes;
  heading: RefObject<HTMLHeadingElement | null>;
  now: number;
  unpairing: Unpair;
}) {
  const { close, isOpen } = asked;
  const isLeft = isMoot || system !== target?.name;
  useEffect(() => {
    if (isOpen && isLeft) {
      close(heading);
    }
  }, [close, heading, isLeft, isOpen]);
  if (target === undefined) {
    return null;
  }
  const { name } = target;
  return (
    <Confirmation
      asked={asked}
      changes={changesOf(target, now)}
      confirm={`Unpair ${name}`}
      onConfirm={async () => {
        await select(name, { isOpening: false });
        return unpair(target);
      }}
      operation="unpair_system"
      returnTo={heading}
      stays={staysOf(target)}
      title={`Unpair ${name}?`}
    >
      This does not stop or remove the Collector on {name}. Do that on {name} itself.
    </Confirmation>
  );
}
