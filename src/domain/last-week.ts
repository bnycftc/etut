/**
 * "Geçen haftan": the finished week on the timer screen. Weeks start on Monday, so the week that
 * ended on Sunday can be looked at (and shared) on Monday and Tuesday. Own numbers only.
 */

import { weeklySummary } from './compare';
import type { SessionSpan } from './daily-totals';
import { addDays, type DayKey, istanbulWeekday } from './istanbul-day';
import { type GoalOf, weekStartOf } from './streak';

/** The card shows whole minutes: less than one is nothing to show, for a week and for a difference. */
const MIN_MS = 60_000;

/** Monday of the week before the one `today` is in. */
export function lastWeekStart(today: DayKey): DayKey {
  return addDays(weekStartOf(today), -7);
}

/**
 * The week (its Monday) the card is about: last week on Monday and Tuesday, unless the student
 * closed the card of that week (`closedWeek`); `null` = no card.
 */
export function lastWeekToShow(today: DayKey, closedWeek: DayKey | null): DayKey | null {
  const weekStart = lastWeekStart(today);
  return istanbulWeekday(today) <= 1 && weekStart !== closedWeek ? weekStart : null;
}

export interface LastWeek {
  totalMs: number;
  /** Against the week before it; `null` when that week is empty or the difference is under a minute. */
  changeMs: number | null;
  /** Days on which the goal of that day was met; `null` without a goal. */
  goalDays: number | null;
  topSubjectId: string;
}

/** `spans` must cover `weekStart`'s week and the one before it. `null` = under a minute of study. */
export function lastWeekRecap(spans: SessionSpan[], weekStart: DayKey, goalOf: GoalOf | null): LastWeek | null {
  const week = weeklySummary(spans, weekStart, goalOf);
  if (week.totalMs < MIN_MS) return null;
  const beforeMs = weeklySummary(spans, addDays(weekStart, -7), null).totalMs;
  const changeMs = week.totalMs - beforeMs;
  return {
    totalMs: week.totalMs,
    changeMs: beforeMs < MIN_MS || Math.abs(changeMs) < MIN_MS ? null : changeMs,
    goalDays: week.goalDays,
    topSubjectId: week.bySubject[0].subjectId,
  };
}
