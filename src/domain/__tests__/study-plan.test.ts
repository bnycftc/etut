import { findTopic, topicsForSubject } from '../curriculum';
import { addDays, istanbulWeekday } from '../istanbul-day';
import type { YksArea } from '../net';
import type { ExamType } from '../profile';
import {
  AVAILABILITY_MAX_MIN,
  type Availability,
  type BuildWeekPlanInput,
  buildWeekPlan,
  defaultAvailability,
  phaseFor,
  planReason,
  todayBlocks,
  type WeekPlan,
  type Weekday,
} from '../study-plan';
import { subjectsFor } from '../subjects';
import type { TopicStatus } from '../topics';

const WEEK_START = '2026-11-02'; // Monday

/** A week with an unrepresentable day (70), a short day (25) and a rest day (0). */
const AVAILABILITY: Availability = { 0: 70, 1: 90, 2: 50, 3: 130, 4: 25, 5: 180, 6: 0 };

function planInput(
  examType: ExamType,
  yksArea: YksArea | null = null,
  overrides: Partial<BuildWeekPlanInput> = {},
): BuildWeekPlanInput {
  return {
    examType,
    yksArea,
    examDay: addDays(WEEK_START, 100),
    weekStart: WEEK_START,
    today: WEEK_START,
    availability: AVAILABILITY,
    topicMarks: {},
    missedTopics: [],
    subjectTargets: {},
    studiedThisWeekBySubject: {},
    ...overrides,
  };
}

const EXAM_CASES: Array<[string, BuildWeekPlanInput]> = [
  ['YKS sayısal', planInput('YKS', 'sayisal')],
  ['YKS eşit ağırlık', planInput('YKS', 'esit_agirlik')],
  ['YKS sözel', planInput('YKS', 'sozel')],
  ['LGS', planInput('LGS')],
  ['KPSS', planInput('KPSS')],
];

