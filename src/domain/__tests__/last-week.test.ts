import type { SessionSpan } from '../daily-totals';
import { istanbulDayKey } from '../istanbul-day';
import { lastWeekRecap, lastWeekStart, lastWeekToShow } from '../last-week';
import { lastWeekCard } from '../share-card';

const MIN = 60_000;
const span = (subjectId: string, startIso: string, minutes: number): SessionSpan => ({
  subjectId,
  startedAt: Date.parse(startIso),
  endedAt: Date.parse(startIso) + minutes * MIN,
  pauses: [],
});

// Last week: Monday 28 September to Sunday 4 October 2026 (Istanbul).
const WEEK = '2026-09-28';

describe('when the card is there', () => {
  it('on Monday and Tuesday, about the week that just ended; from Wednesday on not', () => {
    expect(lastWeekToShow('2026-10-05', null)).toBe(WEEK);
    expect(lastWeekToShow('2026-10-06', null)).toBe(WEEK);
    for (const day of ['2026-10-07', '2026-10-08', '2026-10-09', '2026-10-10', '2026-10-11']) {
      expect(lastWeekToShow(day, null)).toBeNull();
    }
  });

  it('starts at Monday 00:00 Istanbul, not before', () => {
    const at = (iso: string) => lastWeekToShow(istanbulDayKey(Date.parse(iso)), null);
    expect(at('2026-10-04T20:59:59Z')).toBeNull(); // Sunday 23:59:59
    expect(at('2026-10-04T21:00:00Z')).toBe(WEEK); // Monday 00:00
    expect(at('2026-10-06T20:59:59Z')).toBe(WEEK); // Tuesday 23:59:59
    expect(at('2026-10-06T21:00:00Z')).toBeNull(); // Wednesday 00:00
  });

  it('closed: that week does not come back, the next one does', () => {
    expect(lastWeekToShow('2026-10-05', WEEK)).toBeNull();
    expect(lastWeekToShow('2026-10-06', WEEK)).toBeNull();
    expect(lastWeekToShow('2026-10-12', WEEK)).toBe('2026-10-05');
  });

  it('across the new year', () => {
    expect(lastWeekStart('2027-01-04')).toBe('2026-12-28');
  });
});

describe('what the card says', () => {
  const lastWeek = [
    span('fizik', '2026-09-28T07:00:00Z', 60),
    span('matematik', '2026-09-30T07:00:00Z', 90),
    // Sunday 23:30 to Monday 00:30: whole to Sunday, the day it started on.
    span('fizik', '2026-10-04T20:30:00Z', 60),
  ];
  const before = [span('fizik', '2026-09-22T07:00:00Z', 90)];
  const thisWeek = [span('kimya', '2026-10-04T21:00:00Z', 300)];

  it('total, difference, goal days and top subject of that week only', () => {
    expect(lastWeekRecap([...before, ...lastWeek, ...thisWeek], WEEK, () => 60)).toEqual({
      totalMs: 210 * MIN,
      changeMs: 120 * MIN,
      goalDays: 3,
      topSubjectId: 'fizik',
    });
  });

  it('less than the week before: a negative difference', () => {
    const more = [span('fizik', '2026-09-22T07:00:00Z', 240)];
    expect(lastWeekRecap([...more, ...lastWeek], WEEK, null)?.changeMs).toBe(-30 * MIN);
  });

  it('no difference when the week before is empty or it is under a minute', () => {
    expect(lastWeekRecap(lastWeek, WEEK, null)?.changeMs).toBeNull();
    expect(lastWeekRecap([span('fizik', '2026-09-22T07:00:00Z', 0.5), ...lastWeek], WEEK, null)?.changeMs).toBeNull();
    for (const minutes of [209.5, 210, 210.5]) {
      expect(lastWeekRecap([span('fizik', '2026-09-22T07:00:00Z', minutes), ...lastWeek], WEEK, null)?.changeMs).toBeNull();
    }
  });

  it('no goal: no goal days', () => {
    expect(lastWeekRecap(lastWeek, WEEK, null)?.goalDays).toBeNull();
  });

  it('nothing for a week with under a minute of study', () => {
    expect(lastWeekRecap([...before, ...thisWeek], WEEK, null)).toBeNull();
    expect(lastWeekRecap([span('fizik', '2026-09-28T07:00:00Z', 0.9)], WEEK, null)).toBeNull();
    expect(lastWeekRecap([span('fizik', '2026-09-28T07:00:00Z', 1)], WEEK, null)?.totalMs).toBe(MIN);
  });

  it('the shared card has the same total and its own dates, and no streak', () => {
    expect(lastWeekCard([...before, ...lastWeek, ...thisWeek], WEEK, () => 60)).toMatchObject({
      period: 'lastweek',
      from: WEEK,
      to: '2026-10-04',
      totalMs: 210 * MIN,
      goalDays: 3,
      streakDays: null,
    });
    // A goal met on no day is not on the shared picture either.
    expect(lastWeekCard([...before, ...lastWeek, ...thisWeek], WEEK, () => 6000).goalDays).toBeNull();
  });
});
