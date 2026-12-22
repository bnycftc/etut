/**
 * Props of the iOS Live Activity and Home Screen widget, built from the pure domain views
 * (`live-timer.ts`, `widget-summary.ts`) plus the texts of `strings.ts`.
 *
 * Widget code runs in an isolated runtime that sees nothing of the app (no strings, no
 * formatting helpers), so every text arrives here already formatted. Values must be plain JSON:
 * times are epoch milliseconds.
 */

import { topicName } from '../domain/curriculum';
import { istanbulTimeOfDay } from '../domain/istanbul-day';
import type { BlockProgress, LiveTimerView } from '../domain/live-timer';
import type { PomodoroPhase } from '../domain/pomodoro';
import type { PlannedNotification } from '../domain/reminders';
import { type ActiveSession, BACKGROUND_TOLERANCE_MS } from '../domain/timer';
import type { CountdownEntry, WidgetEntry } from '../domain/widget-summary';
import { tr } from '../strings';
import { formatDuration, topicLabel } from '../ui/format';
import { SUBJECT_COLORS } from '../ui/subject-colors';
import type { NotificationText } from './types';

/** SF Symbols used by the Live Activity. */
export type ActivityIcon = 'stopwatch.fill' | 'cup.and.saucer.fill' | 'pause.fill';

export interface TimerActivityProps {
  /** Subject, and topic when one was chosen. */
  title: string;
  status: string;
  /** SF Symbol shown next to the title and in the compact Dynamic Island. */
  icon: ActivityIcon;
  /**
   * The icon in the subject's colour (`subject-colors.ts`): `iconColor` on a light Lock Screen,
   * `iconColorDark` on a dark one and in the Dynamic Island (always black).
   */
  iconColor: string;
  iconColorDark: string;
  /** Today's share of the daily goal at the update, 0…1 (the ring); `null` without a goal. */
  goalRatio: number | null;
  /** While study time counts towards the unmet goal, the ring fills by itself from `goalFrom` to `goalTo`. */
  goalFrom: number | null;
  goalTo: number | null;
  from: number;
  to: number;
  countsDown: boolean;
  pausedAt: number | null;
  /** Pomodoro: phase progress bar; `progress` is used while paused (no live range then). */
  showProgress: boolean;
  progress: number;
  /**
   * Shown once the Live Activity is stale: the pomodoro phase after the current one and its end
   * time. Without push the activity cannot change again by itself, so after that phase its clock
   * stays at 0:00 while the end time keeps saying when the phase ended.
   */
  nextStatus: string | null;
  nextIcon: ActivityIcon | null;
  nextFrom: number | null;
  nextTo: number | null;
  /**
   * Away from the app (`provisionalAwayAt`), shown once the Live Activity is stale, before `next*`: the
   * clock `awayFrom`…`awayTo` frozen at `awayAt` (same direction as `countsDown`), `awayStatus` and
   * `awayHint`. All `null` when the time away costs nothing.
   */
  awayAt: number | null;
  awayStatus: string | null;
  awayHint: string | null;
  awayFrom: number | null;
  awayTo: number | null;
  /**
   * A session started from a plan block (`blockProgress`): `blockLine` ("Plan bloğu · 45 dk") and a
   * bar that fills by itself from `blockFrom` to `blockTo`, frozen at `blockPausedAt` while paused
   * (then it shows `blockRatio`). All `null` without a block; an older activity has none at all.
   */
  blockLine: string | null;
  blockFrom: number | null;
  blockTo: number | null;
  blockPausedAt: number | null;
  blockRatio: number | null;
}

export interface TodayWidgetProps {
  title: string;
  /** Today's total, formatted (shown while not counting). */
  total: string;
  /** Live count-up start while study time grows; `null` = show `total`. */
  countingFrom: number | null;
  runningNote: string | null;
  goalLine: string | null;
  goalRatio: number;
  /** Live goal progress range while counting towards an unmet goal. */
  goalFrom: number | null;
  goalTo: number | null;
  streakLine: string | null;
  /** "YKS’ye 255 gün" ("… · tahmini" for an estimated date); `null` = no exam date, passed, or not certain for this entry. */
  countdownLine: string | null;
  /** Medium widget: "Sıradaki: Matematik · Türev 45 dk"; `null` = no plan block left today. */
  nextBlockLine: string | null;
}

