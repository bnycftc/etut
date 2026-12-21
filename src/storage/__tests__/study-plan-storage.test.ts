/**
 * @jest-environment node
 *
 * storage/study-plan.ts: the availability in the key-value store (an in-memory stand-in for
 * `kvStore()`), and the plan built from the stored data (the other stores replaced by fakes).
 */

import { topicsForSubject } from '../../domain/curriculum';
import { dayStartMs } from '../../domain/istanbul-day';
import { buildWeekPlan, defaultAvailability } from '../../domain/study-plan';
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
      today: new Map([['fizik', new Map([[null, 600 * 60_000]])]]),
    });

    const plan = currentWeekPlan(YKS, NOW);
    const expected = buildWeekPlan({
      examType: 'YKS',
      yksArea: 'sayisal',
      examDay: plan.daysLeft === null ? null : null,
      weekStart: '2026-11-02',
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
