import type { CompletedSession } from '../../domain/timer';
import { loadReviewQueue } from '../review-queue';

const TOPIC = 'tyt.matematik.temel-kavramlar';
const session = (durationMs: number): CompletedSession => {
  const startedAt = Date.parse('2026-10-06T10:00:00Z');
  return {
    id: 's',
    subjectId: 'matematik',
    topicId: TOPIC,
    startedAt,
    endedAt: startedAt + durationMs,
    pauses: [],
    durationMs,
    source: 'timer',
  };
};
const marks = { [TOPIC]: { status: 'review' as const, updatedAt: Date.parse('2026-10-05T10:00:00Z') } };

it('a session under a minute is not counted as a review; one minute is', () => {
  const step = (ms: number) => loadReviewQueue([session(ms)], [], marks)[0].step;
  expect(step(2_000)).toBe(0);
  expect(step(60_000)).toBe(1);
});
