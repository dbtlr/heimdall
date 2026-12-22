import { useRouter } from '@tanstack/react-router';

import { useOperator } from '../components/operator.tsx';

// `send`, which also waits until the page shows what the Hub holds after the
// change. A form that closes on its answer then never shows the old value.
export const useHubChange = (): ReturnType<typeof useOperator>['send'] => {
  const { send } = useOperator();
  const router = useRouter();
  return async (change) => {
    const sent = await send(change);
    if (sent.kind !== 'refused') {
      await router.invalidate();
    }
    return sent;
  };
};