describe('buildWeekPlan', () => {
  it.each(EXAM_CASES)('%s: days add up, blocks are 25–60, subjects and topics are real', (_name, input) => {
    const plan = buildWeekPlan(input);
    const subjects = new Set(subjectsFor(input.examType, input.yksArea));

    for (const day of [0, 1, 2, 3, 4, 5, 6] as Weekday[]) {
      const minutes = plan.blocks
        .filter((block) => block.day === day)
        .reduce((sum, block) => sum + block.minutes, 0);
      expect(minutes).toBe(input.availability[day]);
    }

    for (const block of plan.blocks) {
      expect(block.minutes).toBeGreaterThanOrEqual(25);
      expect(block.minutes).toBeLessThanOrEqual(60);
      expect(subjects.has(block.subjectId)).toBe(true);
      if (block.topicId !== null) expect(findTopic(block.topicId)).toBeDefined();
    }

    expect(plan.totalMinutes).toBe(plan.blocks.reduce((sum, block) => sum + block.minutes, 0));
  });

  it('is deterministic', () => {
    const input = planInput('YKS', 'sayisal');
    expect(buildWeekPlan(input)).toEqual(buildWeekPlan(input));
  });

  it('review phase puts exactly one exam-day block on Saturday', () => {
    const input = planInput('YKS', 'sayisal', { examDay: addDays(WEEK_START, 30) });
    const plan = buildWeekPlan(input);
    const saturday = plan.blocks.filter((block) => block.day === 5);
    const examDay = saturday.filter((block) => block.reason === 'exam-day');
    expect(examDay).toHaveLength(1);
    expect(examDay[0].topicId).toBeNull();
    expect(saturday.reduce((sum, block) => sum + block.minutes, 0)).toBe(input.availability[5]);
  });

  it.each([1, 15, 24, 25])('keeps a %i-minute day as one block', (minutes) => {
    const plan = buildWeekPlan(planInput('YKS', 'sayisal', {
      examDay: addDays(WEEK_START, 30),
      availability: { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: minutes, 6: 0 },
    }));
    expect(plan.blocks).toHaveLength(1);
    expect(plan.blocks[0].day).toBe(5);
    expect(plan.blocks[0].minutes).toBe(minutes);
    expect(plan.blocks[0].reason).toBe(minutes === 25 ? 'exam-day' : 'next');
    expect(plan.totalMinutes).toBe(minutes);
  });

  it('review phase plans a review-marked topic before the next topic', () => {
    const topics = topicsForSubject('YKS', 'sayisal', 'matematik');
    const [reviewed, next] = topics;
    const marks: Record<string, TopicStatus> = {};
    for (const topic of topics) marks[topic.id] = 'done';
    marks[reviewed.id] = 'review';
    delete marks[next.id];

    const plan = buildWeekPlan(
      planInput('YKS', 'sayisal', {
        examDay: addDays(WEEK_START, 30),
        topicMarks: marks,
      }),
    );
    const mathBlocks = plan.blocks.filter((block) => block.subjectId === 'matematik');
    const firstReview = mathBlocks.findIndex((block) => block.reason === 'review');
    const firstNext = mathBlocks.findIndex((block) => block.reason === 'next');
    expect(firstReview).toBeGreaterThanOrEqual(0);
    expect(firstNext).toBeGreaterThan(firstReview);
  });

  describe('review dates', () => {
    const topics = topicsForSubject('YKS', 'sayisal', 'matematik');
    const [a, b, c] = topics.map((topic) => topic.id);
    const everyDay: Availability = { 0: 300, 1: 300, 2: 300, 3: 300, 4: 300, 5: 300, 6: 300 };
    const maths = (overrides: Partial<BuildWeekPlanInput>) =>
      buildWeekPlan(planInput('YKS', 'sayisal', { availability: everyDay, topicMarks: { [a]: 'review', [b]: 'review' }, ...overrides }))
        .blocks.filter((block) => block.subjectId === 'matematik');
    const dayOf = (blocks: ReturnType<typeof maths>, topicId: string) =>
      blocks.find((block) => block.topicId === topicId)?.day;

    it('the topic due first comes first, whatever its place in the curriculum', () => {
      const blocks = maths({ reviewDue: { [a]: addDays(WEEK_START, -1), [b]: addDays(WEEK_START, -5) } });
      expect(blocks.slice(0, 2).map((block) => block.topicId)).toEqual([b, a]);
    });

    it('a topic waits for its due day; new topics fill the days before', () => {
      const blocks = maths({ reviewDue: { [a]: addDays(WEEK_START, 3), [b]: addDays(WEEK_START, 30) } });
      expect(blocks[0].topicId).toBe(c);
      expect(dayOf(blocks, a)).toBeGreaterThanOrEqual(3);
      expect(dayOf(blocks, b)).toBeUndefined();
    });

    it('a topic studied this week comes back only when it is due again', () => {
      const studied = { today: addDays(WEEK_START, 1), studiedTopics: new Set([a, b]), topicMarks: { [a]: 'review' as const, [b]: 'done' as const } };
      const later = maths({ ...studied, reviewDue: { [a]: addDays(WEEK_START, 4) } }).filter((block) => block.day >= 1);
      expect(dayOf(later, a)).toBeGreaterThanOrEqual(4);
      expect(dayOf(later, b)).toBeUndefined();
    });

    it('with nothing else left, an early review is better than no topic', () => {
      const marks = Object.fromEntries(topics.map((topic) => [topic.id, 'done' as const]));
      const blocks = maths({ topicMarks: { ...marks, [a]: 'review' }, reviewDue: { [a]: addDays(WEEK_START, 30) } });
      expect(blocks[0].topicId).toBe(a);
    });

    it('the days before today keep the dates Monday saw', () => {
      const monday = maths({ reviewDue: { [a]: WEEK_START } });
      const later = maths({
        today: addDays(WEEK_START, 3),
        reviewDue: { [a]: addDays(WEEK_START, 20) },
        mondayReviewDue: { [a]: WEEK_START },
      });
      expect(later.filter((block) => block.day < 3)).toEqual(monday.filter((block) => block.day < 3));
    });
  });

  it('counts the exam from today with the home screen rule, not from Monday', () => {
    const at = (today: string) =>
      buildWeekPlan(planInput('YKS', 'sayisal', { examDay: '2027-06-19', examDays: 2, weekStart: '2027-06-14', today }));
    expect(at('2027-06-14').daysLeft).toBe(5);
    expect(at('2027-06-18').daysLeft).toBe(1);
    expect(at('2027-06-19').daysLeft).toBe(0);
    expect(at('2027-06-20').daysLeft).toBe(0);
  });

  it('the phase follows today; past days keep the phase of their Monday', () => {
    // 60 days left on Tuesday (mixed), 59 on Wednesday (review).
    const input = planInput('YKS', 'sayisal', { examDay: addDays(WEEK_START, 61) });
    const at = (n: number) => buildWeekPlan({ ...input, today: addDays(WEEK_START, n) });
    expect([0, 1, 2].map((n) => at(n).phase)).toEqual(['mixed', 'mixed', 'review']);
    expect(at(1).blocks.some((block) => block.reason === 'exam-day')).toBe(false);
    expect(at(2).blocks.filter((block) => block.reason === 'exam-day').map((block) => block.day)).toEqual([5]);
  });

  it('a midweek exam: no exam-day block after it, and no topics once it has passed', () => {
    const input = planInput('YKS', 'sayisal', { examDay: addDays(WEEK_START, 2) }); // Wednesday
    const monday = buildWeekPlan(input);
    expect(monday.daysLeft).toBe(2);
    expect(monday.blocks.some((block) => block.reason === 'exam-day')).toBe(false);

    const thursday = buildWeekPlan({ ...input, today: addDays(WEEK_START, 3) });
    expect(thursday.daysLeft).toBe(-1);
    expect(thursday.blocks.filter((b) => b.day < 3)).toEqual(monday.blocks.filter((b) => b.day < 3));
    const ahead = thursday.blocks.filter((b) => b.day >= 3);
    expect(ahead.length).toBeGreaterThan(0);
    expect(ahead.every((b) => b.topicId === null && b.reason === 'balance')).toBe(true);
    expect(thursday.totalMinutes).toBe(monday.totalMinutes);
  });

  it('no mock-exam block on the real exam day (YKS starts on a Saturday)', () => {
    const plan = buildWeekPlan(planInput('YKS', 'sayisal', { examDay: '2027-06-19', examDays: 2, weekStart: '2027-06-14', today: '2027-06-14' }));
    expect(plan.phase).toBe('review');
    expect(plan.blocks.some((block) => block.reason === 'exam-day')).toBe(false);
  });

  it('DIGER has no curriculum, so every block is a subject-only balance block', () => {
    const plan = buildWeekPlan(planInput('DIGER'));
    expect(plan.blocks.length).toBeGreaterThan(0);
    for (const block of plan.blocks) {
      expect(block.topicId).toBeNull();
      expect(block.reason).toBe('balance');
    }
  });
});

