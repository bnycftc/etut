/**
 * Weekly study plan ("haftalık çalışma planı"): turns the student's exam, weekly availability,
 * topic marks, most-missed topics and subject targets into blocks of up to 60 minutes.
 *
 * Everything here is a pure function of its arguments: no clock, no storage, no randomness, so the
 * same input always gives the same week. User-facing texts are left to the UI.
 */

import { findTopic, topicsForSubject } from './curriculum';
import { examDaysLeft } from './exam-dates';
import { addDays, istanbulWeekday } from './istanbul-day';
import { examKindsFor, type YksArea } from './net';
import type { ExamType } from './profile';
import { examSectionsForSubject } from './report-card';
import { subjectsFor } from './subjects';
import type { TopicStatus } from './topics';

export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/** Minutes available per weekday (0 = Monday … 6 = Sunday). */
export type Availability = Record<Weekday, number>;

export type PlanPhase = 'learn' | 'mixed' | 'review';

export type PlanBlock = {
  day: Weekday;
  subjectId: string;
  /** `null` = subject-only block (no curriculum, exam passed, or DIGER). */
  topicId: string | null;
  /** 25..60 inclusive, or 1..24 for a short day. */
  minutes: number;
  reason: 'review' | 'missed' | 'next' | 'target' | 'exam-day' | 'balance';
};

export type WeekPlan = {
  /** Day key (Monday) of the week. */
  weekStart: string;
  phase: PlanPhase;
  /** From today, by the home screen's rule: 0 on every exam day, negative once it has passed. */
  daysLeft: number | null;
  /** Ordered by day, then by position. */
  blocks: PlanBlock[];
  totalMinutes: number;
};

export type BuildWeekPlanInput = {
  examType: ExamType;
  yksArea: YksArea | null;
  /** Day key of the exam, `null` if unknown. */
  examDay: string | null;
  /** Days the exam takes from `examDay` (YKS: 2); missing = 1. */
  examDays?: number;
  /** Monday day key. */
  weekStart: string;
  /** Day key inside that week: the days before it keep Monday's plan, the rest is planned from here. */
  today: string;
  availability: Availability;
  topicMarks: Record<string, TopicStatus>;
  /** The marks as Monday saw them, for the days before `today`; missing = `topicMarks`. */
  mondayTopicMarks?: Record<string, TopicStatus>;
  missedTopics: Array<{ topicId: string; count: number }>;
  /** Weekly target minutes per subject id (may be empty). */
  subjectTargets: Record<string, number>;
  /** Minutes studied this week before `today` per subject id. */
  studiedThisWeekBySubject: Record<string, number>;
  /** Topics studied this week before `today`: not suggested again this week. */
  studiedTopics?: ReadonlySet<string>;
  /** Due day key per review/missed topic, built without today's study. */
  reviewDue?: Readonly<Record<string, string>>;
  /** The due days as Monday saw them, for the days before `today`; missing = `reviewDue`. */
  mondayReviewDue?: Readonly<Record<string, string>>;
};

/** Minimum for an exam-day block and for blocks on days with at least this much time. */
const MIN_BLOCK_MIN = 25;
/** …nor longer than this. */
const MAX_BLOCK_MIN = 60;
/** Days of a plan week, Monday first. */
const WEEKDAYS: readonly Weekday[] = [0, 1, 2, 3, 4, 5, 6];

/** Most minutes a day can hold (8 hours): the availability editor's and the stored value's limit. */
export const AVAILABILITY_MAX_MIN = 480;

/**
 * Default availability: a positive daily goal is used Monday–Saturday (Sunday off, a rest day),
 * capped at `AVAILABILITY_MAX_MIN` (a goal above 8 hours would make every day invalid to store).
 * Without a goal the week falls back to 2 hours on school days and 3 hours at the weekend.
 */
