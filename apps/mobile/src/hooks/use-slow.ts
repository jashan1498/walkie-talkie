import { useEffect, useState } from 'react';

/** True once `active` has stayed true for `ms`: for "this is taking a while" hints. */
export function useSlow(active: boolean, ms = 3000): boolean {
  const [timedOut, setTimedOut] = useState(false);
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => setTimedOut(true), ms);
    return () => {
      clearTimeout(timer);
      setTimedOut(false);
    };
  }, [active, ms]);
  return active && timedOut;
}
