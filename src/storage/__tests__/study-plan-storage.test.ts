/**
 * @jest-environment node
 *
 * storage/study-plan.ts: the availability in the key-value store (an in-memory stand-in for
 * `kvStore()`), and the plan built from the stored data (the other stores replaced by fakes).
 */

import { topicsForSubject } from '../../domain/curriculum';
import { addDays, dayStartMs } from '../../domain/istanbul-day';
import { buildWeekPlan, defaultAvailability, type PlanBlock, type WeekPlan } from '../../domain/study-plan';
import type { CompletedSession } from '../../domain/timer';
import type { TimedTopicStatus } from '../../domain/topics';
import { sessionsOverlapping } from '../sessions';
import {
  availabilityOrDefault,
  currentWeekPlan,
  loadAvailability,
  saveAvailability,
  studiedThisWeek,
  todaysPlan,
  weekStartFor,
} from '../study-plan';

const mockKv = new Map<string, string>();
const mockData = {
  goal: null as number | null,
  sessions: [] as CompletedSession[],
  marks: {} as Record<string, TimedTopicStatus>,
  targets: {} as Record<string, number>,
  examDay: null as string | null,
};

jest.mock('../kv-store', () => ({
  kvStore: () => ({
    getItemSync: (k: string) => mockKv.get(k) ?? null,
    setItemSync: (k: string, v: string) => {
      mockKv.set(k, v);
    },
    removeItemSync: (k: string) => {
      mockKv.delete(k);
    },
  }),
}));
jest.mock('../kv', () => ({
  loadDailyGoal: () => mockData.goal,
  loadCustomExamDate: () => mockData.examDay,
}));
jest.mock('../sessions', () => ({
  allSessions: () => mockData.sessions,
  sessionsOverlapping: jest.fn((from: number, to: number) =>
    mockData.sessions.filter((s) => s.endedAt > from && s.startedAt < to),
  ),
}));
jest.mock('../topics', () => ({
  ...jest.requireActual('../topics'),
  loadTopicMarks: () => mockData.marks,
}));
jest.mock('../db', () => ({
  getDb: () => {
    throw new Error('Unexpected database read');
  },
}));
jest.mock('../mock-exams', () => ({ listAllMarks: () => [] }));
jest.mock('../subject-targets', () => ({ loadSubjectTargets: () => mockData.targets }));

const AVAILABILITY = { 0: 90, 1: 60, 2: 0, 3: 120, 4: 45, 5: 180, 6: 30 } as const;
// Wednesday 4 November 2026, 12:00 Istanbul.
const NOW = Date.parse('2026-11-04T09:00:00Z');
const YKS = { examType: 'YKS', yksArea: 'sayisal' } as const;
const [A, B, C, D, E] = topicsForSubject('YKS', 'sayisal', 'matematik').map((topic) => topic.id);
const EMPTY_WEEK = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };

function session(
  id: string, subjectId: string, day: string, minutes: number, topicId: string | null = null,
): CompletedSession {
  const startedAt = dayStartMs(day) + 10 * 3_600_000;
  return { id, subjectId, topicId, startedAt, endedAt: startedAt + minutes * 60_000, pauses: [], durationMs: minutes * 60_000, source: 'timer' };
}

beforeEach(() => {
  mockKv.clear();
  jest.mocked(sessionsOverlapping).mockClear();
  mockData.goal = null;
  mockData.sessions = [];
  mockData.marks = {};
  mockData.targets = {};
  mockData.examDay = null;
});

