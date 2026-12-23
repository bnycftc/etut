/**
 * Small synchronous key-value store (expo-sqlite/kv-store, no extra native module).
 * Used for state that must be readable before the first render: profile and the running timer.
 * The student's data (goal, targets, exam date, timer settings, running timer, reminders) goes
 * through `kvStore()`, so demo mode keeps it in its own file; the profile and the device's own
 * state (tips, backup reminder, Live Activity record…) stay in the default store.
 */

import * as SQLite from 'expo-sqlite';
import Storage from 'expo-sqlite/kv-store';

import type { DayKey } from '../domain/istanbul-day';
import type { LiveActivityRecord } from '../domain/live-timer';
import {
  DEFAULT_POMODORO,
  isPomodoroConfig,
  normalizePomodoroConfig,
  type PomodoroConfig,
} from '../domain/pomodoro';
import { type ExamType, isProfile, type Profile } from '../domain/profile';
import { normalizeReminderPrefs, type ReminderPrefs } from '../domain/reminders';
import { clampGoalMinutes, type GoalHistory, normalizeGoalHistory, withGoalChange } from '../domain/streak';
import { type ActiveSession, type AwayRule, DEFAULT_AWAY_RULE, toActiveSession } from '../domain/timer';
import { parseWidgetTipState, type WidgetTipState } from '../domain/widget-tip';
import { kvStore } from './kv-store';

const KEYS = {
  profile: 'etut.profile.v1',
  activeSession: 'etut.activeSession.v1',
  lastSubject: 'etut.lastSubject.v1',
  dailyGoal: 'etut.dailyGoalMinutes.v1',
  dailyGoalHistory: 'etut.dailyGoalHistory.v1',
  pomodoroConfig: 'etut.pomodoroConfig.v1',
  timerMode: 'etut.timerMode.v1',
  examDate: 'etut.examDate.v1',
  netTargets: 'etut.netTargets.v1',
  tipsSeen: 'etut.tipsSeen.v1',
  reminderPrefs: 'etut.reminderPrefs.v1',
  remindersConfirmed: 'etut.remindersConfirmed.v1',
  liveActivity: 'etut.liveActivity.v1',
  keepAwake: 'etut.keepAwake.v1',
  awayRule: 'etut.awayRule.v1',
  replaceUndo: 'etut.replaceUndo.v1',
  lastBackupAt: 'etut.lastBackupAt.v1',
  backupNudgeDismissedAt: 'etut.backupNudgeDismissedAt.v1',
  widgetTip: 'etut.widgetTip.v1',
} as const;

export type TimerMode = 'stopwatch' | 'pomodoro';

