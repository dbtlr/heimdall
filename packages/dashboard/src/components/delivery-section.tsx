import type { HubSettingsRead } from '@heimdall/schema';
import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';

import { CHANNEL, isTestBesideOutcome, useDeliveryDraft } from '../lib/delivery-draft.ts';
import type { DeliveryRead } from '../lib/delivery-draft.ts';
import { originsOf } from '../lib/delivery-words.ts';
import { deliveryNotices } from '../lib/hub-settings.ts';
import { controlState } from '../lib/operator.ts';
import { useDesktopWide } from '../lib/use-desktop-wide.ts';
import { cn } from '../lib/utils.ts';
import { DateTime } from './date-time.tsx';
import { DeliveryInspector } from './delivery-inspector.tsx';
import { CHANGE_DELIVERY, Literal, Reading, SecretText } from './delivery-parts.tsx';
import { DeliveryTest } from './delivery-test.tsx';
import { useOperator } from './operator.tsx';
import { InspectorRow, ListInspector } from './patterns/list-inspector.tsx';
import { OutcomeLine } from './patterns/outcome-line.tsx';
import { notApplied, SourceLabel } from './patterns/source-label.tsx';
import { StatusLabel } from './patterns/status-label.tsx';

const ANCHOR = 'delivery-channel';

const ms = (at: string | null) => (at === null ? undefined : Date.parse(at));

// How the alerts are doing, never how a test did.
function DeliveryState({ now, read }: { now: number; read: DeliveryRead }) {
  const failing = ms(read.failingSince);
  switch (read.state) {
    case 'failing': {
      return (
        <StatusLabel mark="warning">
          Failing
          {failing !== undefined && (
            <>
              {' '}
              since <DateTime at={failing} format="when" now={now} />
            </>
          )}
        </StatusLabel>
      );
    }
    case 'cannot_send': {
      return <StatusLabel mark="warning">Cannot send</StatusLabel>;
    }
    case 'current': {
      return <StatusLabel mark="up">Current</StatusLabel>;
    }
    case 'off': {
      return <span className="text-muted-foreground">Off</span>;
    }
    case 'not_set_up': {
      return <span className="text-muted-foreground">Not set up</span>;
    }
    default: {
      return <StatusLabel mark="unknown">Unknown</StatusLabel>;
    }
  }
}

// The channel's values in use. A lock is on each value it covers; origins stand
// under them once for all the values they share.
function ChannelValues({ read }: { read: DeliveryRead }) {
  if (read.server === null) {
    return (
      <p className="text-muted-foreground">
        {read.state === 'unknown' ? 'Unknown' : 'Alerts show only on this dashboard.'}
      </p>
    );
  }
  const labelOf = (...fields: Parameters<typeof originsOf>[1]) =>
    originsOf(read, fields)
      .filter(({ manager }) => manager !== undefined)
      .map((origin) => <SourceLabel key={origin.manager} {...origin} />);
  const open = (['channel.server', 'channel.topic', 'channel.token', 'dashboard'] as const).filter(
    (field) => read.stored.some((each) => each.field === field && each.manager === null),
  );
  return (
    <>
      <Reading label="Server">
        <Literal>{read.server}</Literal> {labelOf('channel.server')}
      </Reading>
      <Reading label="Topic">
        <SecretText isUnreadable={read.unreadable.includes('topic')} state={read.topic} />{' '}
        {labelOf('channel.topic')}
      </Reading>
      <Reading label="Access token">
        <SecretText isUnreadable={read.unreadable.includes('token')} state={read.token} />{' '}
        {labelOf('channel.token')}
      </Reading>
      {read.dashboard !== null && (
        <Reading label="Links open">
          <Literal>{read.dashboard}</Literal> {labelOf('dashboard')}
        </Reading>
      )}
      <p className="flex flex-wrap gap-1">
        {read.source === 'stored' ? (
          originsOf(read, open).map((origin) => (
            <SourceLabel key={`${origin.of ?? ''} ${origin.source}`} {...origin} />
          ))
        ) : (
          <SourceLabel source={read.source} />
        )}
      </p>
    </>
  );
}

