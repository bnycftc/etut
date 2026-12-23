import { useEffect, useState } from 'react';

/** Longer than the gap of a double tap, too short to be in the way of a real next tap. */
const SETTLE_MS = 400;

/**
 * True from the render in which `state` (compared with `===`) changes until `SETTLE_MS` later:
 * other controls have just taken the place of the tapped one, and the second tap of a double tap
 * must not press them.
 */
export function useSettling<T extends string | boolean>(state: T): boolean {
  const [settled, setSettled] = useState(state);
  const settling = settled !== state;
  useEffect(() => {
    if (!settling) return;
    const id = setTimeout(() => setSettled(state), SETTLE_MS);
    return () => clearTimeout(id);
  }, [settling, state]);
  return settling;
}