function readJson(key: string, store: Pick<typeof Storage, 'getItemSync'> = Storage): unknown {
  const raw = store.getItemSync(key);
  if (raw === null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function loadProfile(): Profile | null {
  const value = readJson(KEYS.profile);
  return isProfile(value) ? value : null;
}

export function storeProfile(profile: Profile | null): void {
  if (profile === null) Storage.removeItemSync(KEYS.profile);
  else Storage.setItemSync(KEYS.profile, JSON.stringify(profile));
}

export function loadActiveSession(): ActiveSession | null {
  return toActiveSession(readJson(KEYS.activeSession, kvStore()));
}

export function storeActiveSession(session: ActiveSession | null): void {
  if (session === null) kvStore().removeItemSync(KEYS.activeSession);
  else kvStore().setItemSync(KEYS.activeSession, JSON.stringify(session));
}

export function loadLastSubject(): string | null {
  return kvStore().getItemSync(KEYS.lastSubject);
}

export function storeLastSubject(subjectId: string): void {
  kvStore().setItemSync(KEYS.lastSubject, subjectId);
}

/** Daily study goal in minutes; `null` = no goal. */
export function loadDailyGoal(): number | null {
  const value = readJson(KEYS.dailyGoal, kvStore());
  return typeof value === 'number' && Number.isFinite(value) ? clampGoalMinutes(value) : null;
}

/** Changes of the daily goal (`withGoalChange`); empty = none kept. */
export function loadDailyGoalHistory(): GoalHistory {
  return normalizeGoalHistory(readJson(KEYS.dailyGoalHistory, kvStore()));
}

function writeDailyGoal(minutes: number | null, history: GoalHistory): void {
  // The history first: if the app stops in between, the old goal stays in force for today (today
  // goes by the goal key, or by the history while a raise waits for tomorrow) and the days before
  // keep theirs; the other way round, a first change could judge every past day by the new goal.
  if (history.length === 0) kvStore().removeItemSync(KEYS.dailyGoalHistory);
  else kvStore().setItemSync(KEYS.dailyGoalHistory, JSON.stringify(history));
  if (minutes === null) kvStore().removeItemSync(KEYS.dailyGoal);
  else kvStore().setItemSync(KEYS.dailyGoal, JSON.stringify(minutes));
}

/**
 * The student sets the goal (`null` = off) on the Istanbul day `today`, having studied `todayMs`
 * today so far; the history notes the change (a raise after today's goal was met starts tomorrow).
 */
export function storeDailyGoal(minutes: number | null, today: DayKey, todayMs = 0): void {
  const next = minutes === null ? null : clampGoalMinutes(minutes);
  writeDailyGoal(next, withGoalChange(loadDailyGoalHistory(), loadDailyGoal(), next, today, todayMs));
}

/** Puts back a goal with its history exactly (backup restore). */
export function restoreDailyGoal(minutes: number | null, history: GoalHistory): void {
  writeDailyGoal(minutes === null ? null : clampGoalMinutes(minutes), normalizeGoalHistory(history));
}

export function loadPomodoroConfig(): PomodoroConfig {
  const value = readJson(KEYS.pomodoroConfig, kvStore());
  return isPomodoroConfig(value) ? normalizePomodoroConfig(value) : DEFAULT_POMODORO;
}

export function storePomodoroConfig(config: PomodoroConfig): void {
  kvStore().setItemSync(KEYS.pomodoroConfig, JSON.stringify(normalizePomodoroConfig(config)));
}

export function loadTimerMode(): TimerMode {
  return kvStore().getItemSync(KEYS.timerMode) === 'pomodoro' ? 'pomodoro' : 'stopwatch';
}

export function storeTimerMode(mode: TimerMode): void {
  kvStore().setItemSync(KEYS.timerMode, mode);
}

/** Exam date set by the student, per exam type (overrides the built-in estimate). */
export function loadCustomExamDate(examType: ExamType): DayKey | null {
  const value = readJson(KEYS.examDate, kvStore());
  if (typeof value !== 'object' || value === null) return null;
  const day = (value as Record<string, unknown>)[examType];
  return typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
}

export function storeCustomExamDate(examType: ExamType, day: DayKey | null): void {
  const current = readJson(KEYS.examDate, kvStore());
  const next: Record<string, unknown> =
    typeof current === 'object' && current !== null ? { ...(current as Record<string, unknown>) } : {};
  if (day === null) delete next[examType];
  else next[examType] = day;
  kvStore().setItemSync(KEYS.examDate, JSON.stringify(next));
}

/** Target nets keyed by `targetKey(kind, sectionId)`. */
export function loadNetTargets(): Record<string, number> {
  const value = readJson(KEYS.netTargets, kvStore());
  if (typeof value !== 'object' || value === null) return {};
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
  }
  return out;
}

export function storeNetTarget(key: string, target: number | null): void {
  const next = loadNetTargets();
  if (target === null) delete next[key];
  else next[key] = target;
  kvStore().setItemSync(KEYS.netTargets, JSON.stringify(next));
}

/** Replaces every target net (backup restore). */
export function storeNetTargets(targets: Record<string, number>): void {
  kvStore().setItemSync(KEYS.netTargets, JSON.stringify(targets));
}

/** Pomodoro lengths as stored; `null` = never changed (the defaults apply). */
export function loadStoredPomodoroConfig(): PomodoroConfig | null {
  const value = readJson(KEYS.pomodoroConfig, kvStore());
  return isPomodoroConfig(value) ? normalizePomodoroConfig(value) : null;
}

/** Timer mode as stored; `null` = never chosen. */
export function loadStoredTimerMode(): TimerMode | null {
  const value = kvStore().getItemSync(KEYS.timerMode);
  return value === 'pomodoro' || value === 'stopwatch' ? value : null;
}

/** `null` removes the stored values (backup restore). */
export function restoreTimerSettings(mode: TimerMode | null, pomodoro: PomodoroConfig | null): void {
  if (mode === null) kvStore().removeItemSync(KEYS.timerMode);
  else kvStore().setItemSync(KEYS.timerMode, mode);
  if (pomodoro === null) kvStore().removeItemSync(KEYS.pomodoroConfig);
  else storePomodoroConfig(pomodoro);
}

export function clearLastSubject(): void {
  kvStore().removeItemSync(KEYS.lastSubject);
}

/** The short first-use tips were shown and closed. */
export function loadTipsSeen(): boolean {
  return Storage.getItemSync(KEYS.tipsSeen) === '1';
}

export function storeTipsSeen(): void {
  Storage.setItemSync(KEYS.tipsSeen, '1');
}

/** Ayarlar → "Turu yeniden göster": the tips appear again on the timer screen. */
export function clearTipsSeen(): void {
  Storage.removeItemSync(KEYS.tipsSeen);
}

export function loadReminderPrefs(): ReminderPrefs {
  return loadStoredReminderPrefs() ?? normalizeReminderPrefs(null);
}

export function loadStoredReminderPrefs(): ReminderPrefs | undefined {
  const value = readJson(KEYS.reminderPrefs, kvStore());
  return value === null ? undefined : normalizeReminderPrefs(value);
}

export function storeReminderPrefs(prefs: ReminderPrefs): void {
  kvStore().setItemSync(KEYS.reminderPrefs, JSON.stringify(normalizeReminderPrefs(prefs)));
}

/**
 * The student turned reminders on through the explanation screen (cleared by "Tüm verileri sil").
 * Kept with the prefs in `kvStore()`: a confirmation given in demo mode goes with the demo file.
 */
export function loadRemindersConfirmed(): boolean {
  return readJson(KEYS.remindersConfirmed, kvStore()) === true;
}

export function storeRemindersConfirmed(): void {
  kvStore().setItemSync(KEYS.remindersConfirmed, 'true');
}

export function restoreReminders(prefs: ReminderPrefs | undefined, confirmed: boolean): void {
  if (prefs === undefined) kvStore().removeItemSync(KEYS.reminderPrefs);
  else storeReminderPrefs(prefs);
  if (confirmed) storeRemindersConfirmed();
  else kvStore().removeItemSync(KEYS.remindersConfirmed);
}

/** The Live Activity the app last started (iOS); `null` = none. */
export function loadLiveActivityRecord(): LiveActivityRecord | null {
  const value = readJson(KEYS.liveActivity);
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.sessionId !== 'string' || typeof v.startedAt !== 'number') return null;
  const record: LiveActivityRecord = { sessionId: v.sessionId, startedAt: v.startedAt };
  if (v.dismissed === true) record.dismissed = true;
  if (v.retried === true) record.retried = true;
  return record;
}

