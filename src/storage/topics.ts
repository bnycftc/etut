import { isTopicStatus, type TimedTopicStatus, type TopicStatus } from '../domain/topics';
import { getDb } from './db';

/** One topic's mark with the time it was set; `null` = not marked. */
export function loadTopicMark(topicId: string): TimedTopicStatus | null {
  const row = getDb().getFirstSync<{ status: string; updated_at: number }>(
    'SELECT status, updated_at FROM topic_progress WHERE topic_id = ?',
    topicId,
  );
  return row !== null && isTopicStatus(row.status) ? { status: row.status, updatedAt: row.updated_at } : null;
}

/** All valid marks, with their stored timestamps. */
export function loadTopicMarks(): Record<string, TimedTopicStatus> {
  const rows = getDb().getAllSync<{ topic_id: string; status: string; updated_at: number }>(
    'SELECT topic_id, status, updated_at FROM topic_progress',
  );
  const out: Record<string, TimedTopicStatus> = {};
  for (const r of rows) {
    if (isTopicStatus(r.status)) out[r.topic_id] = { status: r.status, updatedAt: r.updated_at };
  }
  return out;
}

export function loadTopicStatuses(marks = loadTopicMarks()): Record<string, TopicStatus> {
  return Object.fromEntries(Object.entries(marks).map(([id, mark]) => [id, mark.status]));
}

/** `null` clears the mark. */
export function setTopicStatus(topicId: string, status: TopicStatus | null, now: number): void {
  if (status === null) {
    getDb().runSync('DELETE FROM topic_progress WHERE topic_id = ?', topicId);
  } else {
    getDb().runSync(
      'INSERT OR REPLACE INTO topic_progress (topic_id, status, updated_at) VALUES (?, ?, ?)',
      topicId,
      status,
      now,
    );
  }
}

/** Marks or clears several topics in one transaction. Empty list: no-op. */
export function setTopicStatuses(topicIds: readonly string[], status: TopicStatus | null, now: number): void {
  if (topicIds.length === 0) return;
  getDb().withTransactionSync(() => {
    for (const id of topicIds) setTopicStatus(id, status, now);
  });
}
