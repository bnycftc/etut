/// <reference types="node" />
/**
 * The real screens on the real storage layer: `db.ts`, `kv.ts`, `sessions.ts`, `mock-exams.ts`,
 * `backup.ts` and `wipe.ts` run unchanged. Only the native modules underneath are replaced:
 * expo-sqlite by Node's built-in SQLite behind the same method names, expo-sqlite/kv-store by an
 * in-memory map per database name. System surfaces (Live Activity, widget, notifications), the
 * file picker and the screen lock are stand-ins that record what the app asked for.
 *
 * app-smoke.test.tsx covers the screens with in-memory fakes for storage; this file checks the
 * paths where the storage itself matters (what really ends up in the database and kv-store).
 * Clock: 2026-10-07 09:00 Istanbul (06:00 UTC), fake timers.
 */

import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { router } from 'expo-router';
import { renderRouter } from 'expo-router/testing-library';
import { AccessibilityInfo, Alert, AppState, type AppStateStatus, ScrollView } from 'react-native';

import { type ImportMode, parseBackup } from '../domain/backup';
import { UNDO_FINISH_MS } from '../domain/finish';
import type { Profile } from '../domain/profile';
import type { CompletedSession } from '../domain/timer';
import { AppStateProvider, useAppState } from '../state/app-state';
import { loadYoungestDeclaredBirthYear, storeYoungestDeclaredBirthYear } from '../storage/age-guard';
import { getDb } from '../storage/db';
import { enterDemo, exitDemo, isDemo } from '../storage/demo';
import * as kv from '../storage/kv';
import { getExamMarks, getMockExam, listMockExams, saveExamAnalysis, saveMockExam } from '../storage/mock-exams';
import { allSessions, saveSession } from '../storage/sessions';
import { wipeAllData } from '../storage/wipe';
import type { TimerActivityProps, TodayWidgetProps } from '../system/surface-props';

jest.mock('expo-sqlite', () => {
  const { DatabaseSync } = require('node:sqlite');
  const files = new Map();
  const opened: { name: string; options: unknown; exec: string[]; closed: boolean }[] = [];
  const args = (p: unknown[]) => p.map((v) => (v === undefined ? null : v));
  return {
    mockOpened: opened,
    openDatabaseSync: (name: string, options?: unknown) => {
      if (!files.has(name)) files.set(name, new DatabaseSync(':memory:'));
      const db = files.get(name);
      const record = { name, options, exec: [] as string[], closed: false };
      opened.push(record);
      return {
        getAllSync: (sql: string, ...p: unknown[]) => db.prepare(sql).all(...args(p)),
        getFirstSync: (sql: string, ...p: unknown[]) => db.prepare(sql).get(...args(p)) ?? null,
        runSync: (sql: string, ...p: unknown[]) => db.prepare(sql).run(...args(p)),
        execSync: (sql: string) => {
          record.exec.push(sql);
          db.exec(sql);
        },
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
        closeSync: () => {
          record.closed = true;
        },
      };
    },
    // Demo mode deletes its files (storage/demo.ts): the database and the kv-store file.
    deleteDatabaseSync: (name: string) => {
      files.delete(name);
      jest.requireMock('expo-sqlite/kv-store').mockKvFiles.delete(name);
    },
  };
});

jest.mock('expo-sqlite/kv-store', () => {
  const files = new Map<string, Map<string, string>>();
  /** Keys whose writes and removals fail, with the error thrown (a full disk). */
  const failing = new Map<string, Error>();
  class SQLiteStorage {
    private readonly rows: Map<string, string>;
    constructor(name = 'ExpoSQLiteStorage') {
      if (!files.has(name)) files.set(name, new Map());
      this.rows = files.get(name)!;
    }
    getItemSync(key: string) {
      return this.rows.get(key) ?? null;
    }
    setItemSync(key: string, value: string) {
      const error = failing.get(key);
      if (error !== undefined) throw error;
      this.rows.set(key, value);
    }
    removeItemSync(key: string) {
      const error = failing.get(key);
      if (error !== undefined) throw error;
      this.rows.delete(key);
    }
    clearSync() {
      this.rows.clear();
    }
    closeSync() {}
  }
  return { __esModule: true, default: new SQLiteStorage(), SQLiteStorage, mockKvFiles: files, mockKvFailing: failing };
});

/** What the app asked of the system surfaces and the device. */
const mockSurfaces: {
  liveActivities: TimerActivityProps[];
  liveStarts: number;
  liveUpdates: number;
  liveEndAll: number;
  widget: { at: number; props: TodayWidgetProps }[];
  widgetWrites: number;
  keepAwake: Set<string>;
  shared: { name: string; content: string }[];
  pickText: string | null;
} = {
  liveActivities: [],
  liveStarts: 0,
  liveUpdates: 0,
  liveEndAll: 0,
  widget: [],
  widgetWrites: 0,
  keepAwake: new Set(),
  shared: [],
  pickText: null,
};

jest.mock('../system/live-activity', () => ({
  liveActivity: {
    supported: true,
    count: () => mockSurfaces.liveActivities.length,
    start: (props: TimerActivityProps) => {
      mockSurfaces.liveStarts += 1;
      mockSurfaces.liveActivities = [...mockSurfaces.liveActivities, props];
      return true;
    },
    update: async (props: TimerActivityProps) => {
      mockSurfaces.liveUpdates += 1;
      mockSurfaces.liveActivities = mockSurfaces.liveActivities.map(() => props);
    },
    endAll: async () => {
      mockSurfaces.liveEndAll += 1;
      mockSurfaces.liveActivities = [];
    },
  },
}));

jest.mock('../system/home-widget', () => ({
  homeWidget: {
    supported: true,
    setTimeline: (entries: { at: number; props: TodayWidgetProps }[]) => {
      mockSurfaces.widgetWrites += 1;
      mockSurfaces.widget = entries;
    },
  },
}));

jest.mock('../system/notifications', () => ({
  notifications: {
    supported: true,
    getPermission: async () => 'denied',
    requestPermission: async () => 'denied',
    sync: async () => {},
    cancelAll: async () => {},
    onOpen: () => () => {},
  },
}));

// Most tests press Bitir right after Başla, as no finger can: the double-tap guard is off for them.
jest.mock('../ui/use-settling', () => ({ useSettling: () => false }));

jest.mock('expo-keep-awake', () => ({
  activateKeepAwakeAsync: async (tag: string) => {
    mockSurfaces.keepAwake.add(tag);
  },
  deactivateKeepAwake: async (tag: string) => {
    mockSurfaces.keepAwake.delete(tag);
  },
}));

jest.mock('../storage/file-io', () => ({
  shareTextFile: async (name: string, content: string) => {
    mockSurfaces.shared.push({ name, content });
    return 'shared';
  },
  shareImage: async () => 'shared',
  pickTextFile: async () => (mockSurfaces.pickText === null ? { kind: 'canceled' } : { kind: 'picked', text: mockSurfaces.pickText }),
}));

jest.mock('expo-haptics', () => ({
  notificationAsync: jest.fn(async () => {}),
  impactAsync: jest.fn(async () => {}),
  NotificationFeedbackType: { Success: 'success' },
  ImpactFeedbackStyle: { Light: 'light' },
}));

jest.mock('react-native-view-shot', () => ({
  captureRef: async () => '/tmp/etut-card.png',
  releaseCapture: () => {},
}));

const { mockKvFiles, mockKvFailing } = jest.requireMock('expo-sqlite/kv-store') as {
  mockKvFiles: Map<string, Map<string, string>>;
  mockKvFailing: Map<string, Error>;
};
const { mockOpened } = jest.requireMock('expo-sqlite') as {
  mockOpened: { name: string; options: unknown; exec: string[]; closed: boolean }[];
};
const mainKv = () => mockKvFiles.get('ExpoSQLiteStorage')!;

const APP_DIR = './app';

/**
 * On the device "Tüm verileri sil" asks with the system alert (`Alert.alert`): a spy stands in for
 * it and its buttons are pressed by their text.
 */
const systemAlert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
beforeEach(() => systemAlert.mockClear());
function lastAlert() {
  const call = systemAlert.mock.calls.at(-1);
  if (call === undefined) throw new Error('no system alert');
  return { title: call[0], message: call[1], buttons: call[2] ?? [] };
}
function alertButton(text: string) {
  const button = lastAlert().buttons.find((b) => b.text === text);
  if (button?.onPress === undefined) throw new Error(`no alert button "${text}"`);
  return button.onPress;
}
function pressAlert(text: string) {
  const onPress = alertButton(text);
  act(() => onPress());
}
// The first render loads every route of the app.
jest.setTimeout(60_000);
const MIN = 60_000;
const HOUR = 3_600_000;
const T0 = Date.parse('2026-10-07T06:00:00Z'); // 09:00 Istanbul
const ADULT: Profile = { birthYear: 2000, examType: 'YKS', yksArea: 'sayisal', soloOnly: false, createdAt: 0 };

