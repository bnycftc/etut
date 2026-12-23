/**
 * App-wide state: profile and the running study session. Thin glue between the pure domain
 * functions and on-device storage; holds no business rules of its own.
 */

import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import {
  type BackupCounts,
  backupCounts,
  type BackupData,
  type BackupFile,
  buildBackupFile,
  canUndoReplace,
  type ImportMode,
  importedProfile,
  keepSettingsNotInFile,
  mergeBackup,
  readReplaceUndo,
  replaceUndoComplete,
  replaceUndoExpired,
  serializeBackup,
} from '../domain/backup';
import { canUndoFinish } from '../domain/finish';
import { istanbulYear } from '../domain/istanbul-day';
import type { YksArea } from '../domain/net';
import {
  canDeclareBirthYear,
  changeExam,
  type ExamType,
  guardRecordAfter,
  type Profile,
  refreshSoloFlag,
} from '../domain/profile';
import {
  type ActiveSession,
  capStudyTime,
  type CompletedSession,
  creditAway,
  dismissAway,
  finishSession,
  isPaused,
  markSeen,
  onAppBackground,
  onAppForeground,
  onAppLaunch,
  pauseSession,
  resumeSession,
  skipBreak,
  type StartOptions,
  startSession,
} from '../domain/timer';
import { loadYoungestDeclaredBirthYear, storeYoungestDeclaredBirthYear } from '../storage/age-guard';
import { readBackupData, writeBackupData } from '../storage/backup';
import { newId } from '../storage/db';
import { enterDemo as enterDemoStorage, exitDemo as exitDemoStorage, isDemo } from '../storage/demo';
import {
  loadActiveSession,
  loadAwayRule,
  loadProfile,
  loadReplaceUndo,
  type ReplaceUndo,
  storeActiveSession,
  storeLastSubject,
  storeProfile,
  storeReplaceUndo,
} from '../storage/kv';
import { clearPendingRestore, recoverPendingRestore, savePendingRestore } from '../storage/restore-pending';
import { deleteSessionForUndo, saveSession } from '../storage/sessions';
import { recoverPendingWipe, wipeAllData } from '../storage/wipe';
import { flushPending, isSyncActive, stopSync, syncFinishedSession, syncPresence } from '../sync/session-sync';
import { DemoBand } from '../ui/demo-banner';
import { ScreenTopProvider } from '../ui/screen-top';
import { bumpVersions, type ChangedKinds, DATA_KINDS, type DataVersions, NO_CHANGES } from './data-kinds';

export type SaveProfileResult = 'ok' | 'age_blocked';

/** `timer_running`: the student's own timer runs (its session would be hidden behind the demo). */
export type EnterDemoResult = 'ok' | 'timer_running';

export type ImportResult =
  | { kind: 'done'; counts: BackupCounts }
  /** "Değiştir" not done (nothing written): the copy for "Geri al" does not read back… */
  | { kind: 'copy_unreadable' }
  /** …or would not put these back (they no longer fit the exam tables). */
  | { kind: 'copy_incomplete'; lostExams: number; lostTargets: number };

export interface UndoReplaceResult {
  counts: BackupCounts;
  /** Left out of the copy because they no longer fit the exam tables; the copy is then kept. */
  lostExams: number;
  lostTargets: number;
}

export interface FinishOptions {
  /** Save only this much study time (the student said a very long session was not all study). */
  maxStudyMs?: number;
}

