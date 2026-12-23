/// <reference types="node" />
/**
 * @jest-environment node
 *
 * `allSessions()` keeps its last read. Whatever writes to the database, the next call must give
 * exactly the stored rows. The real storage layer (db, sessions, backup, demo, wipe) runs over
 * Node's SQLite on files in a temporary folder: every open is a new connection, as on the device.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { type BackupData, mergeBackup } from '../../domain/backup';
import { sessionRows } from '../../domain/csv';
import type { CompletedSession } from '../../domain/timer';
import { recentTopicSessions, topicStats } from '../../domain/topic-stats';
import { readBackupData, writeBackupData } from '../backup';
import { closeDb, getDb, REAL_DB_FILE, selectDatabaseFile } from '../db';
import { enterDemo, exitDemo } from '../demo';
import { loadReviewQueue } from '../review-queue';
import {
  allSessions,
  deleteManualSession,
  deleteSessionForUndo,
  deleteTimerSession,
  saveSession,
} from '../sessions';
import { currentWeekPlan } from '../study-plan';
import { wipeAllData } from '../wipe';

const mockFiles = { dir: '', reads: 0 };

jest.mock('expo-sqlite', () => {
  const { DatabaseSync } = require('node:sqlite');
  const fs = require('node:fs');
  const { join } = require('node:path');
  const args = (p: unknown[]) => p.map((v) => (v === undefined ? null : v));
  return {
    openDatabaseSync: (name: string) => {
      const db = new DatabaseSync(join(mockFiles.dir, name));
      return {
        getAllSync: (sql: string, ...p: unknown[]) => {
          if (/FROM sessions/.test(sql)) mockFiles.reads += 1;
          return db.prepare(sql).all(...args(p));
        },
        getFirstSync: (sql: string, ...p: unknown[]) => db.prepare(sql).get(...args(p)) ?? null,
        runSync: (sql: string, ...p: unknown[]) => db.prepare(sql).run(...args(p)),
        execSync: (sql: string) => db.exec(sql),
        isInTransactionSync: () => db.isTransaction,
        withTransactionSync: (fn: () => void) => {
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
        closeSync: () => db.close(),
      };
    },
    deleteDatabaseSync: (name: string) => {
      for (const end of ['-wal', '-shm']) fs.rmSync(join(mockFiles.dir, name + end), { force: true });
      fs.rmSync(join(mockFiles.dir, name));
    },
  };
});

jest.mock('expo-sqlite/kv-store', () => {
  const files = new Map<string, Map<string, string>>();
  class SQLiteStorage {
    private readonly rows: Map<string, string>;
    constructor(name = 'ExpoSQLiteStorage') {
      if (!files.has(name)) files.set(name, new Map());
      this.rows = files.get(name)!;
    }
    getItemSync = (key: string) => this.rows.get(key) ?? null;
    setItemSync = (key: string, value: string) => void this.rows.set(key, value);
    removeItemSync = (key: string) => void this.rows.delete(key);
    clearSync = () => this.rows.clear();
    closeSync = () => {};
  }
  return { __esModule: true, default: new SQLiteStorage(), SQLiteStorage };
});

const MIN = 60_000;
const NOW = Date.parse('2026-10-07T06:00:00Z');
const PROFILE = { birthYear: 2000, examType: 'YKS', yksArea: 'sayisal', soloOnly: false, createdAt: 1 } as const;

function session(id: string, extra: Partial<CompletedSession> = {}): CompletedSession {
  return {
    id,
    subjectId: 'fizik',
    topicId: 'tyt.fizik.optik',
    startedAt: NOW - 120 * MIN,
    endedAt: NOW - 60 * MIN,
    pauses: [{ start: NOW - 100 * MIN, end: NOW - 90 * MIN, kind: 'manual' }],
    durationMs: 50 * MIN,
    source: 'timer',
    ...extra,
  };
}

/** The rows as SQL gives them, without the code under test. */
function stored(): CompletedSession[] {
  const rows = getDb().getAllSync<Record<string, string | number | null>>(
    'SELECT * FROM sessions ORDER BY started_at, id',
  );
  return rows.map((r) => ({
    id: r.id,
    subjectId: r.subject_id,
    topicId: r.topic_id,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    pauses: JSON.parse(String(r.pauses)),
    durationMs: r.duration_ms,
    source: r.source,
    ...(r.questions === null ? {} : { questions: r.questions }),
  })) as CompletedSession[];
}

/** `allSessions()` gives the stored rows, and these ids. */
function expectStored(ids: string[]): void {
  expect(allSessions()).toEqual(stored());
  expect(allSessions().map((s) => s.id)).toEqual(ids);
}

/** Runs `action` with a warm copy in place, so a copy that is not dropped shows. */
function change(action: () => void, ids: string[]): void {
  expect(allSessions()).toEqual(stored());
  action();
  expectStored(ids);
}

