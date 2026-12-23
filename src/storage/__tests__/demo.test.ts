/// <reference types="node" />
/**
 * @jest-environment node
 *
 * Demo mode (storage/demo.ts) on the real storage layer: db.ts, kv.ts, kv-store.ts, backup.ts and
 * wipe.ts run unchanged over Node's SQLite behind expo-sqlite and an in-memory kv-store per file
 * name. What is checked: the student's own database file and data keys are the same before and
 * after enter → use → exit; the demo files are deleted on exit; a running timer blocks entering;
 * the flag survives a restart (fresh modules over the same "disk") and reopens the demo files.
 */

import { buildBackupFile, parseBackup, serializeBackup } from '../../domain/backup';
import { type CsvLabels, examRows, sessionRows, toCsv } from '../../domain/csv';
import { startSession } from '../../domain/timer';

interface MockDisk {
  sql: Map<string, unknown>;
  kv: Map<string, Map<string, string>>;
  open: Map<string, number>;
  /** Storage calls that throw, e.g. `set etut.demoMode.v1`, `close etut.db`. */
  fail?: Set<string>;
}

// The "disk" outlives the module registry, so a fresh set of modules (a restart) sees it.
jest.mock('expo-sqlite/kv-store', () => {
  const g = globalThis as unknown as { mockDisk?: MockDisk };
  g.mockDisk ??= { sql: new Map(), kv: new Map(), open: new Map() };
  const disk = g.mockDisk;
  class SQLiteStorage {
    constructor(private readonly name = 'ExpoSQLiteStorage') {}
    private rows(): Map<string, string> {
      let rows = disk.kv.get(this.name);
      if (rows === undefined) {
        rows = new Map();
        disk.kv.set(this.name, rows);
      }
      return rows;
    }
    getItemSync(key: string) {
      return this.rows().get(key) ?? null;
    }
    setItemSync(key: string, value: string) {
      if (disk.fail?.has(`set ${key}`)) throw new Error(`set ${key} failed`);
      this.rows().set(key, value);
    }
    removeItemSync(key: string) {
      if (disk.fail?.has(`remove ${key}`)) throw new Error(`remove ${key} failed`);
      this.rows().delete(key);
    }
    clearSync() {
      if (disk.fail?.has('clear kv')) throw new Error('clear kv failed');
      this.rows().clear();
    }
    closeSync() {
      if (disk.fail?.has(`close ${this.name}`)) throw new Error(`close ${this.name} failed`);
    }
  }
  return { __esModule: true, default: new SQLiteStorage(), SQLiteStorage };
});

jest.mock('expo-sqlite', () => {
  const { DatabaseSync } = require('node:sqlite');
  const g = globalThis as unknown as { mockDisk?: MockDisk };
  g.mockDisk ??= { sql: new Map(), kv: new Map(), open: new Map() };
  const disk = g.mockDisk;
  const args = (p: unknown[]) => p.map((v) => (v === undefined ? null : v));
  return {
    openDatabaseSync: (name: string) => {
      if (!disk.sql.has(name)) disk.sql.set(name, new DatabaseSync(':memory:'));
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const db = disk.sql.get(name) as any;
      disk.open.set(name, (disk.open.get(name) ?? 0) + 1);
      let closed = false;
      return {
        getAllSync: (sql: string, ...p: unknown[]) => db.prepare(sql).all(...args(p)),
        getFirstSync: (sql: string, ...p: unknown[]) => db.prepare(sql).get(...args(p)) ?? null,
        runSync: (sql: string, ...p: unknown[]) => db.prepare(sql).run(...args(p)),
        execSync: (sql: string) => db.exec(sql),
        isInTransactionSync: () => db.isTransaction,
        withTransactionSync: (fn: () => void) => {
          if (disk.fail?.has(`write ${name}`)) throw new Error(`write ${name} failed`);
          db.exec('BEGIN');
          try {
            fn();
            db.exec('COMMIT');
          } catch (error) {
            db.exec('ROLLBACK');
            throw error;
          }
        },
        prepareSync: (sql: string) => {
          const statement = db.prepare(sql);
          return { executeSync: (...p: unknown[]) => statement.run(...args(p)), finalizeSync: () => {} };
        },
        closeSync: () => {
          if (!closed) disk.open.set(name, (disk.open.get(name) ?? 1) - 1);
          closed = true;
          if (disk.fail?.has(`close ${name}`)) throw new Error(`close ${name} failed`);
        },
      };
    },
    // Like iOS: an open file cannot be deleted, a missing one is an error.
    deleteDatabaseSync: (name: string) => {
      if ((disk.open.get(name) ?? 0) > 0) throw new Error(`${name} is open`);
      if (!disk.sql.has(name) && !disk.kv.has(name)) throw new Error(`${name} not found`);
      disk.sql.delete(name);
      disk.kv.delete(name);
    },
  };
});

