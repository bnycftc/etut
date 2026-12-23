/// <reference types="node" />
/**
 * @jest-environment node
 *
 * The real SQL of storage/topics.ts against Node's built-in SQLite with the real migrations
 * (same adapter as sessions-storage.test.ts).
 */

import { loadTopicMark, loadTopicMarks, loadTopicStatuses, setTopicStatus, setTopicStatuses } from '../topics';

jest.mock('../db', () => {
  const { DatabaseSync } = require('node:sqlite');
  const { MIGRATIONS } = require('../migrations');
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const sql of MIGRATIONS) db.exec(sql);
  const args = (p: unknown[]) => p.map((v) => (v === undefined ? null : v));
  const adapter = {
    getAllSync: (sql: string, ...p: unknown[]) => db.prepare(sql).all(...args(p)),
    getFirstSync: (sql: string, ...p: unknown[]) => db.prepare(sql).get(...args(p)) ?? null,
    runSync: (sql: string, ...p: unknown[]) => db.prepare(sql).run(...args(p)),
    execSync: (sql: string) => db.exec(sql),
    withTransactionSync: (task: () => void) => {
      db.exec('BEGIN');
      try {
        task();
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
  return { getDb: () => adapter, rawExec: (sql: string) => db.exec(sql) };
});

const { rawExec } = jest.requireMock('../db') as { rawExec: (sql: string) => void };

beforeEach(() => rawExec('DELETE FROM topic_progress;'));

describe('topic marks', () => {
  it('one mark reads back with the time it was set; none is null', () => {
    expect(loadTopicMark('tyt.fizik.basinc')).toBeNull();
    setTopicStatus('tyt.fizik.basinc', 'review', 7);
    expect(loadTopicMark('tyt.fizik.basinc')).toEqual({ status: 'review', updatedAt: 7 });
    setTopicStatus('tyt.fizik.basinc', 'done', 9);
    expect(loadTopicMark('tyt.fizik.basinc')).toEqual({ status: 'done', updatedAt: 9 });
    expect(loadTopicStatuses()).toEqual({ 'tyt.fizik.basinc': 'done' });
    expect(loadTopicMarks()).toEqual({ 'tyt.fizik.basinc': { status: 'done', updatedAt: 9 } });
    setTopicStatus('tyt.fizik.basinc', null, 11);
    expect(loadTopicMark('tyt.fizik.basinc')).toBeNull();
  });

  it('several topics are marked and cleared together; other marks stay', () => {
    setTopicStatus('tyt.fizik.basinc', 'review', 7);
    setTopicStatuses(['tyt.fizik.dalgalar', 'tyt.fizik.optik'], 'done', 9);
    setTopicStatuses([], 'done', 9);
    expect(loadTopicStatuses()).toEqual({
      'tyt.fizik.basinc': 'review',
      'tyt.fizik.dalgalar': 'done',
      'tyt.fizik.optik': 'done',
    });
    setTopicStatuses(['tyt.fizik.dalgalar', 'tyt.fizik.optik'], null, 11);
    expect(loadTopicStatuses()).toEqual({ 'tyt.fizik.basinc': 'review' });
  });

  it('an unknown stored status is no mark', () => {
    rawExec(`INSERT INTO topic_progress (topic_id, status, updated_at) VALUES ('tyt.fizik.basinc', 'later', 3);`);
    expect(loadTopicMark('tyt.fizik.basinc')).toBeNull();
    expect(loadTopicMarks()).toEqual({});
  });
});