const count = (table: string) => (getDb().getFirstSync(`SELECT COUNT(*) AS n FROM ${table}`) as { n: number }).n;
const storedActive = () => kv.loadActiveSession();

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(T0);
  getDb().execSync(
    'DELETE FROM mock_exam_marks; DELETE FROM mock_exam_scores; DELETE FROM mock_exams; ' +
      'DELETE FROM sessions; DELETE FROM topic_progress; DELETE FROM sync_outbox;',
  );
  mockKvFailing.clear();
  for (const rows of mockKvFiles.values()) rows.clear();
  mockOpened.length = 0;
  kv.storeProfile(ADULT);
  kv.storeTipsSeen();
  mockSurfaces.liveActivities = [];
  mockSurfaces.liveStarts = 0;
  mockSurfaces.liveUpdates = 0;
  mockSurfaces.liveEndAll = 0;
  mockSurfaces.widget = [];
  mockSurfaces.widgetWrites = 0;
  mockSurfaces.keepAwake.clear();
  mockSurfaces.shared = [];
  mockSurfaces.pickText = null;
});

const original = AppState.currentState;
afterEach(() => {
  Object.defineProperty(AppState, 'currentState', { value: original, configurable: true, writable: true });
});

const listenersFrom = () => (AppState.addEventListener as jest.Mock).mock.calls.length;
function emitAppState(status: AppStateStatus, from: number) {
  Object.defineProperty(AppState, 'currentState', { value: status, configurable: true, writable: true });
  const calls = (AppState.addEventListener as jest.Mock).mock.calls.slice(from);
  act(() => {
    for (const [type, listener] of calls) if (type === 'change') listener(status);
  });
}
/**
 * Sets the clock to `ms` while the 1 s render interval fires once (fake timers move the clock
 * along with the timers, so the jump lands one second early).
 */
function at(ms: number) {
  act(() => {
    jest.setSystemTime(ms - 1000);
    jest.advanceTimersByTime(1000);
  });
}
async function settle() {
  await act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
}

/** Where the process dies: before the rows are committed (SQLite rolls them back) or right after. */
type KilledAt = 'before the commit' | 'after the commit';
/**
 * Runs `action` as if the app were killed in its database transaction: what the code does after
 * that point is undone in every kv-store file. Returns the main kv-store as it was at that moment.
 */
function killInTransaction(when: KilledAt, action: () => void): Map<string, string> {
  const db = getDb();
  const transaction = db.withTransactionSync.bind(db);
  let files: Map<string, Map<string, string>> | undefined;
  const die = () => {
    files = new Map([...mockKvFiles].map(([name, rows]) => [name, new Map(rows)]));
    throw new Error('killed');
  };
  const spy = jest.spyOn(db, 'withTransactionSync').mockImplementation((task) => {
    transaction(() => {
      task();
      if (when === 'before the commit') die();
    });
    die();
  });
  try {
    action();
  } finally {
    spy.mockRestore();
  }
  if (files === undefined) throw new Error('no transaction');
  for (const [name, rows] of mockKvFiles) {
    rows.clear();
    for (const [key, value] of files.get(name) ?? []) rows.set(key, value);
  }
  return files.get('ExpoSQLiteStorage')!;
}

const start = () => fireEvent.press(screen.getByTestId('timer-start'));
const finish = () => fireEvent.press(screen.getByTestId('timer-finish'));

describe('"Tüm verileri sil" on the real storage', () => {
  it('with the timer running: kv-store and database emptied and compacted, the Live Activity ended', async () => {
    saveSession(
      {
        id: 'old',
        subjectId: 'kimya',
        topicId: null,
        startedAt: T0 - 2 * HOUR,
        endedAt: T0 - HOUR,
        pauses: [],
        durationMs: HOUR,
        source: 'timer',
      },
      T0,
    );
    kv.storeDailyGoal(60, '2026-10-07');
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByTestId('subject-fizik'));
    start();
    await settle();
    expect(mockSurfaces.liveActivities).toHaveLength(1);
    expect(kv.loadLiveActivityRecord()?.sessionId).toBe(storedActive()?.id);
    mockOpened.length = 0;

    act(() => router.push('/ayarlar'));
    fireEvent.press(screen.getByTestId('settings-delete-all'));
    pressAlert('Evet, hepsini sil');
    await settle();

    expect(screen.getByTestId('onboarding-screen')).toBeTruthy();
    // kv-store: every key gone (Storage.clearSync), file compacted on its own connection.
    expect([...mainKv().keys()]).toEqual([]);
    const kvConnection = mockOpened.find((o) => o.name === 'ExpoSQLiteStorage');
    expect(kvConnection).toMatchObject({ options: { useNewConnection: true }, closed: true });
    expect(kvConnection?.exec).toEqual(['PRAGMA wal_checkpoint(TRUNCATE); VACUUM;']);
    // Database: no rows, compacted.
    expect(count('sessions')).toBe(0);
    // The running session is gone with the data, and so is its Lock Screen clock.
    expect(storedActive()).toBeNull();
    expect(mockSurfaces.liveEndAll).toBeGreaterThanOrEqual(1);
    expect(mockSurfaces.liveActivities).toEqual([]);
    expect(mockSurfaces.widget).toHaveLength(1);
    expect(mockSurfaces.widget[0].props).toMatchObject({ total: '0 dk', goalLine: null, streakLine: null, countingFrom: null });
  });
});

describe('"Tüm verileri sil" cut off by the app being killed', () => {
  it.each<KilledAt>(['before the commit', 'after the commit'])('killed %s: the next start finishes it', (when) => {
    saveSession(
      {
        id: 'old',
        subjectId: 'kimya',
        topicId: null,
        startedAt: T0 - 2 * HOUR,
        endedAt: T0 - HOUR,
        pauses: [],
        durationMs: HOUR,
        source: 'timer',
      },
      T0,
    );
    const kvThen = killInTransaction(when, () => expect(wipeAllData).toThrow('killed'));
    expect(kvThen.get('etut.wipePending.v1')).toBe('1');
    expect(count('sessions')).toBe(when === 'before the commit' ? 1 : 0);
    expect(kv.loadProfile()).toEqual(ADULT);

    renderRouter(APP_DIR, { initialUrl: '/' });
    expect(screen.getByTestId('onboarding-screen')).toBeTruthy();
    expect(count('sessions')).toBe(0);
    expect(kv.loadProfile()).toBeNull();
    expect(mainKv().has('etut.wipePending.v1')).toBe(false);
  });
});