describe('phaseFor', () => {
  it('follows the 180/60 day boundaries', () => {
    expect(phaseFor(181)).toBe('learn');
    expect(phaseFor(180)).toBe('mixed');
    expect(phaseFor(60)).toBe('mixed');
    expect(phaseFor(59)).toBe('review');
    expect(phaseFor(null)).toBe('learn');
    expect(phaseFor(-1)).toBe('review');
  });
});

describe('defaultAvailability', () => {
  it('uses a positive goal Monday–Saturday and keeps Sunday off', () => {
    const week = defaultAvailability(90);
    expect([0, 1, 2, 3, 4, 5].map((day) => week[day as Weekday])).toEqual([90, 90, 90, 90, 90, 90]);
    expect(week[6]).toBe(0);
  });

  it('caps a goal above 8 hours at the editor limit (480), so the week can be stored and edited', () => {
    const week = defaultAvailability(600);
    expect([0, 1, 2, 3, 4, 5].map((day) => week[day as Weekday])).toEqual([480, 480, 480, 480, 480, 480]);
    expect(week[6]).toBe(0);
    expect(AVAILABILITY_MAX_MIN).toBe(480);
  });

  it('falls back to 120 on school days and 180 at the weekend', () => {
    const week = defaultAvailability(null);
    expect([0, 1, 2, 3, 4].map((day) => week[day as Weekday])).toEqual([120, 120, 120, 120, 120]);
    expect([week[5], week[6]]).toEqual([180, 180]);
  });
});

