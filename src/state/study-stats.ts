/**
 * Loads the stored sessions that the home screen and the weekly summary need and feeds them to
 * the domain rules (totals, "dünkü sen" comparison, streak). Glue only: no rules here.
 */

import { useRef } from 'react';

import { compareWithPast, type SelfComparison } from '../domain/compare';
import { activeSpan, dailyTotals, isStudyDay, pastDayTotals, type SessionSpan } from '../domain/daily-totals';
import { addDays, DAY_MS, type DayKey, dayStartMs, istanbulDayKey, lastDays } from '../domain/istanbul-day';
import { questionTotals } from '../domain/questions';
import {
  computeStreak,
  goalMet,
  type GoalOf,
  goalOfDay,
  STREAK_LOOKBACK_DAYS,
  type StreakResult,
  weekStartOf,
} from '../domain/streak';
import { subjectsByRecency } from '../domain/subjects';
import type { ActiveSession } from '../domain/timer';
import { loadDailyGoal, loadDailyGoalHistory } from '../storage/kv';
import { sessionsOverlapping } from '../storage/sessions';
import { useAppState, useStored } from './app-state';

export interface StudyStats {
  today: DayKey;
  todayTotal: number;
  todayManual: number;
  /** Questions of today's sessions, if the student gave any (`questions.ts`); 0 = none given. */
  todayQuestions: number;
  comparison: SelfComparison;
  /** Daily goal in minutes (the one set last); `null` = none. */
  goal: number | null;
  /** The goal today is judged by (`goalOf(today)`): the old one after a raise that starts tomorrow. */
  todayGoal: number | null;
  /** The goal each day is judged by (`goalOfDay`); `null` without a goal. */
  goalOf: GoalOf | null;
  streak: StreakResult | null;
  /** Days studied (`isStudyDay`) in the streak window (today included); for the backup reminder. */
  studyDays: number;
  /** Subjects of the stored sessions in the streak window, most recently studied first. */
  recentSubjects: readonly string[];
}

export function useStudyStats(now: number): StudyStats {
  // Out of the React Compiler like useStored: the streak cache below is a ref read and written
  // during render, which must run exactly as written.
  'use no memo';
  const { active, dataVersions } = useAppState();
  const today = istanbulDayKey(now);
  // The 400 days are read again only when sessions change (or a new day starts): a topic mark, a
  // mock exam or a setting reloads none of them. The goal is a read of its own.
  const stored = useStored(`${today}|${dataVersions.sessions}`, () => {
    const todayStart = dayStartMs(today);
    const sessions = sessionsOverlapping(
      dayStartMs(addDays(today, -STREAK_LOOKBACK_DAYS)),
      todayStart + DAY_MS,
    );
    // Past days do not change while the screen is open; computed once per day/data change.
    const past = new Map(
      dailyTotals(sessions, lastDays(todayStart - 1, STREAK_LOOKBACK_DAYS)).map((t) => [t.day, t.totalMs]),
    );
    const recentFrom = dayStartMs(weekStartOf(today)) - 7 * DAY_MS;
    let pastStudyDays = 0;
    for (const ms of past.values()) if (isStudyDay(ms)) pastStudyDays++;
    // A running session has no count yet: today's questions change only with the stored data.
    const todayQuestions = questionTotals(sessions, [today]).total;
    return {
      past,
      pastStudyDays,
      todayQuestions,
      recent: sessions.filter((s) => s.endedAt > recentFrom),
      recentSubjects: subjectsByRecency(sessions),
    };
  });
  const goal = useStored(`goal|${dataVersions.settings}`, loadDailyGoal);
  const goalHistory = useStored(`goalHistory|${dataVersions.settings}`, loadDailyGoalHistory);
  const goalOf = goal === null ? null : goalOfDay(goalHistory, goal, today);
  const todayGoal = goalOf === null ? null : goalOf(today);

  const spans: SessionSpan[] = [...stored.recent];
  const running = active === null ? null : activeSpan(active, now);
  if (running !== null) spans.push(running);
  const todayTotal = dailyTotals(spans, [today])[0].totalMs;
  const todayManual = dailyTotals(
    spans.filter((s) => s.source === 'manual'),
    [today],
  )[0].totalMs;
  // A running session that started before midnight counts towards the day it started on.
  const runningPast = running === null ? null : pastDayTotals([running], today);
  // The streak walks 400 days back. While the clock ticks only today's total changes, and the
  // streak depends on it only through "goal met today": recompute when that (or the data) changes.
  const todayMet = todayGoal !== null && goalMet(todayTotal, todayGoal);
  const runningPastKey = runningPast === null ? '' : JSON.stringify([...runningPast]);
  const streakKey = `${today}|${goal}|${todayGoal}|${todayMet}|${runningPastKey}`;
  const streakCache = useRef<{ stored: unknown; history: unknown; key: string; value: StreakResult | null } | null>(
    null,
  );
  let streak: StreakResult | null;
  if (
    streakCache.current?.stored === stored &&
    streakCache.current.history === goalHistory &&
    streakCache.current.key === streakKey
  ) {
    streak = streakCache.current.value;
  } else {
    streak =
      goalOf === null
        ? null
        : computeStreak(
            (day) =>
              day === today
                ? todayTotal
                : (stored.past.get(day) ?? 0) + (runningPast?.get(day) ?? 0),
            today,
            goalOf,
          );
    streakCache.current = { stored, history: goalHistory, key: streakKey, value: streak };
  }

  const studyDays = stored.pastStudyDays + (isStudyDay(todayTotal) ? 1 : 0);
  return {
    today,
    todayTotal,
    todayManual,
    todayQuestions: stored.todayQuestions,
    comparison: compareWithPast(spans, now),
    goal,
    todayGoal,
    goalOf,
    streak,
    studyDays,
    recentSubjects: stored.recentSubjects,
  };
}

/**
 * Today's study time at `now` (saved sessions that started today and the running one), read at a
 * tap: the goal setting needs it to know whether today's goal is already met (`withGoalChange`).
 */
export function studiedToday(active: ActiveSession | null, now: number): number {
  const today = istanbulDayKey(now);
  const spans: SessionSpan[] = sessionsOverlapping(dayStartMs(today), dayStartMs(today) + DAY_MS);
  if (active !== null) spans.push(activeSpan(active, now));
  return dailyTotals(spans, [today])[0].totalMs;
}