describe('mock exams on the real database', () => {
  const TYT = [
    { sectionId: 'turkce', questions: 40, correct: 30, wrong: 4 },
    { sectionId: 'matematik', questions: 40, correct: 20, wrong: 8 },
  ];
  const saveTyt = (id: string) =>
    saveMockExam({ id, kind: 'TYT', scope: 'genel', bransSectionId: null, takenOn: '2026-10-05', createdAt: 10 }, TYT);

  it('"Sil" asks first; "Vazgeç" keeps it, "Sil" removes the exam with its scores and topic marks', () => {
    saveTyt('e1');
    saveTyt('e2');
    saveExamAnalysis('e1', [{ sectionId: 'turkce', topicId: 'tyt.turkce.paragraf', wrong: 3, blank: 1 }], 50);
    renderRouter(APP_DIR, { initialUrl: '/denemeler' });
    act(() => router.push('/deneme/e1'));
    expect(screen.getByTestId('exam-detail-total').props.children).toBe('47');

    const scrollToEnd = jest.mocked(ScrollView.prototype.scrollToEnd);
    scrollToEnd.mockClear();
    fireEvent.press(screen.getByRole('button', { name: 'Sil' }));
    expect(screen.getByText('Bu deneme silinsin mi?')).toBeTruthy();
    // The question opens at the end of the page: it is brought into view.
    expect(scrollToEnd).toHaveBeenCalledTimes(1);
    fireEvent.press(screen.getByRole('button', { name: 'Vazgeç' }));
    expect(screen.queryByText('Bu deneme silinsin mi?')).toBeNull();
    expect(getMockExam('e1')).not.toBeNull();

    fireEvent.press(screen.getByRole('button', { name: 'Sil' }));
    fireEvent.press(screen.getByRole('button', { name: 'Sil' }));
    expect(getMockExam('e1')).toBeNull();
    expect(getExamMarks('e1')).toEqual([]);
    expect(listMockExams().map((e) => e.id)).toEqual(['e2']);
    expect(count('mock_exam_scores')).toBe(2);
    // Back on the list, which no longer shows it.
    expect(screen.getByTestId('exam-item-0')).toBeTruthy();
    expect(screen.queryByTestId('exam-item-1')).toBeNull();
  });

  it('"en çok yanlış" reads each mark with its exam day; "o denemeden beri" sums the topic time from that day', () => {
    saveTyt('e1'); // 5 Oct
    saveExamAnalysis('e1', [{ sectionId: 'matematik', topicId: 'tyt.matematik.mutlak-deger', wrong: 3, blank: 0 }], 50);
    const studied = (id: string, iso: string, minutes: number): CompletedSession => ({
      id,
      subjectId: 'matematik',
      topicId: 'tyt.matematik.mutlak-deger',
      startedAt: Date.parse(iso),
      endedAt: Date.parse(iso) + minutes * MIN,
      pauses: [],
      durationMs: minutes * MIN,
      source: 'timer',
    });
    saveSession(studied('before', '2026-10-04T12:00:00Z', 40), T0);
    saveSession(studied('after', '2026-10-06T12:00:00Z', 35), T0);
    renderRouter(APP_DIR, { initialUrl: '/denemeler' });
    expect(screen.getByText('3 Y')).toBeTruthy();
    expect(screen.getByTestId('missed-since-tyt.matematik.mutlak-deger').props.children).toBe(
      '5 Ekim 2026 denemesinden beri 35 dk çalıştın.',
    );
  });

  it('editing writes the new counts and date into the same row', () => {
    saveTyt('e1');
    renderRouter(APP_DIR, { initialUrl: '/deneme/e1' });
    fireEvent.press(screen.getByTestId('exam-edit'));
    fireEvent.changeText(screen.getByTestId('exam-wrong-turkce'), '0');
    fireEvent.press(screen.getByTestId('exam-prev-day'));
    fireEvent.press(screen.getByTestId('exam-save'));
    expect(listMockExams()).toHaveLength(1);
    expect(getMockExam('e1')).toMatchObject({ takenOn: '2026-10-04', totalNet: 30 + 18, createdAt: 10 });
    expect(getMockExam('e1')?.scores[0]).toEqual({ sectionId: 'turkce', questions: 40, correct: 30, wrong: 0 });
  });

  it('branch exam (branş): one section, its net, saved as a branch exam of that section', () => {
    renderRouter(APP_DIR, { initialUrl: '/denemeler' });
    fireEvent.press(screen.getByTestId('exams-add'));
    fireEvent.press(screen.getByTestId('exam-scope-brans'));
    fireEvent.press(screen.getByTestId('exam-brans-matematik'));
    // Only the chosen section is on the form.
    expect(screen.queryByTestId('exam-correct-turkce')).toBeNull();
    fireEvent.changeText(screen.getByTestId('exam-correct-matematik'), '30');
    fireEvent.changeText(screen.getByTestId('exam-wrong-matematik'), '9');
    expect(screen.getByTestId('exam-net-matematik').props.children).toBe('27,75');
    expect(screen.getByTestId('exam-total-net').props.children).toBe('27,75');
    // More answers than questions: no net, no save.
    fireEvent.changeText(screen.getByTestId('exam-wrong-matematik'), '11');
    expect(screen.getByTestId('exam-net-matematik').props.children).toBe('–');
    fireEvent.press(screen.getByTestId('exam-save'));
    expect(listMockExams()).toEqual([]);
    fireEvent.changeText(screen.getByTestId('exam-wrong-matematik'), '9');
    fireEvent.press(screen.getByTestId('exam-save'));

    const [saved] = listMockExams();
    expect(saved).toMatchObject({ kind: 'TYT', scope: 'brans', bransSectionId: 'matematik', totalNet: 27.75 });
    expect(getMockExam(saved.id)?.scores).toEqual([{ sectionId: 'matematik', questions: 40, correct: 30, wrong: 9 }]);
  });

  it('a branch exam shows its section on the detail screen', () => {
    saveMockExam(
      { id: 'b1', kind: 'TYT', scope: 'brans', bransSectionId: 'matematik', takenOn: '2026-10-05', createdAt: 1 },
      [{ sectionId: 'matematik', questions: 40, correct: 30, wrong: 9 }],
    );
    renderRouter(APP_DIR, { initialUrl: '/deneme/b1' });
    expect(screen.getByText(/Branş: Matematik/)).toBeTruthy();
    expect(screen.getByTestId('exam-detail-total').props.children).toBe('27,75');
  });

  it('an exam that does not exist shows "Deneme bulunamadı."', () => {
    renderRouter(APP_DIR, { initialUrl: '/deneme/gone' });
    expect(screen.getByText('Deneme bulunamadı.')).toBeTruthy();
  });
});

describe('exam countdown from the stored date', () => {
  it('on the exam day: "Sınav günü bugün"', () => {
    kv.storeCustomExamDate('YKS', '2026-10-07');
    renderRouter(APP_DIR, { initialUrl: '/' });
    expect(screen.getByTestId('countdown').props.children).toBe('Sınav günü bugün. Başarılar!');
    expect(screen.queryByTestId('countdown-passed')).toBeNull();
  });

  it('the day before: one day left; the day after: the date has passed', () => {
    kv.storeCustomExamDate('YKS', '2026-10-08');
    renderRouter(APP_DIR, { initialUrl: '/' });
    expect(screen.getByTestId('countdown').props.children).toBe('YKS · 1 gün');
    // After midnight Istanbul (21:00 UTC) the exam is today, a day later it has passed.
    at(Date.parse('2026-10-07T21:00:30Z'));
    act(() => jest.advanceTimersByTime(60_000));
    expect(screen.getByTestId('countdown').props.children).toBe('Sınav günü bugün. Başarılar!');
    // YKS takes two days (AYT/YDT the next day): still the exam day.
    at(Date.parse('2026-10-08T21:00:30Z'));
    act(() => jest.advanceTimersByTime(60_000));
    expect(screen.getByTestId('countdown').props.children).toBe('Sınav günü bugün. Başarılar!');
    at(Date.parse('2026-10-09T21:00:30Z'));
    act(() => jest.advanceTimersByTime(60_000));
    expect(screen.queryByTestId('countdown')).toBeNull();
    expect(screen.getByTestId('countdown-passed').props.children).toBe('Sınav tarihi geçti. Yeni tarihi Ayarlar’dan gir.');
  });
});

describe('built-in exam date after the exam', () => {
  it('the day after YKS the countdown goes on to next year’s estimate, not "passed"', () => {
    jest.setSystemTime(Date.parse('2027-06-21T06:00:00Z'));
    renderRouter(APP_DIR, { initialUrl: '/' });
    expect(screen.getByTestId('countdown').props.children).toBe('YKS · 362 gün · tahmini');
    expect(screen.getByTestId('countdown').props.accessibilityLabel).toBe('YKS’ye 362 gün, tahmini tarih');
    expect(screen.queryByTestId('countdown-passed')).toBeNull();
  });
});

describe('daily goal history on the real storage', () => {
  const day = (id: string, iso: string): CompletedSession => {
    const startedAt = Date.parse(iso);
    return { id, subjectId: 'fizik', topicId: null, startedAt, endedAt: startedAt + 70 * MIN, pauses: [], durationMs: 70 * MIN, source: 'timer' };
  };

  it('raising the goal keeps the streak: past days are judged by the goal they had', async () => {
    // 70 minutes on Sunday, Monday and Tuesday; the goal was 60 since 1 October.
    for (const s of [day('sun', '2026-10-04T07:00:00Z'), day('mon', '2026-10-05T07:00:00Z'), day('tue', '2026-10-06T07:00:00Z')]) {
      saveSession(s, s.endedAt);
    }
    kv.storeDailyGoal(60, '2026-10-01');
    renderRouter(APP_DIR, { initialUrl: '/' });
    expect(screen.getByTestId('streak').props.accessibilityLabel).toMatch(/^Seri: 3 gün\./);

    fireEvent.press(screen.getByTestId('goal-edit'));
    fireEvent.press(screen.getByTestId('goal-preset-120'));
    fireEvent.press(screen.getByTestId('goal-sheet-done'));
    await settle();
    expect(kv.loadDailyGoal()).toBe(120);
    expect(kv.loadDailyGoalHistory()).toEqual([
      { from: '2026-10-01', minutes: 60 },
      { from: '2026-10-07', minutes: 120 },
    ]);
    expect(screen.getByTestId('streak').props.accessibilityLabel).toMatch(/^Seri: 3 gün\./);
    // The widget (already on the new goal) counts the same way.
    expect(mockSurfaces.widget[0].props.goalLine).toContain('2 sa');
    expect(mockSurfaces.widget[0].props.streakLine).toBe('Seri: 3 gün');
    // The weekly summary judges Monday and Tuesday by 60 too.
    act(() => router.push('/haftalik'));
    expect(screen.getByText('Hedefi tutturduğun gün: 2/7')).toBeTruthy();
  });

  it('a raise after today was met starts tomorrow: today stays met, the sheet and Ayarlar say so', async () => {
    saveSession(day('today', '2026-10-07T04:00:00Z'), T0); // 07:00–08:10 Istanbul, 70 min
    kv.storeDailyGoal(60, '2026-10-01');
    renderRouter(APP_DIR, { initialUrl: '/' });
    expect(screen.getByTestId('goal-progress').props.children).toBe('Bugünkü hedefini tutturdun.');
    fireEvent.press(screen.getByTestId('goal-edit'));
    expect(screen.queryByTestId('goal-starts-tomorrow')).toBeNull();
    fireEvent.press(screen.getByTestId('goal-preset-120'));
    await settle();
    expect(screen.getByTestId('goal-starts-tomorrow').props.children).toBe(
      'Bugünkü hedefin tuttu, yeni hedef yarın başlar.',
    );
    fireEvent.press(screen.getByTestId('goal-sheet-done'));
    await settle();
    expect(kv.loadDailyGoal()).toBe(120);
    expect(kv.loadDailyGoalHistory()).toEqual([
      { from: '2026-10-01', minutes: 60 },
      { from: '2026-10-08', minutes: 120 },
    ]);
    expect(screen.getByTestId('goal-progress').props.children).toBe('Bugünkü hedefini tutturdun.');
    expect(screen.getByTestId('streak').props.accessibilityLabel).toMatch(/^Seri: 1 gün\./);
    // The widget judges today by today's goal too.
    expect(mockSurfaces.widget[0].props.goalLine).toBe('Hedef tamam');
    act(() => router.push('/ayarlar'));
    expect(screen.getByTestId('settings-goal-starts-tomorrow')).toBeTruthy();
  });

  it('a raise before today is met, and a lowering after it, apply today', async () => {
    saveSession({ ...day('today', '2026-10-07T04:00:00Z'), endedAt: Date.parse('2026-10-07T04:50:00Z'), durationMs: 50 * MIN }, T0);
    kv.storeDailyGoal(60, '2026-10-01');
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByTestId('goal-edit'));
    fireEvent.press(screen.getByTestId('goal-preset-120'));
    await settle();
    expect(screen.queryByTestId('goal-starts-tomorrow')).toBeNull();
    expect(kv.loadDailyGoalHistory()).toEqual([
      { from: '2026-10-01', minutes: 60 },
      { from: '2026-10-07', minutes: 120 },
    ]);
    fireEvent.press(screen.getByTestId('goal-sheet-minus'));
    fireEvent.press(screen.getByTestId('goal-sheet-done'));
    await settle();
    expect(kv.loadDailyGoalHistory()).toEqual([
      { from: '2026-10-01', minutes: 60 },
      { from: '2026-10-07', minutes: 105 },
    ]);
    expect(screen.getByTestId('goal-progress').props.children).toContain('1 sa 45 dk');
  });

  it('a change just after midnight is noted on the new day, though the idle clock still shows the old one', async () => {
    kv.storeDailyGoal(60, '2026-10-01');
    jest.setSystemTime(Date.parse('2026-10-07T20:59:30Z')); // 23:59:30 Istanbul
    renderRouter(APP_DIR, { initialUrl: '/' });
    // 00:00:10 on 8 October; the idle render clock ticks once a minute and has not moved yet.
    jest.setSystemTime(Date.parse('2026-10-07T21:00:10Z'));
    fireEvent.press(screen.getByTestId('goal-edit'));
    fireEvent.press(screen.getByTestId('goal-preset-120'));
    fireEvent.press(screen.getByTestId('goal-sheet-done'));
    await settle();
    expect(kv.loadDailyGoalHistory()).toEqual([
      { from: '2026-10-01', minutes: 60 },
      { from: '2026-10-08', minutes: 120 },
    ]);
  });
});

