/**
 * Spaced review queue ("tekrar kuyruğu"): topics marked "Tekrar lazım" or missed in a recent
 * analysed mock exam return after 1, 3, 7 and 14 days and leave once all four reviews are done.
 */

import type { TopicMiss } from './exam-analysis';
import { addDays, calendarDayAt, type DayKey, isCalendarDay } from './istanbul-day';
import type { TimedTopicStatus } from './topics';

/** Intervals (in Istanbul days) between a topic's anchor/review day and its next due review. */
export const REVIEW_STEPS_DAYS = [1, 3, 7, 14] as const;

export interface ReviewInput {
  marks: Readonly<Record<string, TimedTopicStatus>>;
  misses: readonly Pick<TopicMiss, 'topicId' | 'lastMissedOn'>[];
  /** Istanbul days on which the topic was studied; any order, may repeat. */
  studyDays: Readonly<Record<string, readonly DayKey[]>>;
}

export interface ReviewItem {
  topicId: string;
  dueOn: DayKey;
  /** 0-based step the topic is waiting for. */
  step: number;
  /** `'marked'` when the topic has a `review` mark, else `'missed'`. */
  reason: 'marked' | 'missed';
}

function ownValue<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
}

/** Unique study days strictly after `anchor`, oldest first (anchor-day study does not count). */
function studyDaysAfter(days: readonly DayKey[] | undefined, anchor: DayKey): DayKey[] {
  if (!days || days.length === 0) return [];
  const unique = new Set<DayKey>();
  for (const day of days) {
    if (day > anchor && isCalendarDay(day)) unique.add(day);
  }
  return [...unique].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function advanceTopic(
  topicId: string,
  anchor: DayKey,
  reason: ReviewItem['reason'],
  rawStudyDays: readonly DayKey[] | undefined,
): ReviewItem | null {
  let step = 0;
  let dueOn = addDays(anchor, REVIEW_STEPS_DAYS[0]);
  for (const day of studyDaysAfter(rawStudyDays, anchor)) {
    if (day < dueOn) continue;
    step++;
    const nextInterval: number | undefined = REVIEW_STEPS_DAYS[step];
    if (nextInterval === undefined) return null;
    dueOn = addDays(day, nextInterval);
  }
  return { topicId, dueOn, step, reason };
}

/** All topics currently waiting for a spaced review, sorted by `dueOn`, then `topicId`. */
export function reviewQueue(input: ReviewInput): ReviewItem[] {
  const missByTopic = new Map<string, DayKey>();
  for (const miss of input.misses) {
    if (!isCalendarDay(miss.lastMissedOn)) continue;
    const prev = missByTopic.get(miss.topicId);
    if (prev === undefined || miss.lastMissedOn > prev) {
      missByTopic.set(miss.topicId, miss.lastMissedOn);
    }
  }

  const topicIds = new Set<string>(missByTopic.keys());
  for (const [topicId, mark] of Object.entries(input.marks)) {
    if (mark.status === 'review') topicIds.add(topicId);
  }

  const items: ReviewItem[] = [];
  for (const topicId of topicIds) {
    const mark = ownValue(input.marks, topicId);
    const missedOn = missByTopic.get(topicId);
    const markedOn = mark === undefined ? null : calendarDayAt(mark.updatedAt);

    let anchor: DayKey;
    let reason: ReviewItem['reason'];

    if (mark?.status === 'review' && markedOn !== null) {
      anchor = missedOn !== undefined && missedOn > markedOn ? missedOn : markedOn;
      reason = 'marked';
    } else {
      if (missedOn === undefined) continue;
      if (mark?.status === 'done' && markedOn !== null && markedOn >= missedOn) continue;
      anchor = missedOn;
      reason = 'missed';
    }

    const item = advanceTopic(topicId, anchor, reason, ownValue(input.studyDays, topicId));
    if (item !== null) items.push(item);
  }

  return items.sort((a, b) => {
    if (a.dueOn !== b.dueOn) return a.dueOn < b.dueOn ? -1 : 1;
    return a.topicId.localeCompare(b.topicId);
  });
}

/** Items from `queue` that are due on or before `today`, preserving the queue's order. */
export function dueReviews(queue: readonly ReviewItem[], today: DayKey): ReviewItem[] {
  return queue.filter((item) => item.dueOn <= today);
}
