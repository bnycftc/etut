/**
 * Glue for the weekly study plan (`domain/study-plan.ts`): the student's weekly availability is
 * kept in the small key-value store (deleted with "Tüm verileri sil", part of the backup file since
 * version 3, kept in the demo store in demo mode via `kvStore()`); the plan itself is never stored,
 * it is computed again from the stored data each time.
 */

import { topicOfSubject } from '../domain/curriculum';
import { spanStudyMs } from '../domain/daily-totals';
import { topMissedTopics } from '../domain/exam-analysis';
import { resolveExamDate } from '../domain/exam-dates';
import { addDays, DAY_MS, type DayKey, dayStartMs, istanbulDayKey, istanbulWeekday } from '../domain/istanbul-day';
import type { Profile } from '../domain/profile';
import {
  AVAILABILITY_MAX_MIN,
  type Availability,
  buildWeekPlan,
  type BuildWeekPlanInput,
  defaultAvailability,
  defaultStudyMinutes,
  type PlanBlock,
  type StudiedToday,
  todayBlocks,
  type Weekday,
  type WeekPlan,
} from '../domain/study-plan';
import { loadCustomExamDate, loadDailyGoal } from './kv';
import { kvStore } from './kv-store';
import { listAllMarks } from './mock-exams';
import { loadReviewQueue } from './review-queue';
import { allSessions, sessionsOverlapping } from './sessions';
import { loadSubjectTargets } from './subject-targets';
import { loadTopicMarks, loadTopicStatuses } from './topics';

const KEY = 'etut.studyAvailability.v1';

/** The editor's limits: 0 (rest day) to 8 hours a day, in 15 minute steps. */
export { AVAILABILITY_MAX_MIN };
export const AVAILABILITY_STEP_MIN = 15;

export const WEEKDAYS: readonly Weekday[] = [0, 1, 2, 3, 4, 5, 6];

/** How many missed topics the plan looks at (the engine sorts them itself). */
const MISSED_LIMIT = 30;

/** A stored value read back: every weekday a whole number of minutes within the limits, else `null`. */
export function normalizeAvailability(value: unknown): Availability | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const out = {} as Availability;
  for (const day of WEEKDAYS) {
    const minutes = v[day];
    if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 0 || minutes > AVAILABILITY_MAX_MIN) {
      return null;
    }
    out[day] = minutes;
  }
  return out;
}

