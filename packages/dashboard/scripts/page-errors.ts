import type { ConsoleMessage } from 'playwright-core';

// Whether a console message is the browser reporting that the page could not
// ask the Hub who it is. The seeded dashboard has no Hub, so every page logs it.
export const isMissingHub = (message: ConsoleMessage) =>
  message.location().url.endsWith('/api/v1/operator/self') && message.text().includes('502');