describe('backup screen on the real storage', () => {
  const session = (id: string): CompletedSession => ({
    id,
    subjectId: 'kimya',
    topicId: null,
    startedAt: Date.parse('2026-10-01T07:00:00Z'),
    endedAt: Date.parse('2026-10-01T08:00:00Z'),
    pauses: [],
    durationMs: HOUR,
    source: 'timer',
  });
  const backup = (extra: Record<string, unknown> = {}) =>
    JSON.stringify({
      format: 'etut-yedek',
      schemaVersion: 1,
      exportedAt: Date.parse('2026-10-02T00:00:00Z'),
      profile: { birthYear: 2000, examType: 'YKS', yksArea: 'sozel' },
      sessions: [session('x')],
      exams: [],
      topicProgress: [],
      ...extra,
    });

  it('a file from a newer app version is refused with "update first", nothing changes', async () => {
    saveSession(session('a'), T0);
    mockSurfaces.pickText = backup({ schemaVersion: 99 });
    renderRouter(APP_DIR, { initialUrl: '/yedek' });
    await act(async () => {
      fireEvent.press(screen.getByTestId('backup-import'));
    });
    expect(screen.getByTestId('backup-error').props.children).toBe(
      'Bu yedek uygulamanın daha yeni bir sürümüyle alınmış. Önce uygulamayı güncelle.',
    );
    expect(screen.queryByTestId('backup-preview')).toBeNull();
    expect(allSessions().map((s) => s.id)).toEqual(['a']);
  });

  it('"Değiştir" then "Geri al": the database and the profile are back as before; the copy is gone', async () => {
    saveSession(session('a'), T0);
    mockSurfaces.pickText = backup();
    renderRouter(APP_DIR, { initialUrl: '/yedek' });
    await act(async () => {
      fireEvent.press(screen.getByTestId('backup-import'));
    });
    fireEvent.press(screen.getByTestId('backup-mode-replace'));
    fireEvent.press(screen.getByTestId('backup-confirm'));
    fireEvent.press(screen.getByTestId('backup-replace-yes'));
    expect(allSessions().map((s) => s.id)).toEqual(['x']);
    expect(kv.loadProfile()?.yksArea).toBe('sozel');
    expect(kv.loadReplaceUndo()).not.toBeNull();

    fireEvent.press(screen.getByTestId('backup-undo'));
    fireEvent.press(screen.getByTestId('backup-undo-yes'));
    expect(allSessions().map((s) => s.id)).toEqual(['a']);
    expect(kv.loadProfile()?.yksArea).toBe('sayisal');
    expect(kv.loadReplaceUndo()).toBeNull();
    expect(screen.getByTestId('backup-message').props.children).toBe(
      'Geri alındı. Şu an 1 çalışma kaydı, 0 deneme ve 0 konu işareti var.',
    );
  });

  it('"Değiştir" with an older file keeps the settings it does not have; "Geri al" clears the ones not set before', async () => {
    const reminders = { ...kv.loadReminderPrefs(), daily: { enabled: true, hour: 17, minute: 30 } };
    kv.storeKeepAwake(true);
    kv.storeReminderPrefs(reminders);
    kv.storeRemindersConfirmed();
    mockSurfaces.pickText = backup();
    renderRouter(APP_DIR, { initialUrl: '/yedek' });
    await act(async () => {
      fireEvent.press(screen.getByTestId('backup-import'));
    });
    fireEvent.press(screen.getByTestId('backup-mode-replace'));
    fireEvent.press(screen.getByTestId('backup-confirm'));
    fireEvent.press(screen.getByTestId('backup-replace-yes'));
    expect(allSessions().map((s) => s.id)).toEqual(['x']);
    expect(kv.loadStoredKeepAwake()).toBe(true);
    expect(kv.loadStoredAwayRule()).toBeUndefined();
    expect(kv.loadStoredReminderPrefs()).toEqual(reminders);
    expect(kv.loadRemindersConfirmed()).toBe(true);

    kv.storeAwayRule('ask');
    fireEvent.press(screen.getByTestId('backup-undo'));
    fireEvent.press(screen.getByTestId('backup-undo-yes'));
    expect(kv.loadStoredKeepAwake()).toBe(true);
    expect(kv.loadStoredAwayRule()).toBeUndefined();
  });

  it.each([
    ['no mark', {}],
    ['a mark that is not `true`', { allSettings: 1 }],
  ])('"Geri al" with a copy made by 0.5.x (%s) keeps the settings that version did not back up', (_, mark) => {
    const reminders = { ...kv.loadReminderPrefs(), daily: { enabled: true, hour: 17, minute: 30 } };
    saveSession(session('a'), T0);
    kv.storeKeepAwake(true);
    kv.storeAwayRule('ask');
    kv.storeReminderPrefs(reminders);
    kv.storeRemindersConfirmed();
    mainKv().set('etut.replaceUndo.v1', JSON.stringify({ createdAt: T0, text: backup(), ...mark }));
    renderRouter(APP_DIR, { initialUrl: '/yedek' });
    fireEvent.press(screen.getByTestId('backup-undo'));
    fireEvent.press(screen.getByTestId('backup-undo-yes'));
    expect(allSessions()).toEqual([session('x')]);
    expect(kv.loadStoredKeepAwake()).toBe(true);
    expect(kv.loadStoredAwayRule()).toBe('ask');
    expect(kv.loadStoredReminderPrefs()).toEqual(reminders);
    expect(kv.loadRemindersConfirmed()).toBe(true);
  });

  it('a second "Değiştir" within the window keeps the copy from before the first one', async () => {
    saveSession(session('a'), T0);
    mockSurfaces.pickText = backup();
    renderRouter(APP_DIR, { initialUrl: '/yedek' });
    const replace = async () => {
      await act(async () => {
        fireEvent.press(screen.getByTestId('backup-import'));
      });
      fireEvent.press(screen.getByTestId('backup-mode-replace'));
      fireEvent.press(screen.getByTestId('backup-confirm'));
    };
    // Half a minute after the screen opened (no render tick in between).
    act(() => jest.setSystemTime(T0 + 30_000));
    await replace();
    fireEvent.press(screen.getByTestId('backup-replace-yes'));
    expect(allSessions().map((s) => s.id)).toEqual(['x']);
    expect(screen.getByTestId('backup-undo-card')).toBeTruthy();

    // An hour later, another file: the second question says what "Geri al" will bring back.
    act(() => jest.setSystemTime(T0 + HOUR));
    mockSurfaces.pickText = backup({ sessions: [session('y')] });
    await replace();
    expect(screen.getByTestId('backup-replace-sure').props.children).toBe(
      'Emin misin? Bu telefondaki 1 çalışma kaydı, 0 deneme ve 0 konu işareti silinip yerine yedektekiler gelecek. ' +
        'Yeni kopya alınmaz: “Geri al” verileri ilk “Değiştir”den önceki ana (7 Ekim 2026 09:00) döndürür.',
    );
    fireEvent.press(screen.getByTestId('backup-replace-yes'));
    expect(allSessions().map((s) => s.id)).toEqual(['y']);
    expect(kv.loadReplaceUndo()?.createdAt).toBe(T0 + 30_000);

    // "Geri al" brings back the data from before the first replace, not the file in between.
    fireEvent.press(screen.getByTestId('backup-undo'));
    fireEvent.press(screen.getByTestId('backup-undo-yes'));
    expect(allSessions().map((s) => s.id)).toEqual(['a']);
    expect(kv.loadProfile()?.yksArea).toBe('sayisal');
  });

  it('the "Geri al" copy is dropped on the first return to the app after its day, without a restart', () => {
    kv.storeReplaceUndo({ createdAt: T0, text: backup() });
    const from = listenersFrom();
    renderRouter(APP_DIR, { initialUrl: '/' });
    expect(kv.loadReplaceUndo()).not.toBeNull();
    // Back within the day: kept.
    emitAppState('background', from);
    act(() => jest.setSystemTime(T0 + 23 * HOUR));
    emitAppState('active', from);
    expect(kv.loadReplaceUndo()).not.toBeNull();
    // Back after the day, the app was only suspended: gone.
    emitAppState('background', from);
    act(() => jest.setSystemTime(T0 + 25 * HOUR));
    emitAppState('active', from);
    expect(kv.loadReplaceUndo()).toBeNull();
  });

  it('a restore made in pomodoro mode shows pomodoro on the open timer screen; a tap is stored', async () => {
    mockSurfaces.pickText = backup({ settings: { timerMode: 'pomodoro' } });
    renderRouter(APP_DIR, { initialUrl: '/' });
    expect(screen.getByTestId('mode-stopwatch').props.accessibilityState).toMatchObject({ selected: true });
    act(() => router.push('/yedek'));
    await act(async () => {
      fireEvent.press(screen.getByTestId('backup-import'));
    });
    fireEvent.press(screen.getByTestId('backup-mode-replace'));
    fireEvent.press(screen.getByTestId('backup-confirm'));
    fireEvent.press(screen.getByTestId('backup-replace-yes'));
    expect(kv.loadTimerMode()).toBe('pomodoro');
    act(() => router.back());
    expect(screen.getByTestId('mode-pomodoro').props.accessibilityState).toMatchObject({ selected: true });
    fireEvent.press(screen.getByTestId('mode-stopwatch'));
    expect(kv.loadTimerMode()).toBe('stopwatch');
    expect(screen.getByTestId('mode-stopwatch').props.accessibilityState).toMatchObject({ selected: true });
  });

  describe('a restore that fails part-way leaves everything as it was', () => {
    /** 13 when declared: a younger age than ADULT's, so a restore writes the K-17 record too. */
    const YOUNG = { birthYear: 2012, examType: 'YKS', yksArea: 'sozel' };
    const file = () => backup({ profile: YOUNG, settings: { dailyGoalMinutes: 300 } });
    const diskFull = new Error('disk full');
    const failWrites = {
      profile: () => mockKvFailing.set('etut.profile.v1', diskFull),
      declaration: () => mockKvFailing.set('youngestBirthYear', diskFull),
      // After the goal, which is then already the new one.
      settings: () => mockKvFailing.set('etut.netTargets.v1', diskFull),
      rows: () =>
        getDb().execSync("CREATE TRIGGER no_insert BEFORE INSERT ON sessions BEGIN SELECT RAISE(ABORT, 'disk full'); END"),
    };
    type Step = keyof typeof failWrites;
    const cases = (Object.keys(failWrites) as Step[]).flatMap((step) =>
      (['merge', 'replace'] as ImportMode[]).map((mode): [Step, ImportMode] => [step, mode]),
    );
    const stored = () => ({
      sessions: allSessions().map((s) => s.id).sort(),
      goal: kv.loadDailyGoal(),
      profile: kv.loadProfile(),
      declared: loadYoungestDeclaredBirthYear(),
    });
    const BEFORE = { sessions: ['a'], goal: 60, profile: ADULT, declared: null };

    beforeEach(() => {
      saveSession(session('a'), T0);
      kv.storeDailyGoal(60, '2026-10-07');
    });
    afterEach(() => getDb().execSync('DROP TRIGGER IF EXISTS no_insert'));

    async function restoreOnScreen(mode: ImportMode) {
      mockSurfaces.pickText = file();
      renderRouter(APP_DIR, { initialUrl: '/yedek' });
      await act(async () => {
        fireEvent.press(screen.getByTestId('backup-import'));
      });
      return () => {
        fireEvent.press(screen.getByTestId(`backup-mode-${mode}`));
        fireEvent.press(screen.getByTestId('backup-confirm'));
        if (mode === 'replace') fireEvent.press(screen.getByTestId('backup-replace-yes'));
      };
    }

    it.each(cases)('writing the %s fails, "%s": old data, goal, profile and record; the error is shown', async (step, mode) => {
      const confirm = await restoreOnScreen(mode);
      failWrites[step]();
      confirm();
      expect(screen.getByTestId('backup-error').props.children).toBe('İşlem tamamlanamadı. Yeniden dene.');
      expect(screen.queryByTestId('backup-message')).toBeNull();
      expect(stored()).toEqual(BEFORE);
    });

    it.each<[ImportMode, KilledAt]>([
      ['merge', 'before the commit'],
      ['merge', 'after the commit'],
      ['replace', 'before the commit'],
      ['replace', 'after the commit'],
    ])('"%s", the app killed %s: the next start puts everything back', async (mode, when) => {
      const confirm = await restoreOnScreen(mode);
      killInTransaction(when, confirm);
      screen.unmount();
      // Half done: the new profile and age record are already there.
      expect(stored()).toMatchObject({ profile: { birthYear: 2012 }, declared: 2012 });
      expect(stored().sessions.includes('x')).toBe(when === 'after the commit');

      renderRouter(APP_DIR, { initialUrl: '/' });
      expect(stored()).toEqual(BEFORE);
      expect(mainKv().has('etut.restorePending.v1')).toBe(false);
    });

    it.each<[ImportMode, string[], string]>([
      ['merge', ['a', 'x'], 'sayisal'],
      ['replace', ['x'], 'sozel'],
    ])('nothing fails, "%s": data, profile and record are the restored ones', async (mode, sessions, yksArea) => {
      const confirm = await restoreOnScreen(mode);
      confirm();
      expect(screen.queryByTestId('backup-error')).toBeNull();
      expect(stored()).toEqual({
        sessions,
        goal: mode === 'replace' ? 300 : 60,
        profile: { ...ADULT, birthYear: 2012, yksArea, soloOnly: true },
        declared: 2012,
      });
    });

    function renderAppState() {
      let state: ReturnType<typeof useAppState> | undefined;
      function Probe() {
        state = useAppState();
        return null;
      }
      render(
        <AppStateProvider>
          <Probe />
        </AppStateProvider>,
      );
      return () => state!;
    }
    const parsed = () => {
      const result = parseBackup(file());
      if (!result.ok) throw new Error(result.error);
      return result.file;
    };

    it.each(cases)('writing the %s fails, "%s": the original error is thrown, the app state does not change', (step, mode) => {
      const state = renderAppState();
      const { profile, dataVersions } = state();
      failWrites[step]();
      expect(() => act(() => void state().importBackup(parsed(), mode))).toThrow('disk full');
      expect(state().profile).toBe(profile);
      expect(state().dataVersions).toBe(dataVersions);
    });

    /** The first write of `key` works, the later ones (putting the old value back) fail. */
    function failSecondWrite(key: string) {
      const kvFile = mainKv();
      const set = kvFile.set.bind(kvFile);
      let writes = 0;
      const spy = jest.spyOn(kvFile, 'set').mockImplementation((k, value) => {
        if (k === key && ++writes > 1) throw new Error('second error');
        return set(k, value);
      });
      return () => {
        spy.mockRestore();
        return writes;
      };
    }

    it('putting the profile back fails too: the record still goes back, the first error is thrown', () => {
      // An earlier record, so putting it back is a write and not a removal.
      storeYoungestDeclaredBirthYear(2012);
      const state = renderAppState();
      const younger = { ...parsed(), profile: { ...YOUNG, birthYear: 2013 } as Profile };
      failWrites.rows();
      const profileWrites = failSecondWrite('etut.profile.v1');
      expect(() => act(() => void state().importBackup(younger, 'merge'))).toThrow('disk full');
      expect(profileWrites()).toBe(2);
      expect(loadYoungestDeclaredBirthYear()).toBe(2012);
    });

    it.each([
      ['no copy', null],
      ['a copy past its day', { createdAt: T0 - 25 * HOUR, text: 'old', allSettings: true as const }],
      ['a copy that can still be undone', { createdAt: T0 - HOUR, text: 'old' }],
    ])('a failed "Değiştir" leaves the "Geri al" copy as it was: %s', (_, undo) => {
      const state = renderAppState();
      kv.storeReplaceUndo(undo);
      failWrites.rows();
      expect(() => act(() => void state().importBackup(parsed(), 'replace'))).toThrow('disk full');
      expect(kv.loadReplaceUndo()).toEqual(undo);
    });

    it('a failed "Değiştir", a new session, then one that works: "Geri al" brings the new session back too', () => {
      const state = renderAppState();
      failWrites.rows();
      expect(() => act(() => void state().importBackup(parsed(), 'replace'))).toThrow('disk full');
      getDb().execSync('DROP TRIGGER no_insert');
      saveSession(session('b'), T0);
      act(() => void state().importBackup(parsed(), 'replace'));
      expect(stored().sessions).toEqual(['x']);
      act(() => void state().undoReplace());
      expect(stored().sessions).toEqual(['a', 'b']);
    });

    it.each([
      ['goal', 'etut.dailyGoalMinutes.v1'],
      ['profile', 'etut.profile.v1'],
    ])('a failed "Değiştir" that could not put the %s back keeps its copy: "Geri al" still can', (_, key) => {
      const state = renderAppState();
      failWrites.rows();
      const writes = failSecondWrite(key);
      expect(() => act(() => void state().importBackup(parsed(), 'replace'))).toThrow('disk full');
      expect(writes()).toBe(2);
      getDb().execSync('DROP TRIGGER no_insert');
      expect(stored()).not.toEqual(BEFORE);
      expect(kv.loadReplaceUndo()?.createdAt).toBe(T0);
      act(() => void state().undoReplace());
      expect(stored()).toMatchObject({ sessions: ['a'], goal: 60, profile: { yksArea: 'sayisal' } });
    });

    it('"Geri al" worked but its copy cannot be deleted: still a success', async () => {
      const confirm = await restoreOnScreen('replace');
      confirm();
      mockKvFailing.set('etut.replaceUndo.v1', diskFull);
      fireEvent.press(screen.getByTestId('backup-undo'));
      fireEvent.press(screen.getByTestId('backup-undo-yes'));
      expect(screen.queryByTestId('backup-error')).toBeNull();
      expect(screen.getByTestId('backup-message').props.children).toBe(
        'Geri alındı. Şu an 1 çalışma kaydı, 0 deneme ve 0 konu işareti var.',
      );
      expect(stored().sessions).toEqual(['a']);
    });

    it.each(Object.keys(failWrites) as Step[])('"Geri al" with writing the %s failing: the restored data and the copy stay', async (step) => {
      const confirm = await restoreOnScreen('replace');
      confirm();
      // The copy goes back to an adult profile, but the younger age stays (K-17). The record is
      // taken away here, so that "Geri al" has one to write.
      storeYoungestDeclaredBirthYear(null);
      const restored = stored();
      expect(restored.sessions).toEqual(['x']);
      failWrites[step]();
      fireEvent.press(screen.getByTestId('backup-undo'));
      fireEvent.press(screen.getByTestId('backup-undo-yes'));
      expect(screen.getByTestId('backup-error').props.children).toBe('İşlem tamamlanamadı. Yeniden dene.');
      expect(stored()).toEqual(restored);
      expect(kv.loadReplaceUndo()).not.toBeNull();
    });
  });
});