type Modules = {
  demo: typeof import('../demo');
  db: typeof import('../db');
  kv: typeof import('../kv');
  backup: typeof import('../backup');
  sessions: typeof import('../sessions');
  subjectTargets: typeof import('../subject-targets');
  wipe: typeof import('../wipe');
  studyPlan: typeof import('../study-plan');
  restorePending: typeof import('../restore-pending');
  ageGuard: typeof import('../age-guard');
};

/** A fresh set of modules over the same disk: what the app sees after a restart. */
function load(): Modules {
  let m: Modules | undefined;
  jest.isolateModules(() => {
    m = {
      demo: require('../demo'),
      db: require('../db'),
      kv: require('../kv'),
      backup: require('../backup'),
      sessions: require('../sessions'),
      subjectTargets: require('../subject-targets'),
      wipe: require('../wipe'),
      studyPlan: require('../study-plan'),
      restorePending: require('../restore-pending'),
      ageGuard: require('../age-guard'),
    };
  });
  return m!;
}

const disk = (): MockDisk => {
  const g = globalThis as unknown as { mockDisk?: MockDisk };
  g.mockDisk ??= { sql: new Map(), kv: new Map(), open: new Map() };
  return g.mockDisk;
};
const NOW = Date.UTC(2026, 9, 12, 9, 0);
const PROFILE = { birthYear: 2008, examType: 'YKS', yksArea: 'esit_agirlik', soloOnly: false, createdAt: 1 } as const;
const REAL_SESSION = {
  id: 'real-1',
  subjectId: 'tarih',
  topicId: null,
  startedAt: NOW - 3 * 3_600_000,
  endedAt: NOW - 2 * 3_600_000,
  pauses: [],
  durationMs: 3_600_000,
  source: 'timer' as const,
};

/** Rows of the student's own database file, read directly. */
function realRows(): unknown[] {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = disk().sql.get('etut.db') as any;
  return ['sessions', 'mock_exams', 'mock_exam_scores', 'mock_exam_marks', 'topic_progress', 'sync_outbox'].map((t) =>
    db.prepare(`SELECT * FROM ${t}`).all(),
  );
}

let m: Modules;
let realKvBefore: [string, string][];
let realRowsBefore: unknown[];

beforeEach(() => {
  const d = disk();
  d.sql.clear();
  d.kv.clear();
  d.open.clear();
  d.fail = new Set();
  m = load();
  // The student's own data.
  m.kv.storeProfile(PROFILE);
  m.sessions.saveSession(REAL_SESSION, NOW);
  m.kv.storeDailyGoal(60, '2026-10-12');
  m.kv.storeNetTarget('TYT:turkce', 30);
  m.kv.storeLastSubject('tarih');
  m.kv.storeReminderPrefs({ ...m.kv.loadReminderPrefs() });
  m.subjectTargets.storeSubjectTarget('tarih', 120);
  realKvBefore = [...d.kv.get('ExpoSQLiteStorage')!.entries()];
  realRowsBefore = realRows();
});

