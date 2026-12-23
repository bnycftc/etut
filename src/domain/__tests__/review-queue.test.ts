import { type DayKey, dayStartMs } from '../istanbul-day';
import { dueReviews, REVIEW_STEPS_DAYS, type ReviewInput, reviewQueue } from '../review-queue';
import type { TimedTopicStatus } from '../topics';

const T1 = 'tyt.matematik.temel-kavramlar';
const T2 = 'tyt.fizik.vektorler';
const T3 = 'tyt.kimya.mol-kavrami';

function mark(status: TimedTopicStatus['status'], day: DayKey): TimedTopicStatus {
  return { status, updatedAt: dayStartMs(day) + 12 * 3_600_000 };
}

function input(partial: Partial<ReviewInput> = {}): ReviewInput {
  return { marks: {}, misses: [], studyDays: {}, ...partial };
}

describe('reviewQueue', () => {
  it('ignores invalid stored marks and days while retaining a valid exam miss', () => {
    const bad = Number.MAX_SAFE_INTEGER;
    expect(reviewQueue(input({
      marks: { [T1]: { status: 'review', updatedAt: bad }, [T2]: { status: 'done', updatedAt: bad } },
      misses: [{ topicId: T2, lastMissedOn: '2026-10-05' }, { topicId: T3, lastMissedOn: 'NaN-NaN-NaN' }],
      studyDays: { [T2]: ['NaN-NaN-NaN'] },
    }))).toEqual([{ topicId: T2, dueOn: '2026-10-06', step: 0, reason: 'missed' }]);
  });

  it('uses the 1, 3, 7, 14 day schedule and returns empty without marks or misses', () => {
    expect(REVIEW_STEPS_DAYS).toEqual([1, 3, 7, 14]);
    expect(reviewQueue(input())).toEqual([]);
  });

  it('schedules a marked topic for the next Istanbul day', () => {
    expect(reviewQueue(input({ marks: { [T1]: mark('review', '2026-10-01') } }))).toEqual([
      { topicId: T1, dueOn: '2026-10-02', step: 0, reason: 'marked' },
    ]);

    // 22:00 UTC on Oct 1 is 01:00 on Oct 2 in Istanbul (UTC+03:00).
    const lateUtcMark: TimedTopicStatus = { status: 'review', updatedAt: Date.UTC(2026, 9, 1, 22, 0) };
    expect(reviewQueue(input({ marks: { [T1]: lateUtcMark } }))).toEqual([
      { topicId: T1, dueOn: '2026-10-03', step: 0, reason: 'marked' },
    ]);
  });

  it('ignores study on or before the anchor day', () => {
    const queue = reviewQueue(
      input({
        marks: { [T1]: mark('review', '2026-10-01') },
        studyDays: { [T1]: ['2026-09-30', '2026-10-01'] },
      }),
    );
    expect(queue).toEqual([{ topicId: T1, dueOn: '2026-10-02', step: 0, reason: 'marked' }]);
  });

  it('does not advance on study days before the current due day', () => {
    const queue = reviewQueue(
      input({
        marks: { [T1]: mark('review', '2026-10-01') },
        studyDays: { [T1]: ['2026-10-02', '2026-10-03', '2026-10-04'] },
      }),
    );
    expect(queue).toEqual([{ topicId: T1, dueOn: '2026-10-05', step: 1, reason: 'marked' }]);
  });

  it('advances from the completing study day whether on time or late', () => {
    const base = { marks: { [T1]: mark('review', '2026-10-01') } };

    // On time for step 0 (+1 -> Oct 2, next +3 -> Oct 5).
    expect(reviewQueue(input({ ...base, studyDays: { [T1]: ['2026-10-02'] } }))).toEqual([
      { topicId: T1, dueOn: '2026-10-05', step: 1, reason: 'marked' },
    ]);

    // Late for step 1 (studied Oct 8 instead of Oct 5 -> next +7 -> Oct 15).
    expect(
      reviewQueue(input({ ...base, studyDays: { [T1]: ['2026-10-02', '2026-10-08'] } })),
    ).toEqual([{ topicId: T1, dueOn: '2026-10-15', step: 2, reason: 'marked' }]);

    // On time for step 2 (Oct 15 -> next +14 -> Oct 29).
    expect(
      reviewQueue(input({ ...base, studyDays: { [T1]: ['2026-10-02', '2026-10-08', '2026-10-15'] } })),
    ).toEqual([{ topicId: T1, dueOn: '2026-10-29', step: 3, reason: 'marked' }]);
  });

  it('removes the topic after four completed steps', () => {
    const queue = reviewQueue(
      input({
        marks: { [T1]: mark('review', '2026-10-01') },
        studyDays: { [T1]: ['2026-10-02', '2026-10-05', '2026-10-12', '2026-10-26', '2026-11-01'] },
      }),
    );
    expect(queue).toEqual([]);
  });

  it('removes a missed topic when marked done on or after the miss day', () => {
    expect(
      reviewQueue(
        input({
          marks: {
            [T1]: mark('done', '2026-10-06'),
            [T2]: { status: 'done', updatedAt: dayStartMs('2026-10-05') },
            [T3]: mark('done', '2026-10-01'),
          },
          misses: [
            { topicId: T1, lastMissedOn: '2026-10-05' },
            { topicId: T2, lastMissedOn: '2026-10-05' },
          ],
        }),
      ),
    ).toEqual([]);
  });

  it('keeps a missed topic when its done mark is older than the miss', () => {
    const queue = reviewQueue(
      input({
        marks: { [T1]: { status: 'done', updatedAt: dayStartMs('2026-10-05') - 1 } },
        misses: [{ topicId: T1, lastMissedOn: '2026-10-05' }],
      }),
    );
    expect(queue).toEqual([{ topicId: T1, dueOn: '2026-10-06', step: 0, reason: 'missed' }]);
  });

  it('uses the later anchor and reason marked when both marked and missed', () => {
    const markLater = reviewQueue(
      input({
        marks: { [T1]: mark('review', '2026-10-06') },
        misses: [{ topicId: T1, lastMissedOn: '2026-10-02' }],
        // Study between miss and later mark is before the anchor and ignored.
        studyDays: { [T1]: ['2026-10-03'] },
      }),
    );
    expect(markLater).toEqual([{ topicId: T1, dueOn: '2026-10-07', step: 0, reason: 'marked' }]);

    const missLater = reviewQueue(
      input({
        marks: { [T1]: mark('review', '2026-10-02') },
        misses: [{ topicId: T1, lastMissedOn: '2026-10-08' }],
      }),
    );
    expect(missLater).toEqual([{ topicId: T1, dueOn: '2026-10-09', step: 0, reason: 'marked' }]);
  });

  it('handles duplicate and unsorted study days without mutating the input', () => {
    const days: DayKey[] = ['2026-10-05', '2026-10-02', '2026-10-02', '2026-10-01', '2026-10-05'];
    const snapshot = [...days];
    const queue = reviewQueue(
      input({
        marks: { [T1]: mark('review', '2026-10-01') },
        studyDays: { [T1]: days },
      }),
    );
    expect(queue).toEqual([{ topicId: T1, dueOn: '2026-10-12', step: 2, reason: 'marked' }]);
    expect(days).toEqual(snapshot);
  });

  it('sorts by dueOn ascending and breaks ties by topicId', () => {
    const queue = reviewQueue(
      input({
        marks: {
          [T1]: mark('review', '2026-10-05'),
          [T2]: mark('review', '2026-10-05'),
        },
        misses: [{ topicId: T3, lastMissedOn: '2026-10-02' }],
      }),
    );
    expect(queue).toEqual([
      { topicId: T3, dueOn: '2026-10-03', step: 0, reason: 'missed' },
      { topicId: T2, dueOn: '2026-10-06', step: 0, reason: 'marked' },
      { topicId: T1, dueOn: '2026-10-06', step: 0, reason: 'marked' },
    ]);
  });

  it('computes due days across month and year boundaries', () => {
    const queue = reviewQueue(
      input({
        marks: {
          [T1]: mark('review', '2026-10-31'),
          [T2]: mark('review', '2026-12-31'),
        },
        misses: [{ topicId: T3, lastMissedOn: '2026-12-19' }],
        studyDays: {
          [T3]: ['2026-12-20', '2026-12-23', '2026-12-30'],
        },
      }),
    );
    expect(queue).toEqual([
      { topicId: T1, dueOn: '2026-11-01', step: 0, reason: 'marked' },
      { topicId: T2, dueOn: '2027-01-01', step: 0, reason: 'marked' },
      { topicId: T3, dueOn: '2027-01-13', step: 3, reason: 'missed' },
    ]);
  });
});

describe('dueReviews', () => {
  it('includes items due today or earlier in the same order and excludes tomorrow', () => {
    const queue = reviewQueue(
      input({
        marks: {
          [T1]: mark('review', '2026-10-08'),
          [T2]: mark('review', '2026-10-09'),
          [T3]: mark('review', '2026-10-10'),
        },
      }),
    );
    expect(dueReviews(queue, '2026-10-10')).toEqual([
      { topicId: T1, dueOn: '2026-10-09', step: 0, reason: 'marked' },
      { topicId: T2, dueOn: '2026-10-10', step: 0, reason: 'marked' },
    ]);
  });
});