export function storeLiveActivityRecord(record: LiveActivityRecord | null): void {
  if (record === null) Storage.removeItemSync(KEYS.liveActivity);
  else Storage.setItemSync(KEYS.liveActivity, JSON.stringify(record));
}

/**
 * Keep the screen on while the timer runs on the timer screen. Default off (the default away rule
 * 'count' does not turn a locked phone into a break); an explicit choice is kept.
 */
export function loadKeepAwake(): boolean {
  return loadStoredKeepAwake() ?? false;
}

export function loadStoredKeepAwake(): boolean | undefined {
  const stored = kvStore().getItemSync(KEYS.keepAwake);
  return stored === '1' ? true : stored === '0' ? false : undefined;
}

export function storeKeepAwake(on: boolean): void {
  kvStore().setItemSync(KEYS.keepAwake, on ? '1' : '0');
}

/** What leaving the app while the timer runs means: the student's choice, else `DEFAULT_AWAY_RULE`. */
export function loadAwayRule(): AwayRule {
  return loadStoredAwayRule() ?? DEFAULT_AWAY_RULE;
}

export function loadStoredAwayRule(): AwayRule | undefined {
  const stored = kvStore().getItemSync(KEYS.awayRule);
  return stored === 'ask' || stored === 'count' ? stored : undefined;
}