describe('todayBlocks', () => {
  const plan: WeekPlan = {
    weekStart: WEEK_START,
    phase: 'learn',
    daysLeft: 100,
    totalMinutes: 70,
    blocks: [
      { day: 0, subjectId: 'matematik', topicId: null, minutes: 30, reason: 'balance' },
      { day: 0, subjectId: 'matematik', topicId: null, minutes: 40, reason: 'balance' },
    ],
  };

  const study = (minutes: Array<[string | null, number]>) =>
    new Map([['matematik', new Map(minutes.map(([id, value]) => [id, value * 60_000] as const))]]);

  const withTopics = (...topicIds: Array<string | null>): WeekPlan => ({
    ...plan,
    totalMinutes: 30 * topicIds.length,
    blocks: topicIds.map((topicId) => ({
      day: 0, subjectId: 'matematik', topicId, minutes: 30, reason: topicId === null ? 'balance' : 'next',
    })),
  });

  const done = (topics: Array<string | null>, minutes: Array<[string | null, number]>) =>
    todayBlocks(withTopics(...topics), WEEK_START, study(minutes)).map((block) => block.done);

  it('marks the blocks covered by the time studied today', () => {
    expect(istanbulWeekday(WEEK_START)).toBe(0);
    expect(todayBlocks(plan, WEEK_START, study([[null, 45]])).map((block) => block.done)).toEqual([
      true,
      false,
    ]);
    expect(todayBlocks(plan, WEEK_START, study([[null, 70]])).map((block) => block.done)).toEqual([
      true,
      true,
    ]);
  });

  it('only the matching topic can complete a topic block without untagged time', () => {
    expect(done(['a', 'b'], [['b', 60]])).toEqual([false, true]);
  });

  it('uses the untagged time in block order after matching topic time', () => {
    expect(done(['a', 'b'], [['a', 20], ['b', 25], [null, 10]])).toEqual([true, false]);
    expect(done(['a', 'b'], [['a', 20], ['b', 25], [null, 15]])).toEqual([true, true]);
  });

  it('an incomplete topic block leaves untagged time for a later block', () => {
    expect(done(['a', 'b'], [['a', 19], ['b', 20], [null, 10]])).toEqual([false, true]);
  });

  it('unplanned topic time and matching topic surplus only fill subject-only blocks', () => {
    expect(done(['a', 'b', null, null], [['a', 50], ['c', 10]])).toEqual([true, false, true, false]);
  });

  it('reserves matching time before filling an earlier subject-only block', () => {
    expect(done([null, 'a'], [['a', 30]])).toEqual([false, true]);
    expect(done([null, 'a'], [['a', 60]])).toEqual([true, true]);
  });

  it('spends surplus before untagged time on a subject-only block', () => {
    expect(done([null, 'a', null], [['b', 30], ['a', 20], [null, 10]])).toEqual([true, true, false]);
  });

  it('keeps partial minutes until they can be combined for a block', () => {
    expect(done(['a'], [['a', 29.5], [null, 0.5]])).toEqual([true]);
  });

  it('never spends the same topic time on two blocks', () => {
    expect(done(['a', 'a'], [['a', 30]])).toEqual([true, false]);
  });

  it('keeps the reason accessible', () => {
    const [block] = plan.blocks;
    expect(planReason(block)).toBe('balance');
  });
});
