import { Link } from '@tanstack/react-router';

import { deliveryFailingShown } from '../lib/fleet.ts';
import { formatDated } from '../lib/time.ts';
import type { ConditionDetail } from '../server/condition-detail-types.ts';
import { InZone } from './date-time.tsx';

// What became of a Condition's alerts, in words of their own: each push and
// its recovery, the System's silence, which holds delivery only, and failed
// delivery, which belongs to the Hub and links to Hub status. Nothing when
// there is nothing to say.
export function ConditionDeliveryBody({
  delivery,
  now,
  system,
  timeZone,
}: {
  delivery: ConditionDetail['delivery'];
  now: number;
  system: string;
  timeZone: string;
}) {
  const { alerts, silencedUntil } = delivery;
  const failingSince = deliveryFailingShown({ deliveryFailingSince: delivery.failingSince, now });
  if (alerts.length === 0 && silencedUntil === undefined && failingSince === undefined) {
    return null;
  }
  const when = (at: number) => formatDated(at, now, timeZone);
  return (
    <section className="mt-6 min-w-0 text-sm">
      <h2 className="mb-1 text-base font-semibold">Delivery</h2>
      <ul className="space-y-1">
        {alerts.map(({ pushedAt, recoveredAt }, index) => (
          // The read orders pushes at one time by the Hub's recording order.
          // oxlint-disable-next-line react/no-array-index-key
          <li key={`${String(pushedAt)}-${String(index)}`}>
            Alert pushed {when(pushedAt)},{' '}
            {recoveredAt === undefined ? 'no recovery sent' : `recovery sent ${when(recoveredAt)}`}
          </li>
        ))}
        {silencedUntil !== undefined && (
          <li>
            Silenced until {when(silencedUntil)}. The silence holds delivery for {system}. The
            Condition stays visible.
          </li>
        )}
        {failingSince !== undefined && (
          <li>
            Alert delivery failing since {when(failingSince)}.{' '}
            <Link className="text-link hover:underline" to="/hub">
              Hub status
            </Link>
          </li>
        )}
      </ul>
    </section>
  );
}

export function ConditionDelivery(props: {
  delivery: ConditionDetail['delivery'];
  now: number;
  system: string;
}) {
  return <InZone>{(timeZone) => <ConditionDeliveryBody {...props} timeZone={timeZone} />}</InZone>;
}