export function defaultAvailability(dailyGoalMin: number | null): Availability {
  if (dailyGoalMin !== null && Number.isFinite(dailyGoalMin) && dailyGoalMin > 0) {
    const goal = Math.min(AVAILABILITY_MAX_MIN, Math.round(dailyGoalMin));
    return { 0: goal, 1: goal, 2: goal, 3: goal, 4: goal, 5: goal, 6: 0 };
  }
  return { 0: 120, 1: 120, 2: 120, 3: 120, 4: 120, 5: 180, 6: 180 };
}

/** Minutes a day gets when "Dinlen" is switched off without an earlier value; never 0. */
export function defaultStudyMinutes(day: Weekday, dailyGoalMin: number | null): number {
  const week = defaultAvailability(dailyGoalMin);
  // With a goal Sunday is off by default: it gets the goal like the other days.
  return week[day] > 0 ? week[day] : week[0];
}

/** Phase from the days left to the exam: enough time to learn, then mixed, then review. */
export function phaseFor(daysLeft: number | null): PlanPhase {
  if (daysLeft === null || daysLeft > 180) return 'learn';
  if (daysLeft >= 60) return 'mixed';
  return 'review';
}

/** Kept as an accessor so the UI does not dig into the block shape. */
export function planReason(block: PlanBlock): PlanBlock['reason'] {
  return block.reason;
}

/** Monday-based weekday of a day key, without touching the clock. */
function weekdayOf(day: string): Weekday {
  return istanbulWeekday(day) as Weekday;
}

/**
 * Split a day's minutes into as few 25–60 minute blocks as possible, as evenly as possible
 * (70 → 35 + 35, 130 → 44 + 43 + 43). A shorter day has one block; a rest day has none.
 */
function splitDay(totalMinutes: number): number[] {
  if (totalMinutes <= 0) return [];
  const count = Math.ceil(totalMinutes / MAX_BLOCK_MIN);
  const base = Math.floor(totalMinutes / count);
  const remainder = totalMinutes - base * count;
  return Array.from({ length: count }, (_, i) => base + (i < remainder ? 1 : 0));
}

const NOT_DUE = Symbol('not-due');

interface TopicCandidate {
  topicId: string;
  reason: 'review' | 'missed' | 'next';
  /** Day key it is due, `NOT_DUE` when all reviews are done, or `null` when always eligible. */
  dueOn: string | typeof NOT_DUE | null;
}

function ownDue(reviewDue: Readonly<Record<string, string>>, topicId: string): string | undefined {
  return Object.prototype.hasOwnProperty.call(reviewDue, topicId) ? reviewDue[topicId] : undefined;
}

function compareDue(a: TopicCandidate, b: TopicCandidate): number {
  if (a.dueOn === b.dueOn) return 0;
  if (a.dueOn === NOT_DUE || a.dueOn === null) return 1;
  if (b.dueOn === NOT_DUE || b.dueOn === null) return -1;
  return a.dueOn < b.dueOn ? -1 : 1;
}

/**
 * Topics of one subject in preference order. Review-marked topics come first (earliest due first
 * when `reviewDue` is given, not-due last). In the learning phase the next unseen topic wins over
 * a missed one; in the mixed and review phases missed topics come before new ones. Topics studied
 * earlier in the week are left out unless `reviewDue` schedules them for a later review.
 */