it('keeps the real data the same through enter → use → exit and deletes the demo files', () => {
  const realBackup = m.backup.readBackupData();
  expect(m.demo.isDemo()).toBe(false);

  expect(m.demo.enterDemo(PROFILE, NOW)).toBe('ok');
  expect(m.demo.isDemo()).toBe(true);
  expect(m.db.databaseFile()).toBe('etut-demo.db');
  const demo = m.backup.readBackupData();
  expect(demo.sessions.length).toBeGreaterThan(60);
  expect(demo.sessions.some((s) => s.id === 'real-1')).toBe(false);
  expect(demo.settings.dailyGoalMinutes).toBe(150);
  expect(demo.exams.map((e) => e.kind)).toContain('AYT_EA');
  // The profile stays the student's own.
  expect(m.kv.loadProfile()).toEqual(PROFILE);

  // Using the app in demo mode.
  m.sessions.saveSession({ ...REAL_SESSION, id: 'demo-new' }, NOW);
  m.kv.storeDailyGoal(30, '2026-10-12');
  m.kv.storeNetTarget('TYT:turkce', 38);
  m.kv.storeActiveSession(startSession('demo-run', 'matematik', NOW));
  m.subjectTargets.storeSubjectTarget('matematik', 600);
  expect(m.kv.loadDailyGoal()).toBe(30);

  // Nothing of the student's own changed meanwhile (only the flag was added).
  expect(realRows()).toEqual(realRowsBefore);
  const realKv = new Map(disk().kv.get('ExpoSQLiteStorage'));
  expect(realKv.get('etut.demoMode.v1')).toBe('1');
  realKv.delete('etut.demoMode.v1');
  expect([...realKv.entries()]).toEqual(realKvBefore);

  m.demo.exitDemo();
  expect(m.demo.isDemo()).toBe(false);
  expect(m.db.databaseFile()).toBe('etut.db');
  expect(m.backup.readBackupData()).toEqual(realBackup);
  expect(m.kv.loadActiveSession()).toBeNull();
  expect([...disk().kv.get('ExpoSQLiteStorage')!.entries()]).toEqual(realKvBefore);
  expect(disk().sql.has('etut-demo.db')).toBe(false);
  expect(disk().kv.has('etut-demo-kv')).toBe(false);
});

it('a reminder turned on in demo mode stays in the demo files: none comes on in the real data', () => {
  const { effectiveReminderPrefs } = jest.requireActual('../../domain/reminders');
  const before = effectiveReminderPrefs(m.kv.loadReminderPrefs(), m.kv.loadRemindersConfirmed());
  m.demo.enterDemo(PROFILE, NOW);
  // Ayarlar → Hatırlatıcılar → "Günlük" → explanation screen → allowed (app/bildirim-izni.tsx).
  const prefs = m.kv.loadReminderPrefs();
  m.kv.storeReminderPrefs({ ...prefs, daily: { ...prefs.daily, enabled: true } });
  m.kv.storeRemindersConfirmed();
  expect(m.kv.loadRemindersConfirmed()).toBe(true);
  m.demo.exitDemo();

  expect(m.kv.loadRemindersConfirmed()).toBe(false);
  const after = effectiveReminderPrefs(m.kv.loadReminderPrefs(), m.kv.loadRemindersConfirmed());
  expect(after).toEqual(before);
  for (const key of ['longSession', 'pomodoro', 'daily', 'examAnalysis'] as const) {
    expect(after[key].enabled).toBe(false);
  }
  expect([...disk().kv.get('ExpoSQLiteStorage')!.entries()]).toEqual(realKvBefore);
});

it('timer safety choices are read and written only in the current data files', () => {
  m.kv.storeKeepAwake(true);
  m.kv.storeAwayRule('ask');
  m.demo.enterDemo(PROFILE, NOW);
  expect(m.kv.loadKeepAwake()).toBe(false);
  expect(m.kv.loadAwayRule()).toBe('count');
  m.kv.storeKeepAwake(false);
  m.kv.storeAwayRule('count');
  m.demo.exitDemo();
  expect(m.kv.loadKeepAwake()).toBe(true);
  expect(m.kv.loadAwayRule()).toBe('ask');
});

it('restores timer choices and reminder confirmation from a backup, and clears them for old backups', () => {
  const old = m.backup.readBackupData();
  delete old.settings.reminders;
  m.kv.storeKeepAwake(true);
  m.kv.storeAwayRule('ask');
  m.kv.storeRemindersConfirmed();
  const prefs = m.kv.loadReminderPrefs();
  m.kv.storeReminderPrefs({ ...prefs, daily: { enabled: true, hour: 17, minute: 30 } });
  const data = m.backup.readBackupData();
  m.backup.writeBackupData(old);
  expect(m.kv.loadKeepAwake()).toBe(false);
  expect(m.kv.loadAwayRule()).toBe('count');
  expect(m.kv.loadRemindersConfirmed()).toBe(false);
  const file = parseBackup(serializeBackup(buildBackupFile(data, PROFILE, NOW, '')));
  if (!file.ok) throw new Error(file.error);
  m.backup.writeBackupData(file.file);
  expect(m.kv.loadKeepAwake()).toBe(true);
  expect(m.kv.loadAwayRule()).toBe('ask');
  expect(m.kv.loadRemindersConfirmed()).toBe(true);
  expect(m.kv.loadReminderPrefs().daily).toEqual({ enabled: true, hour: 17, minute: 30 });
});

