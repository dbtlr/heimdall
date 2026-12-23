import { RetentionPreviewSchema } from '@heimdall/schema';
import type { RetentionField, RetentionPreview } from '@heimdall/schema';
import { useEffect, useEffectEvent, useRef, useState } from 'react';

import { useOperator } from '../components/operator.tsx';

// How long a draft rests before it is previewed, so typing 30 does not ask about 3.
const REST_MS = 250;

export type Previewed =
  | { kind: 'failed' }
  | { kind: 'none' }
  | { kind: 'ready'; preview: RetentionPreview }
  | { kind: 'waiting' };

// What the Hub says that keeping `field` for `days` would delete, asked again when
// the draft or the stored version changes. `again` asks at once and answers it, for a
// question that must rest on fresh counts.
export const useRetentionPreview = (
  field: RetentionField,
  { days, version }: { days: number | undefined; version: number | null },
) => {
  const { read } = useOperator();
  const key = days === undefined ? undefined : `${field} ${String(days)} ${String(version)}`;
  const [held, setHeld] = useState<{ key: string; preview: RetentionPreview | undefined }>();
  const latest = useRef(key);
  latest.current = key;
  // An answer to a draft that was typed over is dropped.
  const again = async (): Promise<RetentionPreview | undefined> => {
    if (key === undefined) {
      return undefined;
    }
    const preview = await read(
      `/retention-preview?${field}=${String(days)}`,
      RetentionPreviewSchema,
    );
    if (latest.current === key) {
      setHeld({ key, preview });
    }
    return preview;
  };
  const ask = useEffectEvent(() => {
    void again();
  });
  useEffect(() => {
    if (key === undefined) {
      return undefined;
    }
    const timer = setTimeout(ask, REST_MS);
    return () => clearTimeout(timer);
  }, [key]);
  let previewed: Previewed = { kind: 'none' };
  if (key !== undefined) {
    if (held?.key !== key) {
      previewed = { kind: 'waiting' };
    } else {
      previewed =
        held.preview === undefined ? { kind: 'failed' } : { kind: 'ready', preview: held.preview };
    }
  }
  return { again, previewed };
};