const withSessions = (sessions: CompletedSession[]): BackupData => ({ ...readBackupData(), sessions });

beforeEach(() => {
  mockFiles.dir = mkdtempSync(path.join(tmpdir(), 'etut-sessions-'));
  selectDatabaseFile(REAL_DB_FILE);
  saveSession(session('a'), NOW);
  saveSession(session('b', { source: 'manual', questions: 12 }), NOW);
});

afterEach(() => {
  closeDb();
  rmSync(mockFiles.dir, { recursive: true, force: true });
});

it('reads the sessions once while nothing is written', () => {
  const first = allSessions();
  mockFiles.reads = 0;
  expect(allSessions()).toBe(first);
  loadReviewQueue();
  expect(allSessions()).toBe(first);
  expect(mockFiles.reads).toBe(0);
  saveSession(session('c'), NOW);
  expect(allSessions()).toHaveLength(3);
  allSessions();
  expect(mockFiles.reads).toBe(1);
});

it('add, change, delete and "Geri al" after Bitir', () => {
  change(() => saveSession(session('c'), NOW), ['a', 'b', 'c']);
  change(() => saveSession(session('c', { durationMs: 5 * MIN, questions: 3 }), NOW), ['a', 'b', 'c']);
  expect(allSessions()[2]).toMatchObject({ durationMs: 5 * MIN, questions: 3 });
  change(() => getDb().runSync('UPDATE sessions SET duration_ms = 1 WHERE id = ?', 'c'), ['a', 'b', 'c']);
  expect(allSessions()[2].durationMs).toBe(1);
  change(() => deleteSessionForUndo('c'), ['a', 'b']);
  change(() => deleteManualSession('b'), ['a']);
  change(() => deleteTimerSession('a'), []);
});

it('"Tüm verileri sil"', () => {
  change(() => wipeAllData(), []);
  change(() => saveSession(session('new'), NOW), ['new']);
});

it('restore: merge, replace and the "Geri al" of a replace', () => {
  const before = readBackupData();
  change(() => writeBackupData(mergeBackup(before, withSessions([session('x')]), 'merge')), ['a', 'b', 'x']);
  change(() => writeBackupData(mergeBackup(before, withSessions([session('y'), session('z')]), 'replace')), ['y', 'z']);
  change(() => writeBackupData(before), ['a', 'b']);
});

it('demo mode: in, a session there, and out again', () => {
  allSessions();
  expect(enterDemo(PROFILE, NOW)).toBe('ok');
  expect(allSessions()).toEqual(stored());
  expect(allSessions().length).toBeGreaterThan(60);
  saveSession(session('demo'), NOW);
  expect(allSessions()).toEqual(stored());
  exitDemo();
  expectStored(['a', 'b']);
});

it('another file in the same state (nothing written since it opened) is read on its own', () => {
  const state = () => getDb().getFirstSync('SELECT total_changes() AS n, data_version AS v FROM pragma_data_version');
  selectDatabaseFile('other.db');
  saveSession(session('other'), NOW);
  selectDatabaseFile(REAL_DB_FILE);
  expectStored(['a', 'b']);
  const real = state();
  selectDatabaseFile('other.db');
  expect(state()).toEqual(real);
  expectStored(['other']);
});

it('a transaction that rolls back: rows read inside it are not kept', () => {
  change(() => {
    expect(() =>
      getDb().withTransactionSync(() => {
        saveSession(session('c'), NOW);
        expect(allSessions().map((s) => s.id)).toEqual(['a', 'b', 'c']);
        throw new Error('stop');
      }),
    ).toThrow('stop');
  }, ['a', 'b']);
});

it('a restore that fails half way leaves the sessions as they were', () => {
  const twice = withSessions([session('x'), session('x')]);
  change(() => expect(() => writeBackupData(twice)).toThrow(), ['a', 'b']);
});

it('a write by another connection (a second browser tab)', () => {
  const { openDatabaseSync } = jest.requireMock('expo-sqlite') as typeof import('expo-sqlite');
  const tab = openDatabaseSync(REAL_DB_FILE);
  change(() => tab.runSync("DELETE FROM sessions WHERE id = 'a'"), ['b']);
  tab.closeSync();
});

it('no reader changes the shared sessions', () => {
  const freeze = (value: unknown): void => {
    if (typeof value !== 'object' || value === null) return;
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  };
  const shared = allSessions();
  freeze(shared);
  readBackupData().sessions.reverse();
  loadReviewQueue();
  currentWeekPlan(PROFILE, NOW);
  topicStats('tyt.fizik.optik', shared, []);
  recentTopicSessions('tyt.fizik.optik', shared);
  const label = () => '';
  sessionRows(readBackupData().sessions, { subject: label, topic: label, source: label } as never);
  expect(allSessions()).toBe(shared);
  expectStored(['a', 'b']);
});