/** Props of the countdown widget "EtutCountdown" (`countdown-widget.tsx`). */
export interface CountdownWidgetProps {
  /** Above the days: "YKS’ye"; "Sınav" without an exam date. */
  title: string;
  /** Days left (the circular Lock Screen widget); `null` = no number to show. */
  daysLeft: number | null;
  /** "255 gün" ("… · tahmini" for an estimated date); `null` = no number to show (`message` instead). */
  daysText: string | null;
  /** Instead of the days: "Sınav tarihi ekle", "Sınav bugün", "Güncel sayı için Etüt’ü aç". */
  message: string | null;
  /** The one line of the inline Lock Screen widget: "YKS’ye 255 gün", or the message. */
  inline: string;
}

function phaseLabel(phase: PomodoroPhase, blockInSet: number, longEvery: number): string {
  if (phase === 'short_break') return tr.pomodoro.shortBreak;
  if (phase === 'long_break') return tr.pomodoro.longBreak;
  return tr.pomodoro.work(blockInSet, longEvery);
}

/** Istanbul clock time `10:30` of the instant `ms`. */
function clockTime(ms: number): string {
  const { hours, minutes } = istanbulTimeOfDay(ms);
  return tr.reminders.time(hours, minutes);
}

function phaseIcon(phase: PomodoroPhase | null): ActivityIcon {
  return phase === 'short_break' || phase === 'long_break' ? 'cup.and.saucer.fill' : 'stopwatch.fill';
}

/** The daily goal ring, from the widget's entry for now (`widgetTimeline`); the widget draws the same. */
function goalRing(today: WidgetEntry | null): Pick<TimerActivityProps, 'goalRatio' | 'goalFrom' | 'goalTo'> {
  if (today === null || today.goalMinutes === null) return { goalRatio: null, goalFrom: null, goalTo: null };
  const live = today.counting && today.goalReachedAt !== null;
  return {
    goalRatio: today.goalRatio,
    goalFrom: live ? today.at - today.todayMs : null,
    goalTo: live ? today.goalReachedAt : null,
  };
}

/** The plan block bar; all `null` without a block. */
function blockBar(
  block: BlockProgress | null,
): Pick<TimerActivityProps, 'blockLine' | 'blockFrom' | 'blockTo' | 'blockPausedAt' | 'blockRatio'> {
  if (block === null) return { blockLine: null, blockFrom: null, blockTo: null, blockPausedAt: null, blockRatio: null };
  return {
    blockLine: tr.widget.block(block.minutes),
    blockFrom: block.from,
    blockTo: block.to,
    blockPausedAt: block.pausedAt,
    blockRatio: block.ratio,
  };
}

/**
 * `today`: the widget timeline's entry for now; `null` (no data yet) shows no goal ring.
 * `block`: the plan block the session was started from (`blockProgress`); `null` = none.
 */
export function timerActivityProps(
  session: ActiveSession,
  view: LiveTimerView,
  today: WidgetEntry | null = null,
  block: BlockProgress | null = null,
): TimerActivityProps {
  const topic = topicName(session.topicId);
  const title = topic ? `${tr.subject(session.subjectId)} · ${topic}` : tr.subject(session.subjectId);
  const longEvery = session.pomodoro?.config.longEvery ?? 4;
  const { clock } = view;
  // Away from the app with study time at stake from now on (stopwatch, work block): say so at
  // once. The stale layout (`away*`) may never be drawn: on the simulator it was not (run 37).
  const leaving = view.away !== null && view.away.at === session.backgroundedAt;
  const status = leaving
    ? tr.liveActivity.awayPending(BACKGROUND_TOLERANCE_MS / 1000)
    : view.phase === null
      ? view.paused
        ? tr.timer.paused
        : tr.timer.running
      : view.paused
        ? `${phaseLabel(view.phase, view.blockInSet ?? 1, longEvery)} · ${tr.pomodoro.paused}`
        : phaseLabel(view.phase, view.blockInSet ?? 1, longEvery);
  const span = clock.to - clock.from;
  const shownAt = clock.pausedAt ?? clock.from;
  const colors = SUBJECT_COLORS[session.subjectId] ?? SUBJECT_COLORS.diger;
  return {
    title,
    status,
    icon: view.paused ? 'pause.fill' : phaseIcon(view.phase),
    iconColor: colors.light,
    iconColorDark: colors.dark,
    ...goalRing(today),
    from: clock.from,
    to: clock.to,
    countsDown: clock.countsDown,
    pausedAt: clock.pausedAt,
    showProgress: view.mode === 'pomodoro',
    progress: span > 0 ? Math.min(1, Math.max(0, (shownAt - clock.from) / span)) : 0,
    nextStatus:
      view.next === null
        ? null
        : tr.liveActivity.phaseEnds(
            phaseLabel(view.next.phase, view.next.blockInSet, longEvery),
            clockTime(view.next.clock.to),
          ),
    nextIcon: view.next === null ? null : phaseIcon(view.next.phase),
    nextFrom: view.next?.clock.from ?? null,
    nextTo: view.next?.clock.to ?? null,
    awayAt: view.away?.at ?? null,
    awayStatus: view.away === null ? null : tr.liveActivity.away,
    awayHint: view.away === null ? null : tr.liveActivity.awayHint,
    awayFrom: view.away?.clock.from ?? null,
    awayTo: view.away?.clock.to ?? null,
    ...blockBar(block),
  };
}