it('finishes an interrupted wipe before reading the profile, timer or undo copy', () => {
  m.kv.storeActiveSession(startSession('real-run', 'tarih', NOW));
  m.kv.storeReplaceUndo({ createdAt: NOW, text: 'undo' });
  m.ageGuard.storeYoungestDeclaredBirthYear(2014);
  // Closed between the two files: the rows are gone, the keys and the pending flag are still there.
  disk().kv.get('ExpoSQLiteStorage')!.set('etut.wipePending.v1', '1');
  m.db.wipeDatabase();
  expect(realRows().every((rows) => Array.isArray(rows) && rows.length === 0)).toBe(true);
  const restarted = load();
  restarted.wipe.recoverPendingWipe();
  expect(restarted.kv.loadProfile()).toBeNull();
  expect(restarted.kv.loadActiveSession()).toBeNull();
  expect(restarted.kv.loadReplaceUndo()).toBeNull();
  expect(restarted.ageGuard.loadYoungestDeclaredBirthYear()).toBe(2014);
  restarted.kv.storeProfile(PROFILE);
  load().wipe.recoverPendingWipe();
  expect(restarted.kv.loadProfile()).toEqual(PROFILE);
});

describe('a wipe that fails', () => {
  const PENDING = 'etut.wipePending.v1';
  const kv = () => disk().kv.get('ExpoSQLiteStorage')!;

  it.each(['write etut.db', 'clear kv'])('(%s) throws, and does not run by itself on a later start', (step) => {
    disk().fail!.add(step);
    expect(() => m.wipe.wipeAllData()).toThrow(`${step} failed`);
    expect(kv().has(PENDING)).toBe(false);
    disk().fail!.clear();
    m.sessions.saveSession({ ...REAL_SESSION, id: 'later' }, NOW);
    const restarted = load();
    restarted.wipe.recoverPendingWipe();
    expect(restarted.sessions.allSessions().map((s) => s.id)).toContain('later');
    expect(restarted.kv.loadProfile()).toEqual(PROFILE);
  });

  it('throws its own error when the flag cannot be removed either', () => {
    disk().fail!.add('clear kv').add(`remove ${PENDING}`);
    expect(() => m.wipe.wipeAllData()).toThrow('clear kv failed');
  });

  it.each([
    ['the rows', ['write etut.db'], false],
    ['the keys', ['clear kv'], false],
    ['the keys, and removing the flag', ['clear kv', `remove ${PENDING}`], true],
  ])('on start (%s): the app still opens', (_, failing, flagLeft) => {
    kv().set(PENDING, '1');
    failing.forEach((f) => disk().fail!.add(f));
    const restarted = load();
    expect(() => restarted.wipe.recoverPendingWipe()).not.toThrow();
    expect(kv().has(PENDING)).toBe(flagLeft);
    expect(restarted.kv.loadProfile()).toEqual(PROFILE);
  });
});

it.each([[false], [true]])('recovers a pending restore once (rows committed: %s)', (rowsCommitted) => {
  m.kv.storeReplaceUndo({ createdAt: NOW, text: 'undo' });
  const old = m.backup.readBackupData();
  m.restorePending.savePendingRestore(old, PROFILE, 2014);
  m.kv.storeProfile({ ...PROFILE, birthYear: 2015, soloOnly: true });
  m.ageGuard.storeYoungestDeclaredBirthYear(2015);
  m.kv.storeDailyGoal(120, '2026-10-12');
  if (rowsCommitted) m.sessions.saveSession({ ...REAL_SESSION, id: 'new-row' }, NOW);
  const restarted = load();
  restarted.restorePending.recoverPendingRestore();
  expect(restarted.backup.readBackupData()).toEqual(old);
  expect(restarted.kv.loadProfile()).toEqual(PROFILE);
  expect(restarted.ageGuard.loadYoungestDeclaredBirthYear()).toBe(2014);
  expect(restarted.kv.loadReplaceUndo()).toEqual({ createdAt: NOW, text: 'undo' });
  restarted.kv.storeDailyGoal(90, '2026-10-12');
  load().restorePending.recoverPendingRestore();
  expect(restarted.kv.loadDailyGoal()).toBe(90);
});

