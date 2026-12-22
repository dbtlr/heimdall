import { useRouter } from '@tanstack/react-router';
import { useCallback, useEffect, useRef } from 'react';

// Whether the person is still on this page and not on the way to another. Ask
// it once an answer comes, before moving them or their focus.
export const useIsHere = (): (() => boolean) => {
  const { stores } = useRouter();
  const isMounted = useRef(false);
  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);
  return useCallback(() => {
    const resolved = stores.resolvedLocation.get();
    return (
      isMounted.current &&
      (resolved === undefined || resolved.pathname === stores.location.get().pathname)
    );
  }, [stores]);
};
