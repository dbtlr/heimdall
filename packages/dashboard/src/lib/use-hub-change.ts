import { useRouter } from '@tanstack/react-router';

import { useOperator } from '../components/operator.tsx';
import { rereadPage } from './reread-page.ts';

// `send`, which also waits until the page has read what the Hub holds after the
// change. A form that closes on its answer then closes onto the new value, or, when
// that read failed, onto the earlier readings, and the page says so.
export const useHubChange = (): ReturnType<typeof useOperator>['send'] => {
  const { send } = useOperator();
  const router = useRouter();
  return async (change) => {
    const sent = await send(change);
    if (sent.kind !== 'refused') {
      await rereadPage(router);
    }
    return sent;
  };
};