export function todayWidgetProps(entry: WidgetEntry): TodayWidgetProps {
  const goalMs = entry.goalMinutes === null ? null : entry.goalMinutes * 60_000;
  const live = entry.counting && entry.goalReachedAt !== null && goalMs !== null;
  return {
    title: tr.widget.today,
    total: formatDuration(entry.todayMs),
    countingFrom: entry.counting ? entry.at - entry.todayMs : null,
    runningNote: entry.counting ? tr.widget.running : null,
    goalLine:
      goalMs === null ? null : entry.goalMet ? tr.widget.goalMet : tr.widget.goal(formatDuration(goalMs)),
    goalRatio: entry.goalRatio,
    goalFrom: live ? entry.at - entry.todayMs : null,
    goalTo: live ? entry.goalReachedAt : null,
    streakLine: entry.streakDays === null ? null : tr.widget.streak(entry.streakDays),
    countdownLine: !entry.countdown
      ? null
      : entry.countdown.daysLeft === 0
        ? entry.countdown.estimated === true
          ? tr.widgetCountdown.todayEstimated
          : tr.widgetCountdown.today
        : tr.countdown.days(entry.countdown.examType, entry.countdown.daysLeft) +
          estimatedNote(entry.countdown.estimated),
    nextBlockLine: !entry.nextBlock
      ? null
      : tr.widget.next(tr.subject(entry.nextBlock.subjectId), topicLabel(entry.nextBlock.topicId), entry.nextBlock.minutes),
  };
}

/** After the days when the exam date is a built-in estimate. */
function estimatedNote(estimated: boolean | undefined): string {
  return estimated === true ? ` · ${tr.countdown.estimated}` : '';
}

export function countdownWidgetProps(entry: CountdownEntry): CountdownWidgetProps {
  if (entry.examType === null) return emptyCountdownProps();
  const title = tr.widget.countdownTo(entry.examType);
  if (entry.daysLeft === null) {
    return { title, daysLeft: null, daysText: null, message: tr.widget.countdownOpen, inline: tr.widget.countdownOpen };
  }
  if (entry.daysLeft === 0) {
    const today = entry.estimated ? tr.widgetCountdown.todayEstimated : tr.widgetCountdown.today;
    return { title, daysLeft: 0, daysText: null, message: today, inline: today };
  }
  return {
    title,
    daysLeft: entry.daysLeft,
    daysText: tr.widget.countdown(entry.daysLeft) + estimatedNote(entry.estimated),
    message: null,
    inline: tr.countdown.days(entry.examType, entry.daysLeft) + estimatedNote(entry.estimated),
  };
}

/** No exam date (none set, the exam has passed, no profile yet, or after "Tüm verileri sil"). */
export function emptyCountdownProps(): CountdownWidgetProps {
  return {
    title: tr.widget.countdownNoExam,
    daysLeft: null,
    daysText: null,
    message: tr.widget.addExamDate,
    inline: tr.widget.addExamDate,
  };
}

/** Title, body and in-app route of a planned local notification. */
export function notificationText(n: PlannedNotification): NotificationText {
  const t = tr.notification;
  switch (n.kind) {
    case 'long_session':
      return { title: t.longSessionTitle, body: t.longSessionBody, url: '/' };
    case 'pomodoro':
      return n.ended === 'work'
        ? { title: t.workEndedTitle, body: n.next === 'long_break' ? t.longBreakBody : t.shortBreakBody, url: '/' }
        : { title: t.breakEndedTitle, body: t.workBody, url: '/' };
    case 'daily':
      return { title: t.dailyTitle, body: t.dailyBody, url: '/' };
    case 'exam_analysis':
      return { title: t.examTitle, body: t.examBody(n.count), url: '/denemeler' };
  }
}

/** Shown after "Tüm verileri sil" and before the first profile: nothing personal. */
export function emptyWidgetProps(): TodayWidgetProps {
  return {
    title: tr.widget.today,
    total: formatDuration(0),
    countingFrom: null,
    runningNote: null,
    goalLine: null,
    goalRatio: 0,
    goalFrom: null,
    goalTo: null,
    streakLine: null,
    countdownLine: null,
    nextBlockLine: null,
  };
}