it('discards unreadable and failed recovery snapshots before a later restart', () => {
  const key = 'etut.restorePending.v1';
  const kv = disk().kv.get('ExpoSQLiteStorage')!;
  kv.set(key, 'unreadable');
  expect(() => load().restorePending.recoverPendingRestore()).not.toThrow();
  expect(kv.has(key)).toBe(false);
  m.restorePending.savePendingRestore(m.backup.readBackupData(), PROFILE, null);
  disk().fail!.add('write etut.db');
  expect(() => load().restorePending.recoverPendingRestore()).not.toThrow();
  expect(kv.has(key)).toBe(false);
  disk().fail!.clear();
  m.kv.storeDailyGoal(45, '2026-10-12');
  load().restorePending.recoverPendingRestore();
  expect(m.kv.loadDailyGoal()).toBe(45);
});

it('the example plan has blocks on all seven days of the week, Sunday included', () => {
  m.demo.enterDemo(PROFILE, NOW);
  // NOW is a Monday (Istanbul): Monday … Sunday of the same week.
  const counts = [0, 1, 2, 3, 4, 5, 6].map((d) => m.studyPlan.todaysPlan(PROFILE, NOW + d * 86_400_000).blocks.length);
  expect(counts.every((n) => n > 0)).toBe(true);
  expect(m.studyPlan.availabilityOrDefault()[6]).toBeGreaterThan(0);
  m.demo.exitDemo();
});

it('refuses to start while the real timer runs', () => {
  const running = startSession('real-run', 'tarih', NOW);
  m.kv.storeActiveSession(running);
  expect(m.demo.enterDemo(PROFILE, NOW)).toBe('timer_running');
  expect(m.demo.isDemo()).toBe(false);
  expect(m.kv.loadActiveSession()).toEqual(running);
  expect(disk().sql.has('etut-demo.db')).toBe(false);
});

describe('a failed switch to demo mode', () => {
  const FLAG = 'etut.demoMode.v1';
  it.each([
    ['closing the real database', ['close etut.db']],
    ['storing the flag', [`set ${FLAG}`]],
    ['storing the flag, and removing it again', [`set ${FLAG}`, `remove ${FLAG}`]],
    ['writing the example data', ['write etut-demo.db']],
    ['writing the example data, and removing the flag again', ['write etut-demo.db', `remove ${FLAG}`]],
  ])('%s: it throws and the student’s own files are open again, unchanged', (_, failing) => {
    failing.forEach((f) => disk().fail!.add(f));
    expect(() => m.demo.enterDemo(PROFILE, NOW)).toThrow(`${failing[0]} failed`);
    disk().fail!.clear();

    expect(m.demo.isDemo()).toBe(false);
    expect(m.db.databaseFile()).toBe('etut.db');
    expect(m.sessions.allSessions()).toEqual([REAL_SESSION]);
    expect(m.kv.loadDailyGoal()).toBe(60);
    expect(realRows()).toEqual(realRowsBefore);
    // What the student records next goes into their own database.
    m.sessions.saveSession({ ...REAL_SESSION, id: 'real-2' }, NOW);
    expect(m.sessions.allSessions()).toHaveLength(2);
    expect(realRows()).not.toEqual(realRowsBefore);
    // A retry works.
    expect(m.demo.enterDemo(PROFILE, NOW)).toBe('ok');
    m.demo.exitDemo();
    expect(m.sessions.allSessions()).toHaveLength(2);
    expect([...disk().kv.get('ExpoSQLiteStorage')!.entries()]).toEqual(realKvBefore);
  });
});

it('reopens the demo files after a restart, and the real ones after leaving', () => {
  m.demo.enterDemo(PROFILE, NOW);
  m.kv.storeDailyGoal(45, '2026-10-12');
  const demoSessions = m.sessions.allSessions().length;

  const restarted = load();
  expect(restarted.demo.isDemo()).toBe(true);
  expect(restarted.sessions.allSessions()).toHaveLength(demoSessions);
  expect(restarted.kv.loadDailyGoal()).toBe(45);
  expect(restarted.db.databaseFile()).toBe('etut-demo.db');

  restarted.demo.exitDemo();
  const again = load();
  expect(again.demo.isDemo()).toBe(false);
  expect(again.sessions.allSessions()).toEqual([REAL_SESSION]);
  expect(again.kv.loadDailyGoal()).toBe(60);
  expect(realRows()).toEqual(realRowsBefore);
});

