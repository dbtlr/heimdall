import { createServerFn } from '@tanstack/react-start';

import { database } from './database.ts';
import { readHubSettingsPage } from './hub-settings-page.ts';

// The Hub settings page's read. `system` narrows what the page shows of the
// Condition limits. Undefined when it names a System the Hub does not know.
export const getHubSettings = createServerFn({ method: 'GET' })
  .validator(
    ({ model, section, system }: { model?: unknown; section?: unknown; system?: unknown }) => ({
      hasReach: section === 'retention',
      model: typeof model === 'string' && model !== '' ? model.slice(0, 256) : undefined,
      system: typeof system === 'string' && system !== '' ? system : undefined,
    }),
  )
  .handler(async ({ data }) => readHubSettingsPage(await database(), { now: Date.now(), ...data }));