function topicCandidates(
  examType: ExamType,
  yksArea: YksArea | null,
  subjectId: string,
  topicMarks: Record<string, TopicStatus>,
  missedTopics: Array<{ topicId: string; count: number }>,
  phase: PlanPhase,
  studiedTopics: ReadonlySet<string> | undefined,
  reviewDue: Readonly<Record<string, string>> | undefined,
): TopicCandidate[] {
  const dueFor = (topicId: string): string | typeof NOT_DUE | null =>
    reviewDue === undefined ? null : (ownDue(reviewDue, topicId) ?? NOT_DUE);
  const topics = topicsForSubject(examType, yksArea, subjectId).filter(
    (t) =>
      findTopic(t.id) !== undefined &&
      (studiedTopics?.has(t.id) !== true || (reviewDue !== undefined && ownDue(reviewDue, t.id) !== undefined)),
  );
  const byId = new Map(topics.map((t) => [t.id, t]));
  const taken = new Set<string>();

  const review = topics.filter((t) => topicMarks[t.id] === 'review');
  for (const t of review) taken.add(t.id);

  const missedIds = new Set<string>();
  const missed = [...missedTopics]
    .sort((a, b) => b.count - a.count || a.topicId.localeCompare(b.topicId))
    .filter((m) => {
      if (!byId.has(m.topicId) || taken.has(m.topicId) || missedIds.has(m.topicId)) return false;
      missedIds.add(m.topicId);
      return true;
    })
    .map((m) => byId.get(m.topicId)!);
  for (const t of missed) taken.add(t.id);

  const next = topics.filter((t) => topicMarks[t.id] !== 'done' && !taken.has(t.id));

  const withReview: TopicCandidate[] = review.map((t) => ({
    topicId: t.id,
    reason: 'review',
    dueOn: dueFor(t.id),
  }));
  if (reviewDue !== undefined) withReview.sort(compareDue);
  const withMissed: TopicCandidate[] = missed.map((t) => ({
    topicId: t.id,
    reason: 'missed',
    dueOn: dueFor(t.id),
  }));
  const withNext: TopicCandidate[] = next.map((t) => ({ topicId: t.id, reason: 'next', dueOn: null }));
  return phase === 'learn'
    ? [...withReview, ...withNext, ...withMissed]
    : [...withReview, ...withMissed, ...withNext];
}

/**
 * Build one week. Subject weights are the question counts of the student's papers (a subject with
 * no test of its own, like Geometri, shares its questions with Matematik, as in the report card).
 * Question weights are scaled to the week's total minutes, so they are in the same unit as the
 * weekly subject targets and a target neither disappears nor swallows the whole plan. A subject
 * with a target replaces its question-based weight with that target.
 *
 * The days before `today` are the plan as Monday showed it. From `today` on, each subject is owed its
 * weekly share minus what was really studied, and its topics start over without the studied ones
 * unless `reviewDue` schedules them again: a student who follows the plan sees it unchanged, and
 * missed, newly marked or due review topics come back. When `reviewDue` is given, review and missed
 * topics wait for their due day unless no eligible topic is left.
 */