describe('availability', () => {
  it('is null until set, then reads back exactly; null removes it', () => {
    expect(loadAvailability()).toBeNull();
    saveAvailability({ ...AVAILABILITY });
    expect(loadAvailability()).toEqual(AVAILABILITY);
    saveAvailability(null);
    expect(loadAvailability()).toBeNull();
  });

  it('without one the default follows the daily goal', () => {
    expect(availabilityOrDefault()).toEqual(defaultAvailability(null));
    mockData.goal = 150;
    expect(availabilityOrDefault()).toEqual(defaultAvailability(150));
    saveAvailability({ ...AVAILABILITY });
    expect(availabilityOrDefault()).toEqual(AVAILABILITY);
  });

  it('a damaged or out-of-range value reads as none (the default is used)', () => {
    mockKv.set('etut.studyAvailability.v1', '{not json');
    expect(loadAvailability()).toBeNull();
    mockKv.set('etut.studyAvailability.v1', JSON.stringify({ ...AVAILABILITY, 3: 999 }));
    expect(loadAvailability()).toBeNull();
    mockKv.set('etut.studyAvailability.v1', JSON.stringify({ 0: 60 }));
    expect(loadAvailability()).toBeNull();
  });
});

describe('plan from the stored data', () => {
  it('the week starts on Monday (Istanbul)', () => {
    expect(weekStartFor('2026-11-04')).toBe('2026-11-02');
    expect(weekStartFor('2026-11-02')).toBe('2026-11-02');
    expect(weekStartFor('2026-11-08')).toBe('2026-11-02');
  });

  it('uses the stored availability and adds up to it', () => {
    saveAvailability({ ...AVAILABILITY });
    const plan = currentWeekPlan(YKS, NOW);
    expect(plan.weekStart).toBe('2026-11-02');
    expect(plan.totalMinutes).toBe(90 + 60 + 120 + 45 + 180 + 30);
    expect(plan.blocks.some((b) => b.day === 2)).toBe(false);
    // Without any data every block of a curriculum exam has a real topic.
    expect(plan.blocks.every((b) => b.topicId !== null)).toBe(true);
  });

  it('study before today shapes the week; today’s study only ticks today’s blocks off', () => {
    saveAvailability({ ...AVAILABILITY });
    mockData.sessions = [
      session('a', 'matematik', '2026-11-02', 120), // Monday
      session('b', 'fizik', '2026-11-04', 600), // today
      session('c', 'kimya', '2026-10-30', 300), // last week: not counted
    ];
    const studied = studiedThisWeek('2026-11-04');
    expect(studied).toEqual({
      beforeToday: { matematik: 120 },
      topicsBeforeToday: {},
      today: new Map([['fizik', new Map([[null, 600 * 60_000]])]]),
    });

    const plan = currentWeekPlan(YKS, NOW);
    const expected = buildWeekPlan({
      examType: 'YKS',
      yksArea: 'sayisal',
      examDay: plan.daysLeft === null ? null : null,
      weekStart: '2026-11-02',
      today: '2026-11-04',
      availability: { ...AVAILABILITY },
      topicMarks: {},
      missedTopics: [],
      subjectTargets: {},
      studiedThisWeekBySubject: { matematik: 120 },
    });
    expect(plan.blocks.map((b) => b.subjectId)).toEqual(expected.blocks.map((b) => b.subjectId));
  });

  it('groups all study from one session read before rounding', () => {
    const today = '2026-11-04';
    mockData.sessions = [
      session('before-a', 'matematik', '2026-11-02', 1.5, A),
      session('before-b', 'matematik', '2026-11-03', 1.5, B),
      session('a1', 'matematik', today, 12.25, A),
      session('a2', 'matematik', today, 12.25, A),
      session('untagged', 'matematik', today, 0.5),
      session('b', 'matematik', today, 15, B),
    ];
    const studied = studiedThisWeek(today);
    expect(studied).toEqual({
      beforeToday: { matematik: 3 },
      topicsBeforeToday: {
        [A]: dayStartMs('2026-11-02') + 10 * 3_600_000 + 90_000,
        [B]: dayStartMs('2026-11-03') + 10 * 3_600_000 + 90_000,
      },
      today: new Map([['matematik', new Map([[A, 24.5 * 60_000], [null, 30_000], [B, 15 * 60_000]])]]),
    });
    expect(sessionsOverlapping).toHaveBeenCalledTimes(1);
    expect(sessionsOverlapping).toHaveBeenCalledWith(dayStartMs('2026-11-02'), dayStartMs('2026-11-05'));
  });

  it('today: Wednesday is a rest day here, so no blocks', () => {
    saveAvailability({ ...AVAILABILITY });
    expect(todaysPlan(YKS, NOW)).toEqual({ blocks: [], done: 0 });
  });

  it('today: blocks of today with done flags from today’s study', () => {
    saveAvailability({ ...AVAILABILITY, 2: 120 });
    const first = todaysPlan(YKS, NOW);
    expect(first.blocks.length).toBeGreaterThan(0);
    expect(first.blocks.every((b) => b.day === 2)).toBe(true);
    expect(first.done).toBe(0);
    const { subjectId, topicId } = first.blocks[0];
    mockData.sessions = [session('t', subjectId, '2026-11-04', 120, topicId)];
    const after = todaysPlan(YKS, NOW);
    // Same blocks (today's study does not move them), the first one ticked off.
    expect(after.blocks.map((b) => [b.subjectId, b.topicId])).toEqual(first.blocks.map((b) => [b.subjectId, b.topicId]));
    expect(after.blocks[0].done).toBe(true);
    expect(after.done).toBeGreaterThan(0);
  });
});