describe('timer on the real storage', () => {
  it('a session 23:30–00:45 counts 75 min on the day it started: summary, Geçmiş, streak, week', () => {
    kv.storeDailyGoal(75, '2026-10-01');
    const startAt = Date.parse('2026-10-06T20:30:00Z'); // Tue 23:30 Istanbul
    jest.setSystemTime(startAt);
    renderRouter(APP_DIR, { initialUrl: '/' });
    start();
    at(startAt + 75 * MIN); // Wed 00:45
    finish();
    expect(screen.getByTestId('timer-saved').props.accessibilityLabel).toBe('Kaydedildi: 1 sa 15 dk');
    expect(screen.getByTestId('finish-yesterday').props.children).toBe('Dünün çalışmasına eklendi.');
    // Nothing of it on today's goal, so no "Hedef: %0 → %0".
    expect(screen.getByTestId('finish-detail').props.children).not.toContain('Hedef:');
    expect(screen.getByTestId('today-total').props.children).toBe('0 dk');
    // Tuesday met the 75 min goal with this one session; Wednesday is not over.
    expect(screen.getByTestId('streak').props.accessibilityLabel).toMatch(/^Seri: 1 gün\./);

    const id = allSessions()[0].id;
    act(() => router.push('/gecmis'));
    // One day card (Tuesday), its total, subject line and session row all 1 sa 15 dk.
    expect(screen.queryByTestId('history-sessions-2026-10-07')).toBeNull();
    fireEvent.press(screen.getByTestId('history-sessions-2026-10-06'));
    expect(within(screen.getByTestId(`history-session-${id}`)).getByText('1 sa 15 dk')).toBeTruthy();
    expect(screen.getAllByText('1 sa 15 dk')).toHaveLength(3);
    expect(screen.queryByText('30 dk')).toBeNull();
    expect(screen.queryByText('45 dk')).toBeNull();

    act(() => router.push('/haftalik'));
    expect(screen.getByTestId('weekly-total').props.children).toBe('1 sa 15 dk');
    expect(screen.getByTestId('weekly-longest').props.children).toBe('1 sa 15 dk');
    expect(screen.getByTestId('monthly-day-2026-10-06').props.accessibilityLabel).toContain('1 sa 15 dk');
    expect(screen.getByTestId('monthly-day-2026-10-07').props.accessibilityLabel).toContain('çalışma yok');
  });

  it('heartbeat: every 5 s while running the stored session records the time; not while paused', () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    start();
    // (Fake timers move the clock with the timers.)
    expect(storedActive()?.lastSeenAt).toBe(T0);
    act(() => jest.advanceTimersByTime(4_999));
    expect(storedActive()?.lastSeenAt).toBe(T0);
    act(() => jest.advanceTimersByTime(1));
    expect(storedActive()?.lastSeenAt).toBe(T0 + 5_000);
    act(() => jest.advanceTimersByTime(5_000));
    expect(storedActive()?.lastSeenAt).toBe(T0 + 10_000);

    fireEvent.press(screen.getByTestId('timer-pause'));
    act(() => jest.advanceTimersByTime(50_000));
    expect(storedActive()?.lastSeenAt).toBe(T0 + 10_000);
    fireEvent.press(screen.getByTestId('timer-resume'));
    // Resuming records the moment, then the heartbeat goes on.
    expect(storedActive()?.lastSeenAt).toBe(T0 + 60_000);
    act(() => jest.advanceTimersByTime(5_000));
    expect(storedActive()?.lastSeenAt).toBe(T0 + 65_000);
  });

  it('by default ("Çalışmaya devam say") time away counts; past 3 hours the rest is asked about once', () => {
    const from = listenersFrom();
    renderRouter(APP_DIR, { initialUrl: '/' });
    start();
    at(T0 + MIN);
    // Half an hour away: study time, nothing asked.
    emitAppState('background', from);
    act(() => jest.setSystemTime(T0 + 31 * MIN));
    emitAppState('active', from);
    expect(screen.queryByTestId('away-title')).toBeNull();
    // Five hours away: the first three count, the other two are a break until the student answers.
    at(T0 + 32 * MIN);
    emitAppState('background', from);
    act(() => jest.setSystemTime(T0 + 332 * MIN));
    emitAppState('active', from);
    expect(screen.getByTestId('away-title').props.children).toBe('3 saatten uzun uygulamanın dışındaydın.');
    expect(screen.getByText('İlk 3 saat sayaç saymaya devam etti, sonraki 2 sa mola sayıldı.')).toBeTruthy();
    // Unanswered, "Bitir" asks the same.
    finish();
    expect(screen.getByTestId('finish-check-title').props.children).toBe(
      'Bitirmeden önce: 3 saatten uzun uygulamanın dışındaydın.',
    );
    expect(screen.getByText('İlk 3 saat sayaç saymaya devam etti. Sonraki 2 sa çalışma mıydı?')).toBeTruthy();
    fireEvent.press(screen.getByTestId('finish-away-break'));
    expect(allSessions()[0].durationMs).toBe(212 * MIN);
  });

  it('pomodoro, by default: past 3 hours only the work blocks are asked about', () => {
    const from = listenersFrom();
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByTestId('mode-pomodoro'));
    start();
    at(T0 + 10 * MIN);
    emitAppState('background', from);
    // Back at 4:10: asked about 3:10–4:10, of which the work blocks 3:10–3:35 and 3:40–4:05.
    act(() => jest.setSystemTime(T0 + 250 * MIN));
    emitAppState('active', from);
    expect(screen.getByTestId('away-title').props.children).toBe('3 saatten uzun uygulamanın dışındaydın.');
    expect(
      screen.getByText('İlk 3 saat sayaç saymaya devam etti; sonrasında çalışma bloklarına denk gelen 50 dk mola sayıldı.'),
    ).toBeTruthy();
  });

  it('app killed in the foreground: on the next start the time after the last heartbeat is away', () => {
    kv.storeAwayRule('ask');
    renderRouter(APP_DIR, { initialUrl: '/' });
    start();
    act(() => jest.advanceTimersByTime(5 * MIN));
    expect(storedActive()?.lastSeenAt).toBe(T0 + 5 * MIN);
    screen.unmount();

    // Cold start 30 minutes later: no background event was recorded.
    jest.setSystemTime(T0 + 35 * MIN);
    renderRouter(APP_DIR, { initialUrl: '/' });
    expect(screen.getByTestId('away-title').props.children).toBe('30 dk uygulamanın dışındaydın.');
    fireEvent.press(screen.getByTestId('away-credit'));
    finish();
    expect(allSessions()[0].durationMs).toBe(35 * MIN);
  });

  it('"Çalışıyordum" after the clock was set back before the start keeps the whole session', () => {
    kv.storeAwayRule('ask');
    const from = listenersFrom();
    renderRouter(APP_DIR, { initialUrl: '/' });
    start();
    // One minute of study, an hour away, back in the app: the absence is asked about.
    at(T0 + MIN);
    emitAppState('background', from);
    act(() => jest.setSystemTime(T0 + 61 * MIN));
    emitAppState('active', from);
    expect(screen.getByTestId('away-title').props.children).toBe('1 sa uygulamanın dışındaydın.');
    // Now the network sets the clock two hours back, before the start.
    at(T0 - 2 * HOUR);
    act(() => jest.advanceTimersByTime(5_000));
    fireEvent.press(screen.getByTestId('away-credit'));
    expect(screen.queryByTestId('away-title')).toBeNull();
    finish();
    expect(allSessions()).toHaveLength(1);
    expect(allSessions()[0]).toMatchObject({ startedAt: T0, endedAt: T0 + 61 * MIN, durationMs: 61 * MIN, pauses: [] });
  });

  it('a clock set back while away does not count as an absence', () => {
    const from = listenersFrom();
    renderRouter(APP_DIR, { initialUrl: '/' });
    start();
    at(T0 + 10 * MIN);
    emitAppState('background', from);
    act(() => jest.setSystemTime(T0 + 3 * MIN));
    emitAppState('active', from);
    expect(screen.queryByTestId('away-title')).toBeNull();
    expect(screen.getByTestId('timer-status').props.children).toBe('Çalışıyorsun');
    expect(storedActive()?.pendingAway).toBeNull();
  });

  it('a session over 24 hours: asked, saved whole on the day it started and kept in the backup', async () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    start();
    at(T0 + 25 * HOUR);
    finish();
    expect(screen.getByTestId('finish-check-title').props.children).toBe('Bu oturum 25 sa sürmüş görünüyor.');
    expect(allSessions()).toEqual([]);
    fireEvent.press(screen.getByTestId('finish-long-all'));
    expect(allSessions()).toHaveLength(1);
    expect(allSessions()[0]).toMatchObject({ startedAt: T0, endedAt: T0 + 25 * HOUR, durationMs: 25 * HOUR });
    // All of it went to 7 Oct, the day it started: today (8 Oct, Istanbul) holds none of it.
    expect(screen.getByTestId('today-total').props.children).toBe('0 dk');
    expect(screen.getByTestId('finish-yesterday')).toBeTruthy();

    act(() => router.push('/yedek'));
    await act(async () => {
      fireEvent.press(screen.getByTestId('backup-export'));
    });
    expect(screen.getByTestId('backup-message')).toBeTruthy();
    const file = JSON.parse(mockSurfaces.shared[0].content) as { sessions: CompletedSession[] };
    expect(file.sessions.map((s) => s.durationMs)).toEqual([25 * HOUR]);
  });

  it('… or only its first 10 hours', () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    start();
    at(T0 + 25 * HOUR);
    finish();
    fireEvent.press(screen.getByTestId('finish-long-cap'));
    expect(allSessions()[0]).toMatchObject({ startedAt: T0, endedAt: T0 + 10 * HOUR, durationMs: 10 * HOUR });
    // All of it was yesterday.
    expect(screen.getByTestId('today-total').props.children).toBe('0 dk');
  });

  it('"Çalışıyordum, ekle ve bitir": the summary and VoiceOver count the added time towards the goal', () => {
    kv.storeDailyGoal(120, '2026-10-07');
    saveSession(
      { id: 'earlier', subjectId: 'kimya', topicId: null, startedAt: T0 - 3 * HOUR, endedAt: T0 - 2 * HOUR, pauses: [], durationMs: HOUR, source: 'timer' },
      T0,
    );
    kv.storeAwayRule('ask');
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
    const from = listenersFrom();
    renderRouter(APP_DIR, { initialUrl: '/' });
    start();
    // 30 minutes of study, then 40 minutes outside the app.
    at(T0 + 30 * MIN);
    emitAppState('background', from);
    act(() => jest.setSystemTime(T0 + 70 * MIN));
    emitAppState('active', from);
    finish();
    fireEvent.press(screen.getByTestId('finish-away-credit'));
    expect(allSessions().find((s) => s.id !== 'earlier')?.durationMs).toBe(70 * MIN);
    // 60 + 70 minutes: over the 2-hour goal.
    expect(screen.getByTestId('finish-goal-reached')).toBeTruthy();
    expect(screen.getByTestId('finish-detail').props.children).not.toContain('Hedef:');
    expect(announce).toHaveBeenCalledWith('Kaydedildi: 1 sa 10 dk. Bugün toplam 2 sa 10 dk. Bugünkü hedef tamam.');
    announce.mockRestore();
  });

  it('"İlk 10 saati kaydet": the summary judges the goal by the 10 hours saved, not the 12 run', () => {
    kv.storeDailyGoal(11 * 60, '2026-10-07');
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
    renderRouter(APP_DIR, { initialUrl: '/' });
    start();
    at(T0 + 12 * HOUR);
    finish();
    fireEvent.press(screen.getByTestId('finish-long-cap'));
    expect(allSessions()[0].durationMs).toBe(10 * HOUR);
    expect(screen.queryByTestId('finish-goal-reached')).toBeNull();
    expect(screen.getByTestId('finish-detail').props.children).toContain('Hedef: %0 → %90');
    expect(announce).toHaveBeenCalledWith('Kaydedildi: 10 sa. Bugün toplam 10 sa.');
    announce.mockRestore();
  });

  it('a question count saved after Bitir turns "Geri al" off, so the count is never dropped', () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    start();
    at(T0 + 20 * MIN);
    finish();
    expect(screen.getByTestId('finish-undo')).toBeTruthy();
    fireEvent.changeText(screen.getByTestId('finish-questions-input'), '35');
    fireEvent.press(screen.getByTestId('finish-questions-save'));
    expect(screen.getByTestId('finish-questions-message').props.children).toBe('35 soru kaydedildi.');
    expect(screen.queryByTestId('finish-undo')).toBeNull();
    act(() => jest.advanceTimersByTime(UNDO_FINISH_MS + 1_000));
    expect(allSessions()).toHaveLength(1);
    expect(allSessions()[0].questions).toBe(35);
    // Read back from the database into today's line.
    expect(screen.getByTestId('today-questions').props.children).toBe('35 soru');
  });

  it('a topic marked in the summary is stored; "Geri al" puts the earlier mark back with its time', () => {
    getDb().runSync("INSERT INTO topic_progress (topic_id, status, updated_at) VALUES ('tyt.fizik.basinc', 'review', 7)");
    const marks = () => getDb().getAllSync('SELECT topic_id, status, updated_at FROM topic_progress');
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByTestId('subject-fizik'));
    fireEvent.press(screen.getByTestId('topic-picker-toggle'));
    fireEvent.press(screen.getByTestId('topic-tyt.fizik.basinc'));
    start();
    at(T0 + 20 * MIN);
    finish();
    // The first Bitir also makes the one-time widget card due.
    expect(mainKv().get('etut.widgetTip.v1')).toBe('due');
    expect(screen.getByTestId('widget-tip')).toBeTruthy();
    expect(screen.getByTestId('finish-topic-review').props.accessibilityState).toEqual({ selected: true });
    fireEvent.press(screen.getByTestId('finish-topic-done'));
    expect(marks()).toEqual([{ topic_id: 'tyt.fizik.basinc', status: 'done', updated_at: T0 + 20 * MIN }]);
    fireEvent.press(screen.getByTestId('finish-undo'));
    expect(allSessions()).toHaveLength(0);
    expect(marks()).toEqual([{ topic_id: 'tyt.fizik.basinc', status: 'review', updated_at: 7 }]);
  });

  it('"Geri al": inside the window the stored row goes and the session runs on; after it, it stays', () => {
    kv.storeKeepAwake(true);
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByTestId('subject-fizik'));
    start();
    const id = storedActive()!.id;
    at(T0 + 2 * MIN);
    finish();
    expect(allSessions().map((s) => s.id)).toEqual([id]);
    expect(storedActive()).toBeNull();
    act(() => jest.advanceTimersByTime(UNDO_FINISH_MS - 2_000));
    fireEvent.press(screen.getByTestId('finish-undo'));
    expect(allSessions()).toEqual([]);
    expect(storedActive()).toMatchObject({ id, subjectId: 'fizik' });
    expect(mockSurfaces.keepAwake.size).toBe(1);

    at(Date.now() + MIN);
    finish();
    act(() => jest.advanceTimersByTime(UNDO_FINISH_MS + 1_000));
    expect(screen.queryByTestId('finish-undo')).toBeNull();
    expect(allSessions().map((s) => s.id)).toEqual([id]);
    expect(allSessions()[0].durationMs).toBeGreaterThanOrEqual(3 * MIN);
  });

  it('screen kept on only when turned on (default off), while running on the timer screen; the setting survives a restart', () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    start();
    expect(mockSurfaces.keepAwake.size).toBe(0);
    act(() => router.push('/ayarlar'));
    expect(screen.getByTestId('settings-keep-awake-off').props.accessibilityState.selected).toBe(true);
    fireEvent.press(screen.getByTestId('settings-keep-awake-on'));
    expect(kv.loadKeepAwake()).toBe(true);
    // On another tab the phone may lock as usual.
    expect(mockSurfaces.keepAwake.size).toBe(0);
    act(() => router.push('/'));
    expect(mockSurfaces.keepAwake.size).toBe(1);
    screen.unmount();

    renderRouter(APP_DIR, { initialUrl: '/' });
    expect(screen.getByTestId('timer-status')).toBeTruthy();
    expect(mockSurfaces.keepAwake.size).toBe(1);
    fireEvent.press(screen.getByTestId('timer-pause'));
    expect(mockSurfaces.keepAwake.size).toBe(0);
    fireEvent.press(screen.getByTestId('timer-resume'));
    expect(mockSurfaces.keepAwake.size).toBe(1);
    act(() => router.push('/ayarlar'));
    expect(screen.getByTestId('settings-keep-awake-on').props.accessibilityState.selected).toBe(true);
    fireEvent.press(screen.getByTestId('settings-keep-awake-off'));
    expect(kv.loadKeepAwake()).toBe(false);
    act(() => router.push('/'));
    expect(mockSurfaces.keepAwake.size).toBe(0);
  });
});