export function buildWeekPlan(input: BuildWeekPlanInput): WeekPlan {
  const { examType, yksArea, examDay, weekStart, today, availability, topicMarks, missedTopics } = input;
  const subjectTargets = input.subjectTargets;
  const studied = input.studiedThisWeekBySubject;

  const exam = examDay === null ? null : { day: examDay, days: input.examDays };
  const daysLeft = exam === null ? null : examDaysLeft(exam, today);
  const phase = phaseFor(daysLeft);
  const examPassed = daysLeft !== null && daysLeft < 0;

  const subjects = subjectsFor(examType, yksArea);
  const kinds = examKindsFor(examType, yksArea);
  const weekMinutes = WEEKDAYS.reduce<number>(
    (sum, day) => sum + Math.max(0, Math.floor(availability[day] ?? 0)),
    0,
  );

  // A paper with no curriculum at all ("Diğer", or a profile without any topic list) can only be
  // planned as subject-only balance blocks.
  const hasCurriculum = kinds.length > 0 && subjects.some((id) => topicsForSubject(examType, yksArea, id).length > 0);
  const flat = examType === 'DIGER' || !hasCurriculum;
  const useTopics = !flat && !examPassed;

  const questionCount = new Map<string, number>();
  let questionTotal = 0;
  for (const id of subjects) {
    const questions = examSectionsForSubject(id, kinds).reduce((sum, section) => sum + section.questions, 0);
    questionCount.set(id, questions);
    questionTotal += questions;
  }
  // One question's worth of the week, in minutes: keeps question weights comparable to targets.
  const minutesPerQuestion = questionTotal > 0 ? weekMinutes / questionTotal : 0;

  const baseWeights = new Map<string, number>();
  let weightTotal = 0;
  for (const id of subjects) {
    const target = subjectTargets[id];
    const hasTarget = typeof target === 'number' && Number.isFinite(target) && target > 0;
    const weight = hasTarget ? target : (questionCount.get(id) ?? 0) * minutesPerQuestion;
    baseWeights.set(id, weight);
    weightTotal += weight;
  }

  let active: string[];
  if (weightTotal > 0) {
    active = subjects.filter((id) => (baseWeights.get(id) ?? 0) > 0);
  } else {
    // No paper and no target: fall back to an even split so every day still gets its blocks.
    for (const id of subjects) baseWeights.set(id, 1);
    active = [...subjects];
    weightTotal = active.length;
  }

  // What is still owed to each subject from today on. Time already studied comes off its share; it can
  // reach zero but never goes negative, and a fully studied subject stops being picked first.
  const remaining = new Map<string, number>();
  for (const id of active) {
    const ideal = weightTotal > 0 ? (weekMinutes * (baseWeights.get(id) ?? 0)) / weightTotal : 0;
    const already = Math.max(0, studied[id] ?? 0);
    remaining.set(id, Math.max(0, ideal - already));
  }

  const pickSubject = (): string => {
    let best = active[0];
    let left = remaining.get(best) ?? 0;
    for (const id of active) {
      const value = remaining.get(id) ?? 0;
      if (value > left) {
        best = id;
        left = value;
      }
    }
    if (left <= 0) {
      // Every share is used up before the week ends: restart from the base proportions.
      for (const id of active) remaining.set(id, baseWeights.get(id) ?? 1);
      return pickSubject();
    }
    return best;
  };

  const candidates = new Map<string, TopicCandidate[]>();
  if (useTopics) {
    for (const id of active) {
      candidates.set(
        id,
        topicCandidates(examType, yksArea, id, topicMarks, missedTopics, phase, input.studiedTopics, input.reviewDue),
      );
    }
  }
  const taken = new Set<string>();
  const takeTopic = (subjectId: string, day: Weekday): TopicCandidate | null => {
    const list = candidates.get(subjectId);
    if (list === undefined || list.length === 0) return null;
    const date = addDays(weekStart, day);
    const eligible = list.find(
      (c) => !taken.has(c.topicId) && (c.dueOn === null || (c.dueOn !== NOT_DUE && c.dueOn <= date)),
    );
    const picked =
      eligible ?? list.find((c) => !taken.has(c.topicId) && input.studiedTopics?.has(c.topicId) !== true);
    if (picked === undefined) return null;
    taken.add(picked.topicId);
    return picked;
  };

  const fallbackReason = (subjectId: string): PlanBlock['reason'] => {
    const target = subjectTargets[subjectId];
    return typeof target === 'number' && target > 0 ? 'target' : 'balance';
  };

  const todayIndex = weekdayOf(today);
  const blocks: PlanBlock[] =
    todayIndex === 0
      ? []
      : buildWeekPlan({
          ...input,
          today: weekStart,
          topicMarks: input.mondayTopicMarks ?? topicMarks,
          reviewDue: input.mondayReviewDue ?? input.reviewDue,
          studiedThisWeekBySubject: {},
          studiedTopics: undefined,
        }).blocks.filter((block) => block.day < todayIndex);
  const saturdayMinutes = Math.max(0, Math.floor(availability[5] ?? 0));
  const examBySaturday = exam !== null && examDaysLeft(exam, addDays(weekStart, 5)) <= 0;
  const hasExamDayBlock = phase === 'review' && !flat && !examBySaturday && saturdayMinutes >= MIN_BLOCK_MIN;
  const examDaySubject = subjects[0];

  for (const day of WEEKDAYS) {
    if (day < todayIndex) continue;
    let dayMinutes = Math.max(0, Math.floor(availability[day] ?? 0));

    if (day === 5 && hasExamDayBlock) {
      let examMinutes = Math.min(MAX_BLOCK_MIN, dayMinutes);
      const rest = dayMinutes - examMinutes;
      if (rest > 0 && rest < MIN_BLOCK_MIN) {
        // Keep the day representable: hand the unusable remainder to the exam block.
        examMinutes = dayMinutes - MIN_BLOCK_MIN;
      }
      blocks.push({
        day,
        subjectId: examDaySubject,
        topicId: null,
        minutes: examMinutes,
        reason: 'exam-day',
      });
      remaining.set(examDaySubject, Math.max(0, (remaining.get(examDaySubject) ?? 0) - examMinutes));
      dayMinutes -= examMinutes;
    }

    for (const minutes of splitDay(dayMinutes)) {
      const subjectId = pickSubject();
      const topic = useTopics ? takeTopic(subjectId, day) : null;
      blocks.push({
        day,
        subjectId,
        topicId: topic?.topicId ?? null,
        minutes,
        reason: topic?.reason ?? (flat || examPassed ? 'balance' : fallbackReason(subjectId)),
      });
      remaining.set(subjectId, Math.max(0, (remaining.get(subjectId) ?? 0) - minutes));
    }
  }

  return {
    weekStart,
    phase,
    daysLeft,
    blocks,
    totalMinutes: blocks.reduce((sum, block) => sum + block.minutes, 0),
  };
}

