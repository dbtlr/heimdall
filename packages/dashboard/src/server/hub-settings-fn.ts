import type { HubSettingsRead } from '@heimdall/schema';
import { createServerFn } from '@tanstack/react-start';

import { database } from './database.ts';
import { readHubSettings } from './hub-settings.ts';

export type HubSettingsPage = {
  read: HubSettingsRead;
  // Every System the limits picker offers: each paired System and each that
  // has limits of its own.
  systems: string[];
};

// The Hub settings page's read, narrowed to one System's limits when `system`
// names one. Undefined when it names a System the Hub does not know.
export const getHubSettings = createServerFn({ method: 'GET' })
  .validator(({ system }: { system?: unknown }) => ({
    system: typeof system === 'string' && system !== '' ? system : undefined,
  }))
  .handler(async ({ data }): Promise<HubSettingsPage | undefined> => {
    const sql = await database();
    const read = await readHubSettings(sql, {
      now: Date.now(),
      query: data.system === undefined ? {} : { system: data.system },
    });
    if (read === undefined) {
      return undefined;
    }
    const rows: { system: string }[] = await sql`
      SELECT system FROM paired_systems
      UNION SELECT system FROM condition_limits WHERE system <> ''
      ORDER BY system`;
    return { read, systems: rows.map((row) => row.system) };
  });