describe('the plan through the week', () => {
  const MONDAY = '2026-11-02';
  const DAYS = [0, 1, 2, 3, 4, 5, 6] as const;
  const noon = (n: number) => dayStartMs(addDays(MONDAY, n)) + 12 * 3_600_000;
  const planOn = (n: number) => currentWeekPlan(YKS, noon(n));
  /** Study these blocks on their own days, `share` of each, with or without their topic. */
  const study = (blocks: readonly PlanBlock[], withTopic: boolean, share = 1) => {
    for (const [i, b] of blocks.entries()) {
      mockData.sessions.push(
        session(`${b.day}-${i}`, b.subjectId, addDays(MONDAY, b.day), b.minutes * share, withTopic ? b.topicId : null),
      );
    }
  };
  const onDay = (plan: WeekPlan, n: number) => plan.blocks.filter((b) => b.day === n);
  const from = (plan: WeekPlan, n: number) => plan.blocks.filter((b) => b.day >= n);
  const subjects = (blocks: readonly PlanBlock[]) => blocks.map((b) => [b.day, b.subjectId, b.minutes]);

  beforeEach(() => {
    saveAvailability({ 0: 120, 1: 120, 2: 120, 3: 120, 4: 120, 5: 120, 6: 120 });
  });

  it('Monday: the plan of an unstudied week', () => {
    expect(planOn(0).blocks.map((b) => b.subjectId)).toEqual([
      'matematik', 'geometri', 'matematik', 'geometri', 'matematik', 'geometri', 'turkce', 'fizik',
      'matematik', 'geometri', 'kimya', 'turkce', 'biyoloji', 'tarih',
    ]);
  });

  it('following the plan with its topics never changes it', () => {
    const monday = planOn(0);
    for (const n of DAYS) {
      const plan = planOn(n);
      expect(plan.blocks).toEqual(monday.blocks);
      study(onDay(plan, n), true);
    }
  });

  it('following it and marking every studied topic Bitti never changes it either', () => {
    const monday = planOn(0);
    for (const n of DAYS) {
      const plan = planOn(n);
      expect(plan.blocks).toEqual(monday.blocks);
      study(onDay(plan, n), true);
      for (const b of onDay(plan, n)) mockData.marks[b.topicId!] = { status: 'done', updatedAt: noon(n) };
    }
  });

  it('following it without topics keeps the subjects of every day', () => {
    const monday = planOn(0);
    for (const n of DAYS) {
      const plan = planOn(n);
      expect(subjects(plan.blocks)).toEqual(subjects(monday.blocks));
      study(onDay(plan, n), false);
    }
  });

  it('without any study the missed blocks come today, past days stay and the total holds', () => {
    const monday = planOn(0);
    for (const n of DAYS) {
      const plan = planOn(n);
      expect(plan.totalMinutes).toBe(840);
      expect(plan.blocks.filter((b) => b.day < n)).toEqual(monday.blocks.filter((b) => b.day < n));
      // Nothing was done: the week starts over from today, topics included.
      expect(from(plan, n).map((b) => [b.subjectId, b.topicId])).toEqual(
        monday.blocks.slice(0, (7 - n) * 2).map((b) => [b.subjectId, b.topicId]),
      );
    }
  });

  it('half the study: the total holds and the subjects behind the most come first', () => {
    const monday = planOn(0);
    for (const n of [0, 1, 2]) study(onDay(monday, n), true, 0.5);
    const plan = planOn(3);
    expect(plan.totalMinutes).toBe(840);
    expect(plan.blocks.filter((b) => b.day < 3)).toEqual(monday.blocks.filter((b) => b.day < 3));
    const minutes = (blocks: readonly PlanBlock[], id: string) =>
      blocks.reduce((sum, b) => sum + (b.subjectId === id ? b.minutes : 0), 0);
    // The most owed subject (matematik) gets more of the days left than on Monday's plan.
    expect(from(plan, 3)[0].subjectId).toBe('matematik');
    expect(minutes(from(plan, 3), 'matematik')).toBeGreaterThan(minutes(from(monday, 3), 'matematik'));
    // Topics already worked on are not suggested again.
    const worked = new Set(monday.blocks.filter((b) => b.day < 3).map((b) => b.topicId));
    expect(from(plan, 3).some((b) => worked.has(b.topicId))).toBe(false);
  });

  it('a topic marked Tekrar on Tuesday comes from its due day on, not on a past day or the same day', () => {
    const monday = planOn(0);
    study(onDay(monday, 0), true);
    const planned = new Set(monday.blocks.map((b) => b.topicId));
    const other = topicsForSubject('YKS', 'sayisal', 'matematik').find((t) => !planned.has(t.id))!.id;
    const studied = monday.blocks.find((b) => b.day === 0 && b.subjectId === 'matematik')!.topicId!;
    for (const topicId of [other, studied]) {
      mockData.marks = { [topicId]: { status: 'review', updatedAt: noon(1) } };
      const plan = planOn(1);
      expect(plan.blocks.filter((b) => b.day < 1)).toEqual(monday.blocks.filter((b) => b.day < 1));
      const blocks = from(plan, 1).filter((b) => b.topicId === topicId);
      expect(blocks.map((b) => b.reason)).toEqual(['review']);
      expect(blocks[0].day).toBeGreaterThanOrEqual(2);
    }
  });

  it('a reviewed topic comes back once its next review is due, three days later', () => {
    mockData.marks = { [B]: { status: 'review', updatedAt: dayStartMs('2026-10-30') } };
    const monday = planOn(0);
    expect(monday.blocks.find((b) => b.topicId === B)).toMatchObject({ day: 0, reason: 'review' });
    study(onDay(monday, 0), true);
    const plan = planOn(1);
    expect(onDay(plan, 0)).toEqual(onDay(monday, 0));
    const again = from(plan, 1).filter((b) => b.topicId === B);
    expect(again.map((b) => b.reason)).toEqual(['review']);
    expect(again[0].day).toBeGreaterThanOrEqual(3);
  });

  it('counts the days to the exam from today; a passed own date ends the topics', () => {
    const daysLeft = (day: string) => currentWeekPlan(YKS, dayStartMs(day) + 1000).daysLeft;
    expect(['2027-06-14', '2027-06-18', '2027-06-19', '2027-06-20'].map(daysLeft)).toEqual([5, 1, 0, 0]);

    mockData.examDay = '2026-11-03'; // Tuesday; YKS takes two days
    expect(DAYS.map((n) => planOn(n).daysLeft)).toEqual([1, 0, 0, -2, -3, -4, -5]);
    expect(planOn(0).blocks.some((b) => b.reason === 'exam-day')).toBe(false);
    expect(from(planOn(3), 3).every((b) => b.topicId === null && b.reason === 'balance')).toBe(true);
  });
});