/** Study milliseconds by subject and topic; `null` is time studied without a topic. */
export type StudiedToday = ReadonlyMap<string, ReadonlyMap<string | null, number>>;

/**
 * Mark today's blocks done using their own topic time first. Only subject-only blocks can use
 * surplus topic time; any block can use the remaining untagged time in plan order.
 */
export function todayBlocks(
  plan: WeekPlan,
  today: string,
  studiedToday: StudiedToday,
): Array<PlanBlock & { done: boolean }> {
  const day = weekdayOf(today);
  const blocks = plan.blocks.filter((block) => block.day === day);
  const remaining = new Map(
    Array.from(studiedToday, ([subjectId, byTopic]) => [subjectId, new Map(byTopic)] as const),
  );

  // Reserve matching time even when a subject-only block comes before its topic's block.
  const deficits = blocks.map((block) => {
    const ms = block.minutes * 60_000;
    const byTopic = remaining.get(block.subjectId);
    if (block.topicId === null || byTopic === undefined) return ms;
    const available = byTopic.get(block.topicId) ?? 0;
    const used = Math.min(ms, available);
    byTopic.set(block.topicId, available - used);
    return ms - used;
  });
  const pools = new Map(
    Array.from(remaining, ([subjectId, byTopic]) => {
      let untagged = 0;
      let surplus = 0;
      for (const [topicId, ms] of byTopic) {
        if (topicId === null) untagged += ms;
        else surplus += ms;
      }
      return [subjectId, { untagged, surplus }] as [string, { untagged: number; surplus: number }];
    }),
  );

  return blocks.map((block, i) => {
    let deficit = deficits[i];
    const pool = pools.get(block.subjectId);
    if (pool !== undefined) {
      if (block.topicId === null) {
        const used = Math.min(deficit, pool.surplus);
        pool.surplus -= used;
        deficit -= used;
        // Subject-only blocks use their share in order, including a partial block.
        const untagged = Math.min(deficit, pool.untagged);
        pool.untagged -= untagged;
        deficit -= untagged;
      } else if (deficit <= pool.untagged) {
        pool.untagged -= deficit;
        deficit = 0;
      }
    }
    return { ...block, done: deficit === 0 };
  });
}