// A way back to the list from the channel's page.
const back = (children: ReactNode, className: string) => (
  <Link
    className={className}
    hash={ANCHOR}
    params={{ section: 'delivery' }}
    search={{}}
    to="/hub/settings/$section"
  >
    {children}
  </Link>
);

// Alert delivery: the one channel, and an inspector for it.
export function DeliverySection({
  item,
  read: { delivery: read, now: at },
}: {
  item: string | undefined;
  read: HubSettingsRead;
}) {
  const now = Date.parse(at);
  const isOpen = item === CHANNEL;
  const wide = useDesktopWide();
  const { access } = useOperator();
  const { drafted, isSetup, outdated, task } = useDeliveryDraft(read);
  const isDrafting =
    drafted.length + outdated.length > 0 && controlState(access, CHANGE_DELIVERY) !== 'hidden';
  let draft: string | undefined;
  if (isDrafting) {
    draft = isSetup ? 'Not applied' : notApplied(drafted.length + outdated.length);
  }
  const lastPush = ms(read.lastPushAt);
  return (
    <ListInspector
      inspector={
        <DeliveryInspector
          back={back('‹ Delivery', 'flex min-h-11 w-fit items-center text-sm text-link')}
          backAfter={back(
            '‹ Back to Delivery',
            'inline-flex min-h-11 items-center text-sm text-link',
          )}
          now={now}
          read={read}
        />
      }
      isOpen={isOpen}
      list={
        <section aria-label="Delivery" className="overflow-hidden rounded-xl border card-surface">
          <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-2 lg:min-h-16">
            <h2 className="text-base font-semibold max-lg:hidden">Delivery</h2>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] max-lg:w-full max-lg:justify-between">
              <DeliveryState now={now} read={read} />
              {read.server !== null && (
                <Link
                  activeOptions={{ exact: true }}
                  className="inline-flex min-h-11 items-center text-link"
                  to="/hub"
                >
                  View delivery
                </Link>
              )}
            </div>
          </header>
          {deliveryNotices(read.version).map(({ key, text }) => (
            <p className="border-t px-4 py-3 text-[13px]" key={key}>
              <StatusLabel mark="warning">{text}</StatusLabel>
            </p>
          ))}
          <ul>
            <InspectorRow
              draft={draft}
              isShowing
              link={(props) => (
                <Link
                  {...props}
                  aria-current={isOpen || wide === true ? 'true' : undefined}
                  id={ANCHOR}
                  params={{ section: 'delivery' }}
                  // A phone opens the channel as a page, from the top.
                  resetScroll={wide !== true}
                  search={{ item: CHANNEL }}
                  to="/hub/settings/$section"
                >
                  ntfy channel
                </Link>
              )}
            >
              <ChannelValues read={read} />
              {read.version.state === 'pending' && read.version.problem === null && (
                <OutcomeLine outcome={{ kind: 'working', text: 'A change is pending' }} />
              )}
            </InspectorRow>
          </ul>
          {read.server !== null && (
            <div className="space-y-1 border-t px-4 py-3 text-[13px]">
              <Reading label="Not pushed">
                {read.notPushed === 0
                  ? 'None'
                  : `${String(read.notPushed)} ${read.notPushed === 1 ? 'alert' : 'alerts'}`}
              </Reading>
              <Reading label="Last push">
                {lastPush === undefined ? (
                  'None yet'
                ) : (
                  <DateTime at={lastPush} format="when" now={now} />
                )}
              </Reading>
            </div>
          )}
          <DeliveryTest
            className={cn(isTestBesideOutcome(read, task) && 'lg:hidden')}
            delivery={read}
            isDrafting={isDrafting}
          />
        </section>
      }
    />
  );
}
