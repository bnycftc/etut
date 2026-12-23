/**
 * Adding a study session afterwards ("sayacı açmayı unuttum"). Such sessions are stored with
 * `source = 'manual'` and are labelled "elle" wherever they appear (and later in groups).
 *
 * Limits: whole minutes, at least 1 minute, at most 10 hours per entry, must start within the
 * last 7 Istanbul days (today included), must end by now (no future time) and must not
 * overlap any other session, including the one that is running.
 */

import { addDays, type DayKey, dayStartMs, istanbulDayKey } from './istanbul-day';
import type { CompletedSession } from './timer';

const MIN_MS = 60_000;
export const MANUAL_MIN_MS = MIN_MS;
export const MANUAL_MAX_MS = 10 * 60 * MIN_MS;
/** Today and the 6 days before it. */
export const MANUAL_DAYS = 7;
/** Duration chips of the form, in minutes; any other length goes into the hours/minutes fields. */
export const MANUAL_DURATION_CHIPS = [15, 30, 45, 60, 90] as const;

export type ManualEntryError =
  | 'invalid'
  | 'start'
  | 'duration'
  | 'start_and_duration'
  | 'too_short'
  | 'too_long'
  | 'too_old'
  | 'future'
  | 'overlap';

/** Earliest Istanbul day a manual entry may start on. */
export function earliestManualDay(now: number): DayKey {
  return addDays(istanbulDayKey(now), -(MANUAL_DAYS - 1));
}

export interface ManualEntryInput {
  subjectId: string;
  topicId: string | null;
  startMs: number;
  durationMs: number;
  /** Optional solved question count (`questions.ts`); missing/`null` = not given. */
  questions?: number | null;
}

export interface TimeSpan {
  startedAt: number;
  endedAt: number;
}

/** Half-open overlap: touching end-to-start is allowed. */
export function overlaps(a: TimeSpan, b: TimeSpan): boolean {
  return a.startedAt < b.endedAt && b.startedAt < a.endedAt;
}

/**
 * `existing` = stored sessions near the entry plus the running session as
 * `{ startedAt, endedAt: now }`.
 */
export function validateManualEntry(
  input: ManualEntryInput,
  existing: readonly TimeSpan[],
  now: number,
): ManualEntryError | null {
  const { startMs, durationMs } = input;
  if (!Number.isFinite(startMs) || !Number.isFinite(durationMs)) return 'invalid';
  if (durationMs % MIN_MS !== 0) return 'invalid';
  if (durationMs < MANUAL_MIN_MS) return 'too_short';
  if (durationMs > MANUAL_MAX_MS) return 'too_long';
  const span = { startedAt: startMs, endedAt: startMs + durationMs };
  if (startMs < dayStartMs(earliestManualDay(now))) return 'too_old';
  if (span.endedAt > now) return 'future';
  if (existing.some((e) => overlaps(span, e))) return 'overlap';
  return null;
}

export function buildManualSession(id: string, input: ManualEntryInput): CompletedSession {
  const session: CompletedSession = {
    id,
    subjectId: input.subjectId,
    topicId: input.topicId,
    startedAt: input.startMs,
    endedAt: input.startMs + input.durationMs,
    pauses: [],
    durationMs: input.durationMs,
    source: 'manual',
  };
  if (input.questions !== undefined && input.questions !== null) session.questions = input.questions;
  return session;
}

/** Whole number from a text field; empty is `null`, anything else non-numeric is NaN. */
function parseWhole(text: string): number | null {
  const t = text.trim();
  if (t === '') return null;
  return /^\d{1,3}$/.test(t) ? Number(t) : Number.NaN;
}

/** Istanbul wall-clock time on `day` → epoch ms; `null` if the fields are not a valid time. */
export function parseStartTime(day: DayKey, hours: string, minutes: string): number | null {
  const h = parseWhole(hours);
  const m = parseWhole(minutes) ?? 0;
  if (h === null || !Number.isInteger(h) || !Number.isInteger(m)) return null;
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return dayStartMs(day) + h * 60 * MIN_MS + m * MIN_MS;
}

/**
 * "Az önce bitti", the form's default for today: the latest span of `durationMs` that ends by the
 * start of the current minute (never after now) and overlaps no other session. `existing` holds the
 * sessions of the last days plus the running one as `{ startedAt, endedAt: now }`. Right after a
 * timer session the entry ends where that session started, instead of overlapping it and being
 * refused (IOS-06). Returns the start, on a whole minute; `null` when no such span starts within
 * the last `MANUAL_DAYS` days.
 */
export function justFinishedStart(now: number, durationMs: number, existing: readonly TimeSpan[] = []): number | null {
  const earliest = dayStartMs(earliestManualDay(now));
  let end = now - (now % MIN_MS);
  for (;;) {
    const span = { startedAt: end - durationMs, endedAt: end };
    if (span.startedAt < earliest) return null;
    const hits = existing.filter((e) => overlaps(span, e));
    if (hits.length === 0) return span.startedAt;
    // Every end after the earliest overlapping start still overlaps that session: jump before it.
    // `end` only goes down (an overlapping session starts before it), so this stops.
    const first = Math.min(...hits.map((e) => e.startedAt));
    end = first - (first % MIN_MS);
  }
}

/** The hours and minutes field texts of a whole-minute duration (a duration chip fills them). */
export function durationFields(minutes: number): { hours: string; minutes: string } {
  return { hours: String(Math.floor(minutes / 60)), minutes: String(minutes % 60) };
}

/** Which of the two parsed fields is missing or wrong (`null` = not a valid value). An empty duration is 0. */
export function fieldProblem(startMs: number | null, durationMs: number | null): ManualEntryError | null {
  if (startMs === null) return durationMs === null || durationMs === 0 ? 'start_and_duration' : 'start';
  return durationMs === null ? 'duration' : null;
}

/** Hours + minutes fields → milliseconds; `null` if invalid. Empty fields count as 0. */
export function parseDurationFields(hours: string, minutes: string): number | null {
  const h = parseWhole(hours) ?? 0;
  const m = parseWhole(minutes) ?? 0;
  if (!Number.isInteger(h) || !Number.isInteger(m) || m > 59) return null;
  return (h * 60 + m) * MIN_MS;
}
