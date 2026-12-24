import { SystemUnpairedSchema } from '@heimdall/schema';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import type { ReactNode, RefObject } from 'react';

import type { Sent } from '../lib/operator.ts';
import { unpairingText } from '../lib/unpairing.ts';
import type { Unpairing } from '../lib/unpairing.ts';
import { cn } from '../lib/utils.ts';
import type { CollectorRow, CollectorsRead } from '../server/collectors-types.ts';
import { DateTime } from './date-time.tsx';
import { OperatorControl, useOperator } from './operator.tsx';
import { Confirmation, useConfirmation } from './patterns/confirmation.tsx';
import { OutcomeLine } from './patterns/outcome-line.tsx';
import { BUTTON_LOOKS } from './ui/button-look.ts';

// The page's last unpairing, and the call that asks for one. It is about the
// System on screen, so choosing another forgets it. It is kept from the moment
// the Hub is asked, so a System that leaves with the change stays on screen, and
// it says what came of it, except for a refusal, which the question shows.
export const useUnpairing = (selected: string | undefined) => {
  const { send } = useOperator();
  const [last, setLast] = useState<Unpairing>();
  const current = last?.system === selected ? last : undefined;
  if (current !== last) {
    setLast(current);
  }
  const unpair = async (system: string, pairingId: string): Promise<Sent<unknown>> => {
    setLast({ outcome: 'asked', pairingId, system });
    const sent = await send({
      answers: SystemUnpairedSchema,
      method: 'DELETE',
      path: `/pairings/${pairingId}`,
    });
    if (sent.kind === 'refused') {
      setLast(undefined);
      return sent;
    }
    const answered = sent.kind === 'done' && sent.answer.change !== null ? 'done' : 'nothing';
    setLast({ outcome: sent.kind === 'unknown' ? 'unknown' : answered, pairingId, system });
    return { answer: undefined, kind: 'done' };
  };
  return { last: current, unpair };
};

// What came of the unpairing, at the top of the System it was about.
export function UnpairedLine({
  last,
  read,
}: {
  last: Unpairing | undefined;
  read: CollectorsRead;
}) {
  const said = last === undefined ? undefined : unpairingText(last, read);
  const hasHistory = read.collectors.some(
    ({ name, pairingId }) => name === last?.system && pairingId === undefined,
  );
  return (
    <OutcomeLine
      className="not-empty:pt-1"
      outcome={
        said && {
          ...said,
          ...(hasHistory && {
            detail: (
              <>
                If its Collector still runs, stop it on {last?.system} with{' '}
                <code className="font-mono text-[12.5px] wrap-anywhere" translate="no">
                  heimdall-collector service uninstall
                </code>
                .{' '}
                <Link
                  className="flex min-h-11 w-fit items-center text-sm text-link hover:underline"
                  params={{ name: last?.system ?? '' }}
                  to="/systems/$name"
                >
                  View its history
                </Link>
              </>
            ),
          }),
        }
      }
    />
  );
}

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

// The last part of a paired System's inspector: it asks once, then ends the
// pairing the question was about, and never one that replaced it meanwhile.
// `card` is the look of a part of the inspector. A reader sees nothing.
export function UnpairSystem({
  card,
  heading,
  now,
  onConfirm,
  row,
}: {
  card: string;
  heading: RefObject<HTMLHeadingElement | null>;
  now: number;
  onConfirm: (pairingId: string) => Promise<Sent<unknown>>;
  row: CollectorRow;
}) {
  const asked = useConfirmation();
  const [target, setTarget] = useState<string>();
  const { name, pairingId } = row;
  const part = cn(card, 'mt-3 px-4 py-4 sm:px-5 lg:mt-0');
  return (
    <div className={cn(asked.isOpen && part)}>
      <Confirmation
        asked={asked}
        changes={changesOf(row, now)}
        confirm={`Unpair ${name}`}
        onConfirm={() => onConfirm(target ?? '')}
        returnTo={heading}
        stays={staysOf(row)}
        title={`Unpair ${name}?`}
      >
        This does not stop or remove the Collector on {name}. Do that on {name} itself.
      </Confirmation>
      {!asked.isOpen && pairingId !== undefined && (
        <OperatorControl operation="unpair_system">
          {(blocked) => (
            <div className={part}>
              <button
                {...asked.trigger}
                className={cn(BUTTON_LOOKS.quiet, 'wrap-anywhere max-sm:w-full')}
                disabled={blocked !== undefined}
                onClick={() => {
                  setTarget(pairingId);
                  asked.trigger.onClick();
                }}
              >
                Unpair {name}
              </button>
            </div>
          )}
        </OperatorControl>
      )}
    </div>
  );
}