/** The availability the student set; `null` = never set (the plan then uses the default). */
export function loadAvailability(): Availability | null {
  const raw = kvStore().getItemSync(KEY);
  if (raw === null) return null;
  try {
    return normalizeAvailability(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** `null` removes it (backup restore of a file without one). */
export function saveAvailability(availability: Availability | null): void {
  const clean = availability === null ? null : normalizeAvailability(availability);
  if (clean === null) kvStore().removeItemSync(KEY);
  else kvStore().setItemSync(KEY, JSON.stringify(clean));
}

/** The stored availability, or the default from the daily goal. */
export function availabilityOrDefault(): Availability {
  return loadAvailability() ?? defaultAvailability(loadDailyGoal());
}

/** What "Dinlen" off gives a day that had no other value on the screen. */
export function studyMinutesOrDefault(day: Weekday): number {
  return defaultStudyMinutes(day, loadDailyGoal());
}

/** Monday of the Istanbul week that holds `today`. */
export function weekStartFor(today: DayKey): DayKey {
  return addDays(today, -istanbulWeekday(today));
}

type PlanProfile = Pick<Profile, 'examType' | 'yksArea'>;

export interface StudiedThisWeek {
  /** Whole minutes per subject before today. */
  beforeToday: Record<string, number>;
  /** Topics studied before today, with the end of their last session. */
  topicsBeforeToday: Record<string, number>;
  /** Today's milliseconds, kept exact until blocks combine topic and untagged time. */
  today: StudiedToday;
}

/**
 * Read sessions once for the week. Each counts whole on its Istanbul start day. Only study before
 * today shapes the week's subject distribution; today's study ticks off the blocks.
 */
export function studiedThisWeek(today: DayKey): StudiedThisWeek {
  const weekStartMs = dayStartMs(weekStartFor(today));
  const todayStartMs = dayStartMs(today);
  const tomorrowStartMs = todayStartMs + DAY_MS;
  const before: Record<string, number> = {};
  const topicsBeforeToday: Record<string, number> = {};
  const todayMs = new Map<string, Map<string | null, number>>();
  for (const session of sessionsOverlapping(weekStartMs, tomorrowStartMs)) {
    if (session.startedAt < weekStartMs || session.startedAt >= tomorrowStartMs) continue;
    const ms = spanStudyMs(session);
    if (ms <= 0) continue;
    const { subjectId, topicId = null } = session;
    if (session.startedAt < todayStartMs) {
      before[subjectId] = (before[subjectId] ?? 0) + ms;
      if (topicId !== null) topicsBeforeToday[topicId] = Math.max(topicsBeforeToday[topicId] ?? 0, session.endedAt);
    } else {
      const byTopic = todayMs.get(subjectId) ?? new Map<string | null, number>();
      byTopic.set(topicId, (byTopic.get(topicId) ?? 0) + ms);
      todayMs.set(subjectId, byTopic);
    }
  }
  const beforeToday = Object.fromEntries(Object.entries(before).map(([id, ms]) => [id, Math.floor(ms / 60_000)]));
  return { beforeToday, topicsBeforeToday, today: todayMs };
}

/** Everything the plan engine needs, read from storage. */
function planInput(
  profile: PlanProfile,
  today: DayKey,
  studied: StudiedThisWeek,
  topicMarks = loadTopicMarks(),
): BuildWeekPlanInput {
  const examDate = resolveExamDate(profile.examType, loadCustomExamDate(profile.examType), today);
  const examMarks = listAllMarks();
  const missedTopics = topMissedTopics(examMarks, MISSED_LIMIT).map((m) => ({
    topicId: m.topicId,
    count: m.wrong + m.blank,
  }));
  const weekStart = weekStartFor(today);
  const mondayMarks = Object.entries(topicMarks).filter(([, mark]) => mark.updatedAt < dayStartMs(weekStart));
  // A "Tekrar" mark set after the study asks for the topic again.
  const studiedTopics = Object.entries(studied.topicsBeforeToday)
    .filter(([id, endedAt]) => !(topicMarks[id]?.status === 'review' && topicMarks[id].updatedAt >= endedAt))
    .map(([id]) => id);
  const sessions = allSessions();
  const dueBefore = (day: DayKey, marks: typeof topicMarks) =>
    Object.fromEntries(
      loadReviewQueue(
        sessions.filter((s) => s.startedAt < dayStartMs(day)),
        examMarks,
        marks,
      ).map((item) => [item.topicId, item.dueOn]),
    );
  return {
    examType: profile.examType,
    yksArea: profile.yksArea,
    examDay: examDate?.day ?? null,
    examDays: examDate?.days,
    weekStart,
    today,
    availability: availabilityOrDefault(),
    topicMarks: loadTopicStatuses(topicMarks),
    mondayTopicMarks: loadTopicStatuses(Object.fromEntries(mondayMarks)),
    missedTopics,
    subjectTargets: loadSubjectTargets(),
    studiedThisWeekBySubject: studied.beforeToday,
    studiedTopics: new Set(studiedTopics),
    reviewDue: dueBefore(today, topicMarks),
    mondayReviewDue: dueBefore(weekStart, Object.fromEntries(mondayMarks)),
  };
}

/** This week's plan (Monday to Sunday, Istanbul days) at the moment `now`. */
export function currentWeekPlan(
  profile: PlanProfile,
  now: number,
  studied: StudiedThisWeek = studiedThisWeek(istanbulDayKey(now)),
): WeekPlan {
  return buildWeekPlan(planInput(profile, istanbulDayKey(now), studied));
}

export type TodayPlanBlock = PlanBlock & { done: boolean };

export interface TodaysPlan {
  /** Today's blocks with their `done` flag; empty on a rest day. */
  blocks: TodayPlanBlock[];
  /** How many of them are done. */
  done: number;
}

/** Today's blocks of this week's plan, ticked off by today's study. */
export function todaysPlan(
  profile: PlanProfile,
  now: number,
  studied: StudiedThisWeek = studiedThisWeek(istanbulDayKey(now)),
): TodaysPlan {
  const today = istanbulDayKey(now);
  const marks = loadTopicMarks();
  const plan = buildWeekPlan(planInput(profile, today, studied, marks));
  const day = istanbulWeekday(today);
  const bySubject = new Map<string, PlanBlock[]>();
  for (const block of plan.blocks) {
    if (block.day !== day || block.topicId === null || block.reason === 'exam-day') continue;
    const subjectBlocks = bySubject.get(block.subjectId) ?? [];
    subjectBlocks.push(block);
    bySubject.set(block.subjectId, subjectBlocks);
  }

  // A finish-card mark can drop a topic from the rebuilt plan even though it was studied today.
  for (const [subjectId, subjectBlocks] of bySubject) {
    const planned = new Set(subjectBlocks.map((block) => block.topicId));
    const recentlyMarked: { topicId: string; updatedAt: number }[] = [];
    for (const [topicId, ms] of studied.today.get(subjectId) ?? []) {
      if (topicId === null || ms <= 0 || planned.has(topicId)) continue;
      const mark = marks[topicId];
      if (mark === undefined || istanbulDayKey(mark.updatedAt) !== today) continue;
      if (topicOfSubject(profile.examType, profile.yksArea, subjectId, topicId) !== null) {
        recentlyMarked.push({ topicId, updatedAt: mark.updatedAt });
      }
    }
    if (recentlyMarked.length === 0) continue;
    recentlyMarked.sort((a, b) => a.updatedAt - b.updatedAt || a.topicId.localeCompare(b.topicId));
    const topics = [
      ...recentlyMarked.map(({ topicId }) => ({ topicId, reason: 'next' as const })),
      ...subjectBlocks.map(({ topicId, reason }) => ({ topicId, reason })),
    ];
    for (const [i, block] of subjectBlocks.entries()) {
      block.topicId = topics[i].topicId;
      block.reason = topics[i].reason;
    }
  }

  const blocks = todayBlocks(plan, today, studied.today);
  return { blocks, done: blocks.filter((b) => b.done).length };
}
