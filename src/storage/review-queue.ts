import { topMissedTopics } from '../domain/exam-analysis';
import { calendarDayAt, type DayKey, isCalendarDay } from '../domain/istanbul-day';
import { MANUAL_MIN_MS } from '../domain/manual-entry';
import { type ReviewItem, reviewQueue } from '../domain/review-queue';
import { listAllMarks } from './mock-exams';
import { allSessions } from './sessions';
import { loadTopicMarks } from './topics';

/** Day each session started on: `allSessions` hands out the same objects until the database changes. */
const startDay = new WeakMap<object, DayKey | null>();

/**
 * Topics currently waiting for a spaced review, built from stored topic marks, recent mock-exam
 * misses and topic study sessions.
 */
export function loadReviewQueue(
  sessions: ReturnType<typeof allSessions> = allSessions(),
  marks = listAllMarks(),
  topicMarks = loadTopicMarks(),
): ReviewItem[] {
  const studyDays: Record<string, DayKey[]> = {};
  for (const session of sessions) {
    // A timer started by mistake and stopped at once is not a review.
    if (!session.topicId || session.durationMs < MANUAL_MIN_MS) continue;
    let day = startDay.get(session);
    if (day === undefined) startDay.set(session, (day = calendarDayAt(session.startedAt)));
    if (day === null) continue;
    const days = Object.prototype.hasOwnProperty.call(studyDays, session.topicId)
      ? studyDays[session.topicId]
      : (studyDays[session.topicId] = []);
    days.push(day);
  }
  return reviewQueue({
    marks: topicMarks,
    misses: topMissedTopics(marks.filter((mark) => isCalendarDay(mark.takenOn)), Infinity),
    studyDays,
  });
}
