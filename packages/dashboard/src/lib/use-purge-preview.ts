import { SystemPurgePreviewSchema } from '@heimdall/schema';
import type { SystemPurgePreview } from '@heimdall/schema';
import { useEffect, useEffectEvent, useState } from 'react';

import { useOperator } from '../components/operator.tsx';

// What the Hub says a purge of `system` would delete. `again` asks and answers it, or
// undefined if the Hub gave none. It is asked again whenever `watched` changes while
// the preview is shown.
export const usePurgePreview = (
  system: string,
  { isShown, watched }: { isShown: boolean; watched: string | undefined },
) => {
  const { read } = useOperator();
  const [preview, setPreview] = useState<SystemPurgePreview>();
  const again = async (): Promise<SystemPurgePreview | undefined> => {
    const answer = await read(`/system-purge-preview?system=${system}`, SystemPurgePreviewSchema);
    if (answer !== undefined) {
      setPreview(answer);
    }
    return answer;
  };
  const refresh = useEffectEvent(() => {
    if (isShown) {
      void again();
    }
  });
  useEffect(() => {
    refresh();
  }, [watched]);
  return { again, preview };
};
