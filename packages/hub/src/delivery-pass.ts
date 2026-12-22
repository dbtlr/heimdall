import type { SQL } from 'bun';

import { unreadableText } from './delivery-settings.ts';
import type { DeliverySettings, OpenedDelivery } from './delivery-settings.ts';
import { clearFailingRun, deliverAlerts } from './delivery.ts';
import type { RunningSettingsOf } from './stored-settings.ts';

// The pass cannot send anything until somebody acts, whatever has come due.
class CannotDeliverError extends Error {
  override name = 'CannotDeliverError';
}

// `serve`'s delivery pass. It always runs, and acts on the delivery settings in
// use once it holds the delivery lock, so delivery turns on, off, or to another channel between two
// passes. A pass that cannot send fails, which the dashboard shows as failing
// delivery. `isNews` is false for such a failure that repeats, so it is logged once.
export const deliveryPass = ({
  log,
  now,
  open,
  running,
  sql,
}: {
  // Told where alerts go, and when that changes.
  log: (message: string) => void;
  now: () => number;
  open: (settings: DeliverySettings) => Promise<OpenedDelivery>;
  running: RunningSettingsOf<DeliverySettings>;
  sql: SQL;
}) => {
  let logged: string | undefined;
  let failed: string | undefined;
  const say = (message: string) => {
    if (message !== logged) {
      logged = message;
      log(message);
    }
  };
  return {
    isNews: (error: unknown): boolean => {
      if (!(error instanceof CannotDeliverError)) {
        return true;
      }
      const isNew = error.message !== failed;
      failed = error.message;
      return isNew;
    },
    run: (): Promise<void> =>
      deliverAlerts(sql, async () => {
        // So no pass starts on settings older than the ones stored.
        await running.refresh();
        const inForce = running.inForce();
        if ('why' in inForce) {
          throw new CannotDeliverError(`The delivery settings are not loaded. ${inForce.why}`);
        }
        const opened = await open(inForce.value);
        if (opened.kind === 'unreadable') {
          throw new CannotDeliverError(unreadableText(opened.secrets));
        }
        failed = undefined;
        if (opened.kind !== 'ready') {
          say(opened.kind === 'off' ? 'Alert delivery is off.' : 'Alert delivery is not set up.');
          await clearFailingRun(sql);
          return undefined;
        }
        const { dashboard, host, send } = opened;
        say(`Delivering alerts through ${host}.`);
        return { dashboard, now: now(), send };
      }),
  };
};
