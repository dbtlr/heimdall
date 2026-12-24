import type { HubSettingsRead } from '@heimdall/schema';
import { useCallback, useEffect, useState } from 'react';

import { notify } from '../components/patterns/notice.tsx';
import type { Outcome } from '../components/patterns/outcome-line.tsx';

type Said = Pick<Outcome, 'detail' | 'text'>;

// Says in a notice what a change to a Hub setting came to, once the Hub's own record
// names the version it made: until then the change is pending, which the page says. A
// change whose page is left before that goes unsaid. A later change `about` the same
// setting replaces the notice of the one before.
export const useMadeNotice = (
  {
    activeVersion,
    state,
  }: Pick<HubSettingsRead['conditionLimits']['version'], 'activeVersion' | 'state'>,
  about: string,
) => {
  const [made, setMade] = useState<{ said: Said; version: number }>();
  useEffect(() => {
    if (made !== undefined && state !== 'pending' && activeVersion === made.version) {
      notify({ ...made.said, kind: 'done' }, { about });
      setMade(undefined);
    }
  }, [about, activeVersion, made, state]);
  return useCallback((said: Said, version: number) => setMade({ said, version }), []);
};
