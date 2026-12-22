// Test support: the delivery settings of a Hub as the page reads them.
import type { SecretState, StoredDelivery } from '@heimdall/schema';

import type { HubSettingsPage } from '../server/hub-settings-page.ts';
import type { DeliveryRead } from './delivery-draft.ts';
import { DESK, NOW, pageOf } from './limit-testing.ts';

export { NOW } from './limit-testing.ts';

export type Delivery = {
  dashboard: string;
  manager: string | null;
  on: boolean;
  server: string;
  setAt: string;
  setBy: StoredDelivery['setBy'];
  token: SecretState;
  topic: SecretState;
};

const START: Delivery = {
  dashboard: 'https://heimdall.example',
  manager: null,
  on: true,
  server: 'https://ntfy.example',
  setAt: '2026-12-02T09:00:00.000Z',
  setBy: DESK,
  token: 'set',
  topic: 'set',
};

// Delivery that the Hub uses as it is stored, changed by `settings`. `over` changes
// the read itself, such as for a version it has not taken up.
export const deliveryOf = (
  settings: Partial<Delivery> = {},
  over: Partial<DeliveryRead> = {},
): DeliveryRead => {
  const { dashboard, manager, on, server, setAt, setBy, token, topic } = { ...START, ...settings };
  const stored = (
    field: StoredDelivery['field'],
    value: StoredDelivery['value'],
    by: string | null = null,
  ): StoredDelivery => ({ field, manager: by, origin: 'set', setAt, setBy, value });
  return {
    dashboard,
    failingSince: null,
    lastPushAt: '2026-12-21T21:14:00.000Z',
    notPushed: 0,
    on,
    openDeliveries: 0,
    server,
    source: 'stored',
    state: on ? 'current' : 'off',
    stored: [
      stored('channel.server', server, manager),
      stored('channel.token', token, manager),
      stored('channel.topic', topic, manager),
      stored('dashboard', dashboard),
      stored('on', on),
    ],
    token,
    topic,
    unreadable: [],
    version: {
      activeSince: '2026-12-22T14:36:00.000Z',
      activeVersion: 3,
      problem: null,
      startupIgnored: false,
      state: 'active',
      storedVersion: 3,
    },
    ...over,
  };
};

// Delivery that nobody has set up.
export const notSetUp = (): DeliveryRead =>
  deliveryOf(
    {},
    {
      dashboard: null,
      lastPushAt: null,
      on: false,
      server: null,
      state: 'not_set_up',
      stored: [],
      token: 'not_set',
      topic: 'not_set',
      version: { ...deliveryOf().version, activeVersion: 1, storedVersion: 1 },
    },
  );

export const deliveryPage = (delivery: DeliveryRead = deliveryOf()): HubSettingsPage => {
  const page = pageOf([]);
  return { ...page, read: { ...page.read, delivery, now: NOW } };
};
