import type { ChangeRecord } from '@heimdall/schema';
import { useRouter } from '@tanstack/react-router';

import type { Change } from './operator.ts';
import { refusalOf } from './setting-refusal.ts';
import type { SettingRefusal } from './setting-refusal.ts';
import { useHubChange } from './use-hub-change.ts';

export type SettingSent<T, Draft> =
  | { answer: T; kind: 'done' }
  | { kind: 'refused'; refusal: SettingRefusal<Draft> };

// Sends the change that a draft of Hub settings came to, and answers once the page shows what the Hub
// holds after it. After a refusal too: the Hub knows something that the page does
// not.
export const useSettingChange = <Draft>() => {
  const change = useHubChange();
  const router = useRouter();
  return async <T extends { change: ChangeRecord | null }>(
    draft: Draft,
    request: Change<T>,
  ): Promise<SettingSent<T, Draft>> => {
    const sent = await change(request);
    if (sent.kind === 'done') {
      return sent;
    }
    if (sent.kind === 'refused') {
      await router.invalidate();
    }
    return { kind: 'refused', refusal: refusalOf(sent, draft) };
  };
};