describe("today's topic marks", () => {
  beforeEach(() => {
    mockData.targets = { matematik: 10_000 };
  });

  it.each([30, 61])('keeps the finished topic in a %i-minute day after Bitti', (minutes) => {
    saveAvailability({ ...EMPTY_WEEK, 2: minutes });
    const oldMark = { status: 'review', updatedAt: dayStartMs('2026-11-03') } as const;
    mockData.marks = { [A]: oldMark, [B]: oldMark };
    const before = todaysPlan(YKS, NOW);
    expect(before.blocks.map((block) => block.topicId)).toEqual(minutes === 30 ? [A] : [A, B]);
    mockData.sessions = [session('a', 'matematik', '2026-11-04', before.blocks[0].minutes, A)];
    const studied = todaysPlan(YKS, NOW);
    expect(studied.blocks.map((block) => block.topicId)).toEqual(minutes === 30 ? [A] : [A, B]);
    expect(studied.done).toBe(1);
    mockData.marks[A] = { status: 'done', updatedAt: dayStartMs('2026-11-04') + 1000 };
    const rebuilt = currentWeekPlan(YKS, NOW).blocks;
    expect(rebuilt.map((block) => block.topicId)).toEqual(minutes === 30 ? [B] : [B, C]);

    const pinned = todaysPlan(YKS, NOW);
    expect(pinned).toEqual({
      blocks: rebuilt.map((block, i) => ({
        ...block, topicId: i === 0 ? A : B, reason: i === 0 ? 'next' : 'review', done: i === 0,
      })),
      done: 1,
    });
    mockData.marks[A] = oldMark;
    expect(todaysPlan(YKS, NOW)).toEqual(studied);
  });

  it('leaves an unmarked or previously marked off-plan topic out', () => {
    saveAvailability({ ...EMPTY_WEEK, 2: 30 });
    const before = todaysPlan(YKS, NOW);
    expect(before.blocks[0].topicId).toBe(A);
    mockData.sessions = [session('b', 'matematik', '2026-11-04', 30, B)];
    expect(todaysPlan(YKS, NOW)).toEqual(before);
    mockData.marks[B] = { status: 'done', updatedAt: dayStartMs('2026-11-04') - 1 };
    expect(todaysPlan(YKS, NOW)).toEqual(before);
  });

  it('restoring an older mark also restores the original plan', () => {
    saveAvailability({ ...EMPTY_WEEK, 2: 31 });
    mockData.sessions = [session('a', 'matematik', '2026-11-04', 30, A)];
    const oldMark = { status: 'done', updatedAt: dayStartMs('2026-11-03') } as const;
    mockData.marks[A] = oldMark;
    const before = todaysPlan(YKS, NOW);
    expect(before.blocks[0].topicId).toBe(B);
    mockData.marks[A] = { ...oldMark, updatedAt: NOW };
    expect(todaysPlan(YKS, NOW).blocks[0].topicId).toBe(A);
    mockData.marks[A] = oldMark;
    expect(todaysPlan(YKS, NOW)).toEqual(before);
  });

  it('prepends several topics by mark time and then by topic id', () => {
    saveAvailability({ ...EMPTY_WEEK, 2: 90 });
    mockData.sessions = [E, D, C].map((id) => session(id, 'matematik', '2026-11-04', 45, id));
    mockData.marks = {
      [D]: { status: 'done', updatedAt: NOW - 1000 },
      [E]: { status: 'done', updatedAt: NOW - 1000 },
      [C]: { status: 'done', updatedAt: NOW },
    };
    expect(todaysPlan(YKS, NOW).blocks.map((block) => block.topicId)).toEqual([D, E]);
  });

  it('preserves the exam-day block', () => {
    saveAvailability({ ...EMPTY_WEEK, 5: 85 });
    mockData.examDay = '2026-11-28';
    const saturday = NOW + 3 * 86_400_000;
    mockData.sessions = [session('a', 'matematik', '2026-11-07', 25, A)];
    mockData.marks[A] = { status: 'done', updatedAt: saturday };
    expect(todaysPlan(YKS, saturday)).toEqual({
      blocks: [
        { day: 5, subjectId: 'matematik', topicId: null, minutes: 60, reason: 'exam-day', done: false },
        { day: 5, subjectId: 'matematik', topicId: A, minutes: 25, reason: 'next', done: true },
      ],
      done: 1,
    });
  });
});