it('"Tüm verileri sil" in demo mode deletes the example data only', () => {
  m.demo.enterDemo(PROFILE, NOW);
  m.wipe.wipeAllData();
  expect(m.demo.isDemo()).toBe(false);
  expect(m.sessions.allSessions()).toEqual([REAL_SESSION]);
  expect(m.kv.loadProfile()).toEqual(PROFILE);
  expect(m.kv.loadDailyGoal()).toBe(60);
  expect(disk().sql.has('etut-demo.db')).toBe(false);
  expect(disk().kv.has('etut-demo-kv')).toBe(false);
});

it('builds the example data again when entered twice', () => {
  m.demo.enterDemo(PROFILE, NOW);
  m.sessions.saveSession({ ...REAL_SESSION, id: 'demo-extra' }, NOW);
  m.kv.storeActiveSession(startSession('demo-run', 'matematik', NOW));
  const before = m.sessions.allSessions().length;
  expect(m.demo.enterDemo({ ...PROFILE, examType: 'LGS', yksArea: null }, NOW)).toBe('ok');
  expect(m.sessions.allSessions().some((s) => s.id === 'demo-extra')).toBe(false);
  expect(m.sessions.allSessions().length).toBeLessThanOrEqual(before);
  expect(m.kv.loadActiveSession()).toBeNull();
  expect(m.backup.readBackupData().exams.every((e) => e.kind === 'LGS')).toBe(true);
  m.demo.exitDemo();
  expect(realRows()).toEqual(realRowsBefore);
});

describe('export after a demo visit (backup file and CSV)', () => {
  const labels: CsvLabels = {
    subject: (id) => id,
    topic: (id) => id,
    source: (s) => s,
    examKind: (k) => k,
    scope: (s) => s,
    yesNo: (v) => (v ? 'evet' : 'hayır'),
  };
  /** What "Yedek al" and the CSV buttons of app/yedek.tsx build from the open data files. */
  const exportNow = () => {
    const data = m.backup.readBackupData();
    const json = serializeBackup(buildBackupFile(data, m.kv.loadProfile(), NOW, '0.5.0'));
    return {
      json,
      sessionsCsv: toCsv(['day'], sessionRows(data.sessions, labels)),
      examsCsv: toCsv(['day'], examRows(data.exams, labels)),
    };
  };
  const csvLines = (csv: string) => csv.trimEnd().split('\r\n');

  it('reads the example data while demo mode is on (why the app refuses to export then)', () => {
    m.demo.enterDemo(PROFILE, NOW);
    const { json, sessionsCsv, examsCsv } = exportNow();
    const parsed = parseBackup(json);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    // The open file is the demo one: none of the student's own rows, all of the example ones.
    expect(parsed.file.sessions.some((s) => s.id === 'real-1')).toBe(false);
    expect(parsed.file.sessions.length).toBeGreaterThan(60);
    expect(parsed.file.settings.dailyGoalMinutes).toBe(150);
    expect(csvLines(sessionsCsv).length - 1).toBe(parsed.file.sessions.length);
    expect(csvLines(examsCsv).length).toBeGreaterThan(1);
    m.demo.exitDemo();
  });

  it('exports only the student’s own data after leaving, nothing written in demo mode', () => {
    const before = exportNow();
    m.demo.enterDemo(PROFILE, NOW);
    // Using the app in demo mode adds rows and changes settings in the demo files.
    m.sessions.saveSession({ ...REAL_SESSION, id: 'demo-new', subjectId: 'fizik' }, NOW);
    m.kv.storeDailyGoal(30, '2026-10-12');
    m.subjectTargets.storeSubjectTarget('matematik', 600);
    m.demo.exitDemo();

    const after = exportNow();
    // The same three files as before the visit (the export time is fixed here).
    expect(after).toEqual(before);
    const parsed = parseBackup(after.json);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.file.sessions.map((s) => s.id)).toEqual(['real-1']);
    expect(parsed.file.exams).toEqual([]);
    expect(parsed.file.topicProgress).toEqual([]);
    expect(parsed.file.settings.dailyGoalMinutes).toBe(60);
    expect(parsed.file.settings.subjectWeeklyTargets).toEqual({ tarih: 120 });
    expect(parsed.file.profile).toEqual({ birthYear: 2008, examType: 'YKS', yksArea: 'esit_agirlik' });
    // CSV: the header and the one real session; the exam file has the header only.
    const rows = csvLines(after.sessionsCsv);
    expect(rows).toHaveLength(2);
    expect(rows[1]).toContain(';tarih;');
    expect(after.sessionsCsv).not.toContain('fizik');
    expect(csvLines(after.examsCsv)).toHaveLength(1);
  });
});