describe('settings: "Sayaç çalışırken" after another change on the same screen', () => {
  // Passes here because Jest does not run the React Compiler; the shipped bundles do, and there
  // these chips do freeze (use-stored-compiler.test.tsx, scripts/test-web.mjs step 5b-2).
  it('saving the exam area first does not freeze the keep-awake and away-rule chips', () => {
    renderRouter(APP_DIR, { initialUrl: '/ayarlar' });
    fireEvent.press(screen.getByTestId('settings-yks-area-esit_agirlik'));
    fireEvent.press(screen.getByTestId('settings-exam-save'));
    expect(kv.loadProfile()?.yksArea).toBe('esit_agirlik');
    fireEvent.press(screen.getByTestId('settings-keep-awake-on'));
    expect(kv.loadKeepAwake()).toBe(true);
    expect(screen.getByTestId('settings-keep-awake-on').props.accessibilityState.selected).toBe(true);
    expect(screen.getByTestId('settings-away-info').props.children).toContain('3 saate kadar çalışma sayılır');
    fireEvent.press(screen.getByTestId('settings-away-ask'));
    expect(kv.loadAwayRule()).toBe('ask');
    expect(screen.getByTestId('settings-away-info').props.children).toContain('10 saniyeden uzun');
  });
});

describe('system surfaces are not rewritten with the same content', () => {
  it('coming back to the foreground with nothing changed sends no Live Activity update and no widget timeline', async () => {
    // Default "Çalışmaya devam say": a short trip out sends where the clock would freeze (3 hours
    // later) once and takes it back once (with "Sor" it freezes at once, see the next test).
    const from = listenersFrom();
    renderRouter(APP_DIR, { initialUrl: '/' });
    start();
    await settle();
    expect(mockSurfaces.liveActivities).toHaveLength(1);
    const counts = () => ({ starts: mockSurfaces.liveStarts, updates: mockSurfaces.liveUpdates, widget: mockSurfaces.widgetWrites });
    const before = counts();

    // Two short trips out of the app (within the 10 s tolerance) and a few clock ticks.
    for (let i = 1; i <= 2; i++) {
      emitAppState('background', from);
      await settle();
      expect(mockSurfaces.liveActivities[0]).toMatchObject({
        status: 'Çalışıyorsun',
        awayAt: storedActive()!.backgroundedAt! + 3 * HOUR,
      });
      act(() => jest.setSystemTime(T0 + i * 3_000));
      emitAppState('active', from);
      await settle();
      expect(mockSurfaces.liveActivities[0]).toMatchObject({ status: 'Çalışıyorsun', awayAt: null });
    }
    expect(counts()).toEqual({ starts: before.starts, updates: before.updates + 4, widget: before.widget + 4 });
    const afterTrips = counts();
    emitAppState('active', from);
    at(T0 + 20_000);
    await settle();
    expect(counts()).toEqual(afterTrips);

    // A real change (pause) is sent once to each.
    fireEvent.press(screen.getByTestId('timer-pause'));
    await settle();
    expect(mockSurfaces.liveUpdates).toBe(afterTrips.updates + 1);
    expect(mockSurfaces.widgetWrites).toBe(afterTrips.widget + 1);
    expect(mockSurfaces.liveActivities[0].pausedAt).not.toBeNull();
    emitAppState('active', from);
    await settle();
    expect(mockSurfaces.liveUpdates).toBe(afterTrips.updates + 1);
    expect(mockSurfaces.widgetWrites).toBe(afterTrips.widget + 1);
  });

  it('rule "Sor": a short trip out sends the away fields once and takes them back once, nothing more', async () => {
    kv.storeAwayRule('ask');
    const from = listenersFrom();
    renderRouter(APP_DIR, { initialUrl: '/' });
    start();
    await settle();
    const before = { updates: mockSurfaces.liveUpdates, widget: mockSurfaces.widgetWrites };

    emitAppState('background', from);
    await settle();
    expect(mockSurfaces.liveActivities[0]).toMatchObject({
      status: 'Uygulamadan çıktın · 10 sn sonra mola sayılır',
      awayAt: T0,
    });
    expect({ updates: mockSurfaces.liveUpdates, widget: mockSurfaces.widgetWrites }).toEqual({
      updates: before.updates + 1,
      widget: before.widget + 1,
    });

    // Back within the tolerance: the away fields are taken back (else the activity would still
    // freeze at its stale date).
    act(() => jest.setSystemTime(T0 + 3_000));
    emitAppState('active', from);
    await settle();
    expect(mockSurfaces.liveActivities[0]).toMatchObject({ status: 'Çalışıyorsun', awayAt: null });
    expect(storedActive()?.pendingAway).toBeNull();
    expect({ updates: mockSurfaces.liveUpdates, widget: mockSurfaces.widgetWrites }).toEqual({
      updates: before.updates + 2,
      widget: before.widget + 2,
    });

    // Nothing changed since: more looks at the foreground and clock ticks send nothing.
    emitAppState('active', from);
    at(T0 + 20_000);
    await settle();
    expect({ updates: mockSurfaces.liveUpdates, widget: mockSurfaces.widgetWrites }).toEqual({
      updates: before.updates + 2,
      widget: before.widget + 2,
    });
  });
});