export function storeAwayRule(rule: AwayRule): void {
  kvStore().setItemSync(KEYS.awayRule, rule);
}

export function restoreTimerSafety(keepAwake: boolean | undefined, awayRule: AwayRule | undefined): void {
  if (keepAwake === undefined) kvStore().removeItemSync(KEYS.keepAwake);
  else storeKeepAwake(keepAwake);
  if (awayRule === undefined) kvStore().removeItemSync(KEYS.awayRule);
  else storeAwayRule(awayRule);
}

/** Copy of this device's data taken right before a "Değiştir" restore (for "Geri al"). */
export interface ReplaceUndo {
  createdAt: number;
  /** The data as a backup file (`serializeBackup`). */
  text: string;
  /** The copy holds every setting: one it lacks was not set. Copies made by 0.5.x do not have this. */
  allSettings?: true;
}

export function loadReplaceUndo(): ReplaceUndo | null {
  const value = readJson(KEYS.replaceUndo);
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.createdAt !== 'number' || typeof v.text !== 'string') return null;
  const undo: ReplaceUndo = { createdAt: v.createdAt, text: v.text };
  return v.allSettings === true ? { ...undo, allSettings: true } : undo;
}

export function storeReplaceUndo(undo: ReplaceUndo | null): void {
  if (undo === null) Storage.removeItemSync(KEYS.replaceUndo);
  else Storage.setItemSync(KEYS.replaceUndo, JSON.stringify(undo));
}

function readTime(key: string): number | null {
  const value = readJson(key);
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** When a backup file was last created and handed to the share sheet; `null` = never. */
export function loadLastBackupAt(): number | null {
  return readTime(KEYS.lastBackupAt);
}

export function storeLastBackupAt(ms: number): void {
  Storage.setItemSync(KEYS.lastBackupAt, JSON.stringify(ms));
}

/** When the student closed the backup reminder card ("Şimdi değil"); `null` = never. */
export function loadBackupNudgeDismissedAt(): number | null {
  return readTime(KEYS.backupNudgeDismissedAt);
}

export function storeBackupNudgeDismissedAt(ms: number): void {
  Storage.setItemSync(KEYS.backupNudgeDismissedAt, JSON.stringify(ms));
}

/** The one-time widget card on the timer screen (rule: domain/widget-tip.ts). */
export function loadWidgetTip(): WidgetTipState {
  return parseWidgetTipState(Storage.getItemSync(KEYS.widgetTip));
}

export function storeWidgetTip(state: WidgetTipState): void {
  if (state === 'waiting') Storage.removeItemSync(KEYS.widgetTip);
  else Storage.setItemSync(KEYS.widgetTip, state);
}

/** expo-sqlite/kv-store keeps its rows in this database file (expo-sqlite src/Storage.ts). */
const KV_DB_NAME = 'ExpoSQLiteStorage';

/** Deletes every key and compacts the kv-store file so deleted values do not linger on disk. */
export function wipeKeyValueStore(): void {
  Storage.clearSync();
  // Compaction is best effort: the rows are already deleted at this point.
  try {
    // A separate native connection, so closing it cannot close the one kv-store keeps open.
    const kvDb = SQLite.openDatabaseSync(KV_DB_NAME, { useNewConnection: true });
    try {
      kvDb.execSync('PRAGMA wal_checkpoint(TRUNCATE); VACUUM;');
    } finally {
      kvDb.closeSync();
    }
  } catch {
    // Ignore: a locked file only means the free pages are reused later instead of now.
  }
}
