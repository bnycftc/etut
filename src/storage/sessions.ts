import { normalizeQuestions } from '../domain/questions';
import type { ClosedPause, CompletedSession, SessionSource } from '../domain/timer';
import { getDb } from './db';

type Database = ReturnType<typeof getDb>;

interface SessionRow {
  id: string;
  subject_id: string;
  topic_id: string | null;
  started_at: number;
  ended_at: number;
  pauses: string;
  duration_ms: number;
  source: string;
  questions: number | null;
}

const COLUMNS = 'id, subject_id, topic_id, started_at, ended_at, pauses, duration_ms, source, questions';

function parsePauses(json: string): ClosedPause[] {
  try {
    const value: unknown = JSON.parse(json);
    if (!Array.isArray(value)) return [];
    return value.filter(
      (p): p is ClosedPause =>
        typeof p === 'object' && p !== null && typeof p.start === 'number' && typeof p.end === 'number',
    );
  } catch {
    return [];
  }
}

function toSession(row: SessionRow): CompletedSession {
  const session: CompletedSession = {
    id: row.id,
    subjectId: row.subject_id,
    topicId: row.topic_id,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    pauses: parsePauses(row.pauses),
    durationMs: row.duration_ms,
    source: (row.source === 'manual' ? 'manual' : 'timer') satisfies SessionSource,
  };
  // Only sessions with a count carry the field (older ones read back exactly as before).
  const questions = normalizeQuestions(row.questions);
  if (questions !== null) session.questions = questions;
  return session;
}

/** Idempotent: saving the same session id twice keeps one row. */
export function saveSession(session: CompletedSession, now: number): void {
  getDb().runSync(
    `INSERT OR REPLACE INTO sessions
       (id, subject_id, topic_id, started_at, ended_at, pauses, duration_ms, source, created_at, questions)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    session.id,
    session.subjectId,
    session.topicId,
    session.startedAt,
    session.endedAt,
    JSON.stringify(session.pauses),
    session.durationMs,
    session.source,
    now,
    normalizeQuestions(session.questions),
  );
}

/** Sessions that overlap `[fromMs, toMs)`. */
export function sessionsOverlapping(fromMs: number, toMs: number): CompletedSession[] {
  return getDb()
    .getAllSync<SessionRow>(
      `SELECT ${COLUMNS} FROM sessions WHERE ended_at > ? AND started_at < ? ORDER BY started_at`,
      fromMs,
      toMs,
    )
    .map(toSession);
}

/** Start of the oldest stored session; `null` without any (the monthly view's first day of use). */
export function firstSessionStartedAt(): number | null {
  const row = getDb().getFirstSync<{ first: number | null }>(`SELECT MIN(started_at) AS first FROM sessions`);
  return row?.first ?? null;
}

function readAllSessions(db: Database): CompletedSession[] {
  return db.getAllSync<SessionRow>(`SELECT ${COLUMNS} FROM sessions ORDER BY started_at, id`).map(toSession);
}

/**
 * The last full read of each open database and the state it was read in. Another file (demo mode)
 * or the same file opened again is another object, so it never sees this copy.
 */
const lastRead = new WeakMap<Database, { state: string; sessions: readonly Readonly<CompletedSession>[] }>();

/**
 * Every stored session, oldest first. Read again only after the database changed; SQLite itself
 * says so, whatever wrote: `total_changes()` counts the rows this connection inserted, updated or
 * deleted, `data_version` moves when another connection (a second browser tab) commits.
 *
 * Callers share the result: copy it before changing it.
 */
export function allSessions(): readonly Readonly<CompletedSession>[] {
  const db = getDb();
  // Rows read inside a transaction can still roll back, and `total_changes()` does not go back.
  if (db.isInTransactionSync()) return readAllSessions(db);
  const row = db.getFirstSync<{ changes: number; version: number }>(
    'SELECT total_changes() AS changes, data_version AS version FROM pragma_data_version',
  );
  // No answer: never trust the copy.
  if (row === null) return readAllSessions(db);
  const state = `${row.changes}|${row.version}`;
  const last = lastRead.get(db);
  if (last?.state === state) return last.sessions;
  const sessions = readAllSessions(db);
  lastRead.set(db, { state, sessions });
  return sessions;
}

/** Most recent sessions added afterwards ("elle"), newest first. */
export function recentManualSessions(limit: number): CompletedSession[] {
  return getDb()
    .getAllSync<SessionRow>(
      `SELECT ${COLUMNS} FROM sessions WHERE source = 'manual' ORDER BY started_at DESC LIMIT ?`,
      limit,
    )
    .map(toSession);
}

/** Elle ekle: the student deletes one of their manual entries. */
export function deleteManualSession(id: string): void {
  getDb().runSync(`DELETE FROM sessions WHERE id = ? AND source = 'manual'`, id);
}

/**
 * Geçmiş: the student deletes a timer session after a second confirmation (e.g. a timer left
 * running overnight). Timer sessions are never shortened or edited: kept as recorded, or gone.
 */
export function deleteTimerSession(id: string): void {
  getDb().runSync(`DELETE FROM sessions WHERE id = ? AND source = 'timer'`, id);
}

/**
 * "Geri al" right after Bitir (domain/finish.ts): the session goes back to running, so its
 * just-saved record is removed.
 */
export function deleteSessionForUndo(id: string): void {
  getDb().runSync(`DELETE FROM sessions WHERE id = ? AND source = 'timer'`, id);
}

/** Total study time per topic (all time). */
export function topicTotals(): Record<string, number> {
  const rows = getDb().getAllSync<{ topic_id: string; total: number }>(
    `SELECT topic_id, SUM(duration_ms) AS total FROM sessions
     WHERE topic_id IS NOT NULL GROUP BY topic_id`,
  );
  const out: Record<string, number> = {};
  for (const r of rows) out[r.topic_id] = r.total;
  return out;
}

/**
 * Study time on each topic in sessions that started at or after that topic's moment in `since`
 * ("o denemeden beri", `missedSinceMs`). One small indexed query per topic (the five most missed).
 */
export function topicStudySince(since: Readonly<Record<string, number>>): Record<string, number> {
  const db = getDb();
  const out: Record<string, number> = {};
  for (const [topicId, from] of Object.entries(since)) {
    const row = db.getFirstSync<{ total: number | null }>(
      'SELECT SUM(duration_ms) AS total FROM sessions WHERE topic_id = ? AND started_at >= ?',
      topicId,
      from,
    );
    out[topicId] = row?.total ?? 0;
  }
  return out;
}