interface AppStateValue {
  profile: Profile | null;
  /** Refuses a declaration that would raise the age above the K-17 record. */
  saveProfile: (profile: Profile) => SaveProfileResult;
  /** Changes only the exam and YKS area (never the declared birth year). `false` = incomplete. */
  updateExam: (examType: ExamType, yksArea: YksArea | null) => boolean;
  active: ActiveSession | null;
  start: (subjectId: string, options?: StartOptions) => void;
  pause: () => void;
  resume: () => void;
  skipBreak: () => void;
  finish: (options?: FinishOptions) => CompletedSession | null;
  /**
   * Takes back the last Bitir within the undo window (domain/finish.ts): the record is removed
   * and the session continues as it was. `false` = too late, or nothing to undo.
   */
  undoFinish: () => boolean;
  creditAway: () => void;
  dismissAway: () => void;
  /**
   * One version per kind of stored data (data-kinds.ts). A storage read keys on the versions of
   * the kinds it reads, so a change to another kind reloads nothing there.
   */
  dataVersions: DataVersions;
  /** Call after writing stored data, naming every kind written (`...DATA_KINDS`: all of them). */
  notifyDataChanged: (...kinds: ChangedKinds) => void;
  /** Throws when the data could not be deleted; the profile and the timer then stay as they are. */
  resetAll: () => void;
  /** Everything on this device as a backup file (nothing is written or sent). */
  createBackup: (appVersion: string) => BackupFile;
  /**
   * Writes the merged/replaced data and applies the K-17 profile rule. Before a replace, the data
   * on this device is kept as a copy for `undoReplace`, unless a copy from an earlier replace can
   * still be undone: that one is kept (the data in between came from a file the student has).
   * A replace whose new copy would not put everything back is refused.
   */
  importBackup: (file: BackupFile, mode: ImportMode) => ImportResult;
  /** Puts back the data from before the last replace; `null` = no copy (or an unreadable one). */
  undoReplace: () => UndoReplaceResult | null;
  /** The app shows example data ("Örnek verilerle gez"), not the student's own (storage/demo.ts). */
  demo: boolean;
  /**
   * Switches to example data built for the saved profile (`profile`: the one just saved, before
   * React state has it). Refused while the student's own timer runs.
   */
  enterDemo: (profile?: Profile) => Promise<EnterDemoResult>;
  /** Back to the student's own data; the example data is deleted. */
  exitDemo: () => void;
}

const AppStateContext = createContext<AppStateValue | null>(null);

/**
 * Keeps the K-17 record up to date: set for an under-15 declaration, removed once it no
 * longer means "under 15" (also covers profiles created before the record existed).
 */
function recordDeclaration(birthYear: number, currentYear: number): void {
  const previous = loadYoungestDeclaredBirthYear();
  const next = guardRecordAfter(previous, birthYear, currentYear);
  if (next !== previous) storeYoungestDeclaredBirthYear(next);
}

/**
 * Writes a restore: the profile and its K-17 record first, then the settings and rows
 * (`writeBackupData`, which puts its own part back). On an error the previous profile and record
 * are written again and the error is thrown. A cold start uses the pending snapshot if the app
 * stopped before the restore finished.
 */
function writeImport(
  data: BackupData,
  current: BackupData,
  previous: Profile | null,
  next: Profile | null,
  currentYear: number,
): void {
  const previousRecord = loadYoungestDeclaredBirthYear();
  savePendingRestore(current, previous, previousRecord);
  try {
    if (next !== null) {
      storeProfile(next);
      recordDeclaration(next.birthYear, currentYear);
    }
    writeBackupData(data);
  } catch (error) {
    // Each on its own: one that fails does not stop the other. The first error is the one to report.
    try {
      if (previous !== null) storeProfile(previous);
    } catch {}
    try {
      if (loadYoungestDeclaredBirthYear() !== previousRecord) storeYoungestDeclaredBirthYear(previousRecord);
    } catch {}
    try {
      clearPendingRestore();
    } catch {}
    throw error;
  }
  clearPendingRestore();
}

/**
 * After a replace that failed: its new copy goes and the one from before (`previous`) is back, so
 * the next replace takes a copy of the data as it is then. Only if the old data and profile read
 * back as they were; otherwise the new copy may be all that is left of them and stays.
 */
function dropUnusedCopy(previous: ReplaceUndo | null, data: BackupData, profile: Profile | null): void {
  try {
    const now = JSON.stringify([readBackupData(), loadProfile()]);
    if (now === JSON.stringify([data, profile])) storeReplaceUndo(previous);
  } catch {
    // The copy stays; the error of the replace is the one to report.
  }
}