describe('demo mode on the real storage', () => {
  it('a session timed on example data stays there; the real sessions and goal are the same after leaving', () => {
    const own = {
      id: 'own',
      subjectId: 'kimya',
      topicId: null,
      startedAt: T0 - 2 * HOUR,
      endedAt: T0 - HOUR,
      pauses: [],
      durationMs: HOUR,
      source: 'timer' as const,
    };
    saveSession(own, T0);
    kv.storeDailyGoal(60, '2026-10-07');
    const realKv = [...mainKv().entries()];

    expect(enterDemo(ADULT, T0)).toBe('ok');
    expect(allSessions().length).toBeGreaterThan(60);
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByTestId('subject-fizik'));
    start();
    at(T0 + 30 * MIN);
    finish();
    expect(screen.getByTestId('timer-saved').props.accessibilityLabel).toBe('Kaydedildi: 30 dk');
    expect(allSessions().some((s) => s.subjectId === 'fizik' && s.startedAt === T0)).toBe(true);
    expect(kv.loadDailyGoal()).toBe(150);

    exitDemo();
    expect(isDemo()).toBe(false);
    expect(allSessions()).toEqual([own]);
    expect(kv.loadDailyGoal()).toBe(60);
    expect(kv.loadActiveSession()).toBeNull();
    // The subject picked in demo mode was stored there, not here.
    expect(kv.loadLastSubject()).toBeNull();
    expect(Object.fromEntries(mainKv())).toMatchObject(Object.fromEntries(realKv));
    expect(mockKvFiles.has('etut-demo-kv')).toBe(false);
  });
});
