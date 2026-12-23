/**
 * Whether a typed count cannot take another digit and stay within `questions`, so the exam form
 * can move focus to the next field. Never true while deleting.
 */
export function entryComplete(previous: string, next: string, questions: number): boolean {
  if (!/^\d+$/.test(next)) return false;
  const added = next.length > previous.length;
  const replaced =
    previous.length > 0 && next.length === 1 && next !== previous && !previous.startsWith(next);
  if (!added && !replaced) return false;
  return next === '0' || Number(next) * 10 > questions;
}