function initialProfile(): Profile | null {
  recoverPendingWipe();
  recoverPendingRestore();
  const stored = loadProfile();
  if (stored === null) {
    // No profile (e.g. after "delete all"): only drop a record that has expired.
    const record = loadYoungestDeclaredBirthYear();
    if (record !== null && guardRecordAfter(record, record, istanbulYear(Date.now())) === null) {
      storeYoungestDeclaredBirthYear(null);
    }
    return null;
  }
  recordDeclaration(stored.birthYear, istanbulYear(Date.now()));
  const refreshed = refreshSoloFlag(stored, istanbulYear(Date.now()));
  if (refreshed !== stored) storeProfile(refreshed);
  return refreshed;
}

/** How often a running timer records `lastSeenAt` (must stay below the 10 s tolerance). */
const HEARTBEAT_MS = 5_000;

/** A persisted session is judged on cold start too (killed in background or foreground). */
function initialActive(): ActiveSession | null {
  const stored = loadActiveSession();
  if (stored === null) return null;
  const next = onAppLaunch(stored, Date.now(), loadAwayRule());
  if (next !== stored) storeActiveSession(next);
  return next;
}

export function AppStateProvider({ children }: { children: ReactNode }) {
  const [profile, setProfile] = useState<Profile | null>(initialProfile);
  const [active, setActiveState] = useState<ActiveSession | null>(initialActive);
  const [dataVersions, setDataVersions] = useState<DataVersions>(NO_CHANGES);
  // Read once on a cold start: the flag survives a restart (the demo files are opened again).
  const [demo, setDemo] = useState(isDemo);
  const activeRef = useRef(active);
  const lastFinish = useRef<{ previous: ActiveSession; completed: CompletedSession; at: number } | null>(null);

  function setActive(next: ActiveSession | null) {
    if (next === activeRef.current) return;
    activeRef.current = next;
    setActiveState(next);
    storeActiveSession(next);
  }

  function update(fn: (s: ActiveSession) => ActiveSession) {
    const current = activeRef.current;
    if (current !== null) setActive(fn(current));
  }

  const notifyDataChanged = (...kinds: ChangedKinds) => setDataVersions((v) => bumpVersions(v, kinds));

  // The copy kept for "Geri al" holds a full copy of the data: drop it once its day is over,
  // whether or not the backup screen is opened again. Checked at start and on every return to
  // the app (a suspended app is not restarted), as the legal texts say.
  useEffect(() => {
    const dropExpiredUndo = () => {
      const undo = loadReplaceUndo();
      if (undo !== null && replaceUndoExpired(undo.createdAt, Date.now())) storeReplaceUndo(null);
    };
    dropExpiredUndo();
    const subscription = AppState.addEventListener('change', (status) => {
      if (status === 'active') dropExpiredUndo();
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (status) => {
      // 'inactive' (Control Center, notification shade, app switcher peek) is not "leaving".
      if (status === 'background') update((s) => onAppBackground(s, Date.now()));
      else if (status === 'active') {
        update((s) => onAppForeground(s, Date.now(), loadAwayRule()));
        // Nothing of the example data leaves the device.
        if (!isDemo()) flushPending();
      }
    });
    // Group module only (no-op otherwise): send sessions that were finished offline.
    if (!isDemo()) flushPending();
    return () => subscription.remove();
  }, []);

  // Heartbeat: persisted only (ref + storage), no re-render; the UI never shows lastSeenAt.
  const running = active !== null && !isPaused(active);
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => {
      const current = activeRef.current;
      if (current === null) return;
      const next = markSeen(current, Date.now());
      if (next !== current) {
        activeRef.current = next;
        storeActiveSession(next);
      }
    }, HEARTBEAT_MS);
    return () => clearInterval(id);
  }, [running]);

  // Live status for the group module (no-op unless it is on and an account exists).
  const activeId = active?.id ?? null;
  useEffect(() => {
    if (!demo) syncPresence(activeRef.current);
  }, [activeId, running, demo]);

  const value: AppStateValue = {
    profile,
    saveProfile: (p) => {
      const year = istanbulYear(Date.now());
      if (!canDeclareBirthYear(p.birthYear, loadYoungestDeclaredBirthYear(), year)) {
        return 'age_blocked';
      }
      recordDeclaration(p.birthYear, year);
      storeProfile(p);
      setProfile(p);
      return 'ok';
    },
    updateExam: (examType, yksArea) => {
      const next = profile === null ? null : changeExam(profile, examType, yksArea);
      if (next === null) return false;
      // No data kind: the profile is React state, and reads that depend on it key on it.
      storeProfile(next);
      setProfile(next);
      return true;
    },
    active,
    start: (subjectId, options) => {
      if (activeRef.current !== null) return;
      storeLastSubject(subjectId);
      setActive(startSession(newId(), subjectId, Date.now(), options));
    },
    pause: () => update((s) => pauseSession(s, Date.now())),
    resume: () => update((s) => resumeSession(s, Date.now())),
    skipBreak: () => update((s) => skipBreak(s, Date.now())),
    finish: (options) => {
      const current = activeRef.current;
      if (current === null) return null;
      const now = Date.now();
      const finished = finishSession(current, now);
      const completed = options?.maxStudyMs === undefined ? finished : capStudyTime(finished, options.maxStudyMs);
      if (completed.durationMs > 0) {
        saveSession(completed, now);
        if (!demo) syncFinishedSession(completed, now);
      }
      setActive(null);
      // Undo only while nothing left the device (group module off or no account, or example data).
      lastFinish.current = !demo && isSyncActive() ? null : { previous: current, completed, at: now };
      notifyDataChanged('sessions');
      return completed;
    },
    undoFinish: () => {
      const last = lastFinish.current;
      lastFinish.current = null;
      if (last === null || activeRef.current !== null || !canUndoFinish(last.at, Date.now())) return false;
      if (last.completed.durationMs > 0) deleteSessionForUndo(last.completed.id);
      // Fresh heartbeat: the seconds the summary was shown are not mistaken for time away.
      setActive(markSeen(last.previous, Date.now()));
      notifyDataChanged('sessions');
      return true;
    },
    creditAway: () => update(creditAway),
    dismissAway: () => update(dismissAway),
    dataVersions,
    notifyDataChanged,
    resetAll: () => {
      const wipe = () => {
        try {
          wipeAllData();
        } catch (error) {
          // Part of it may be gone: the lists show what is left.
          notifyDataChanged(...DATA_KINDS);
          throw error;
        }
      };
      // In demo mode "delete all" deletes the example data only (storage/wipe.ts): the student's
      // own data, profile and group account stay.
      if (demo) {
        wipe();
        switchedData(false);
        return;
      }
      // No heartbeat or retry may outlive the data (and the group account) it belongs to.
      stopSync();
      wipe();
      lastFinish.current = null;
      activeRef.current = null;
      setActiveState(null);
      setProfile(null);
      notifyDataChanged(...DATA_KINDS);
    },
    createBackup: (appVersion) => buildBackupFile(readBackupData(), profile, Date.now(), appVersion),
    importBackup: (file, mode) => {
      const current = readBackupData();
      const now = Date.now();
      const undo = loadReplaceUndo();
      let copied = false;
      // Everything here is about to go: keep a copy on this device so "Geri al" can bring it back.
      // A second replace within the window keeps the first copy: "Geri al" always goes back to the
      // data from before the first replace, which no file may hold.
      if (mode === 'replace' && (undo === null || !canUndoReplace(undo.createdAt, now))) {
        const text = serializeBackup(buildBackupFile(current, profile, now, ''));
        // Read it back before anything goes: no replace without a copy that brings all of it back.
        const copy = readReplaceUndo(text);
        if (copy === null) return { kind: 'copy_unreadable' };
        if (!replaceUndoComplete(copy)) {
          return { kind: 'copy_incomplete', lostExams: copy.lostExams, lostTargets: copy.lostTargets };
        }
        storeReplaceUndo({ createdAt: now, text, allSettings: true });
        copied = true;
      }
      try {
        const incoming =
          mode === 'replace' ? { ...file, settings: keepSettingsNotInFile(current.settings, file.settings) } : file;
        return { kind: 'done', counts: importData(current, incoming, mode) };
      } catch (error) {
        if (copied) dropUnusedCopy(undo, current, profile);
        throw error;
      }
    },
    undoReplace: () => {
      const undo = loadReplaceUndo();
      if (undo === null) return null;
      const copy = readReplaceUndo(undo.text);
      // An unreadable copy is kept (it may still be all there is); a used one is not, unless it
      // holds something this version could not put back.
      if (copy === null) return null;
      const current = readBackupData();
      // A copy from before every setting was backed up: the ones it lacks stay as they are.
      const file = undo.allSettings
        ? copy.file
        : { ...copy.file, settings: keepSettingsNotInFile(current.settings, copy.file.settings) };
      const counts = importData(current, file, 'replace');
      try {
        if (replaceUndoComplete(copy)) storeReplaceUndo(null);
      } catch {
        // The data is back; a copy that could not be deleted goes when its day is over.
      }
      return { counts, lostExams: copy.lostExams, lostTargets: copy.lostTargets };
    },
    demo,
    enterDemo: async (saved) => {
      const p = saved ?? profile ?? loadProfile();
      if (p === null) return 'ok';
      const result = enterDemoStorage(p, Date.now());
      if (result === 'ok') switchedData(true);
      return result;
    },
    exitDemo: () => {
      if (!isDemo()) return;
      exitDemoStorage();
      switchedData(false);
    },
  };

  /**
   * After the data files changed under the app (into or out of demo mode): the running session is
   * the one stored in the files now open (not written back), and every read loads again.
   */
  function switchedData(on: boolean) {
    lastFinish.current = null;
    const next = initialActive();
    activeRef.current = next;
    setActiveState(next);
    setDemo(on);
    notifyDataChanged(...DATA_KINDS);
  }

  function importData(current: BackupData, file: BackupFile, mode: ImportMode): BackupCounts {
    const merged = mergeBackup(current, file, mode);
    // K-17: the declared age can only stay or get younger; the record follows it.
    const year = istanbulYear(Date.now());
    const next = profile === null ? null : importedProfile(profile, file.profile, mode, year);
    writeImport(merged, current, profile, next, year);
    if (next !== null) setProfile(next);
    notifyDataChanged(...DATA_KINDS);
    return backupCounts(merged);
  }

  // Demo mode: the "Örnek veriler · Çık" band at the top of every screen.
  return (
    <AppStateContext.Provider value={value}>
      <ScreenTopProvider value={demo ? <DemoBand onExit={value.exitDemo} /> : null}>{children}</ScreenTopProvider>
    </AppStateContext.Provider>
  );
}

export function useAppState(): AppStateValue {
  const value = useContext(AppStateContext);
  if (value === null) throw new Error('useAppState must be used inside AppStateProvider');
  return value;
}

/**
 * Reads from storage once per `key` (e.g. `${day}|${dataVersions.sessions}`) and caches the result.
 * Storage reads are synchronous, so the new value is available in the same render.
 */
export function useStored<T>(key: string, load: () => T): T {
  // Kept out of the React Compiler (app.json experiments.reactCompiler): it memoises the `load()`
  // call below on `load` alone, and callers pass loaders whose identity does not change with `key`
  // (module functions, or inline closures the compiler memoised), so only the first key change
  // read storage again. Screens then showed stale data until a reload
  // (src/state/__tests__/use-stored-compiler.test.tsx).
  'use no memo';
  const [cache, setCache] = useState(() => ({ key, value: load() }));
  if (cache.key !== key) {
    const value = load();
    setCache({ key, value });
    return value;
  }
  return cache.value;
}

/** Refresh interval of `useNow` when nothing is running (keeps "today" correct after midnight). */
const IDLE_REFRESH_MS = 60_000;

/**
 * Current time for rendering: every `intervalMs` while `fast`, otherwise once a minute, and
 * immediately whenever the app returns to the foreground.
 */
export function useNow(fast: boolean, intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), fast ? intervalMs : IDLE_REFRESH_MS);
    const subscription = AppState.addEventListener('change', (status) => {
      if (status === 'active') setNow(Date.now());
    });
    return () => {
      clearInterval(id);
      subscription.remove();
    };
  }, [fast, intervalMs]);
  return now;
}
