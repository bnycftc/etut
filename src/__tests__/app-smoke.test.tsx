/**
 * Smoke test of the real screens with expo-router's test renderer. Storage is replaced by
 * in-memory fakes (SQLite cannot run under Jest); everything else is the app code as shipped.
 */

import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import { renderRouter } from 'expo-router/testing-library';
import {
  AccessibilityInfo,
  Alert,
  Animated,
  AppState,
  type AppStateStatus,
  Dimensions,
  InputAccessoryView,
  Keyboard,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  Vibration,
} from 'react-native';

import { topicGroupsForSubject } from '../domain/curriculum';
import { UNDO_FINISH_MS } from '../domain/finish';
import { GroupsTeaser } from '../ui/groups-teaser';
import { useReducedMotion } from '../ui/motion';
import { subjectColor, subjectTint } from '../ui/subject-colors';
import { LIGHT } from '../ui/theme';

import type { TopicMark } from '../domain/exam-analysis';
import type { Profile } from '../domain/profile';
import type { ActiveSession, CompletedSession } from '../domain/timer';
import { type PlannedNotification, POMODORO_CHANGES_AHEAD } from '../domain/reminders';
import type { MockExamWithScores } from '../storage/mock-exams';
import type { TimerActivityProps, TodayWidgetProps } from '../system/surface-props';

const memory: {
  profile: Profile | null;
  active: ActiveSession | null;
  sessions: CompletedSession[];
  /** K-17 record; survives "delete all data" like the real separate store. */
  youngestBirthYear: number | null;
  dailyGoal: number | null;
  timerMode: 'stopwatch' | 'pomodoro';
  pomodoroConfig: { workMin: number; shortBreakMin: number; longBreakMin: number; longEvery: number };
  topicStatuses: Record<string, 'done' | 'review'>;
  /** `updated_at` of the marks, as setTopicStatus wrote it. */
  topicTimes: Record<string, number>;
  exams: MockExamWithScores[];
  /** Calls of saveMockExam (a double tap must not save twice). */
  saves: number;
  marks: Record<string, TopicMark[]>;
  examDates: Record<string, string>;
  netTargets: Record<string, number>;
  tipsSeen: boolean;
  /** Files handed to the share sheet (backup, CSV) and captured card images. */
  shared: { name: string; content: string }[];
  sharedImages: { uri: string; name: string }[];
  /** Text the fake document picker returns; `null` = the student cancels. */
  pickText: string | null;
  reminderPrefs: unknown;
  remindersConfirmed: boolean;
  liveActivityRecord: { sessionId: string; startedAt: number; dismissed?: boolean; retried?: boolean } | null;
  /**
   * Start as "Açık" and "Sor" (most tests here exercise those); the app's own defaults (off,
   * "Çalışmaya devam say") are `kv.ts`'s, tested in kv.test.ts and app-real-storage.test.tsx.
   */
  keepAwakeSetting: boolean;
  awayRule: 'ask' | 'count';
  replaceUndo: { createdAt: number; text: string } | null;
  lastBackupAt: number | null;
  backupNudgeDismissedAt: number | null;
  widgetTip: 'waiting' | 'due' | 'dismissed';
  /** Calls of `sessionsOverlapping` (how often the stored sessions are read). */
  sessionLoads: number;
  /** System surfaces (src/system adapters, replaced below). */
  permission: 'granted' | 'denied' | 'undetermined';
  grantOnRequest: boolean;
  permissionRequests: number;
  /** Older tests never await the permission check (no act() warnings): it stays pending. */
  answerPermission: boolean;
  planned: PlannedNotification[];
  liveActivities: TimerActivityProps[];
  /** `staleAt` handed to the last start/update of the Live Activity. */
  liveActivityStaleAt: number | null;
  widget: { at: number; props: TodayWidgetProps }[];
} = {
  profile: null,
  active: null,
  sessions: [],
  youngestBirthYear: null,
  dailyGoal: null,
  timerMode: 'stopwatch',
  pomodoroConfig: { workMin: 25, shortBreakMin: 5, longBreakMin: 15, longEvery: 4 },
  topicStatuses: {},
  topicTimes: {},
  exams: [],
  saves: 0,
  marks: {},
  examDates: {},
  netTargets: {},
  tipsSeen: true,
  shared: [],
  sharedImages: [],
  pickText: null,
  reminderPrefs: null,
  remindersConfirmed: false,
  liveActivityRecord: null,
  keepAwakeSetting: true,
  awayRule: 'ask',
  replaceUndo: null,
  lastBackupAt: null,
  backupNudgeDismissedAt: null,
  widgetTip: 'waiting',
  sessionLoads: 0,
  permission: 'undetermined',
  grantOnRequest: true,
  permissionRequests: 0,
  answerPermission: false,
  planned: [],
  liveActivities: [],
  liveActivityStaleAt: null,
  widget: [],
};

/** Tags currently holding the screen on (expo-keep-awake, replaced below). */
const mockKeepAwake = new Set<string>();
// Most tests press Bitir right after Başla, as no finger can: the double-tap guard is off for them.
const mockSettling = { on: false };
jest.mock('../ui/use-settling', () => {
  const actual = jest.requireActual('../ui/use-settling') as typeof import('../ui/use-settling');
  return {
    useSettling: (state: string | boolean) => {
      const settling = actual.useSettling(state);
      return mockSettling.on && settling;
    },
  };
});

jest.mock('expo-keep-awake', () => ({
  activateKeepAwakeAsync: async (tag: string) => {
    mockKeepAwake.add(tag);
  },
  deactivateKeepAwake: async (tag: string) => {
    mockKeepAwake.delete(tag);
  },
}));

/** Notification taps: one that launched the app (handed over on subscribing), and the listener. */
const mockTaps: { launchUrl: string | null; listener: ((url: string) => void) | null } = {
  launchUrl: null,
  listener: null,
};
jest.mock('../system/notifications', () => ({
  notifications: {
    supported: true,
    getPermission: () => (memory.answerPermission ? Promise.resolve(memory.permission) : new Promise(() => {})),
    requestPermission: async () => {
      memory.permissionRequests += 1;
      if (memory.permission === 'undetermined') memory.permission = memory.grantOnRequest ? 'granted' : 'denied';
      return memory.permission;
    },
    sync: async (planned: PlannedNotification[]) => {
      memory.planned = memory.permission === 'granted' ? planned : [];
    },
    cancelAll: async () => {
      memory.planned = [];
    },
    onOpen: (listener: (url: string) => void) => {
      mockTaps.listener = listener;
      if (mockTaps.launchUrl !== null) listener(mockTaps.launchUrl);
      return () => {
        mockTaps.listener = null;
      };
    },
  },
}));

jest.mock('../system/live-activity', () => ({
  liveActivity: {
    supported: true,
    count: () => memory.liveActivities.length,
    start: (props: TimerActivityProps, staleAt: number | null) => {
      memory.liveActivities = [...memory.liveActivities, props];
      memory.liveActivityStaleAt = staleAt;
      return true;
    },
    update: async (props: TimerActivityProps, staleAt: number | null) => {
      memory.liveActivities = memory.liveActivities.map(() => props);
      memory.liveActivityStaleAt = staleAt;
    },
    endAll: async () => {
      memory.liveActivities = [];
    },
  },
}));

jest.mock('../system/home-widget', () => ({
  homeWidget: {
    supported: true,
    setTimeline: (entries: { at: number; props: TodayWidgetProps }[]) => {
      memory.widget = entries;
    },
  },
}));

/** App Store rating dialog (X-7): calls of the StoreKit adapter and the stored "last asked" time. */
const mockReview = { askedAt: null as number | null, requests: 0 };
jest.mock('../system/store-review', () => ({
  storeReview: {
    isAvailable: async () => true,
    request: async () => {
      mockReview.requests += 1;
    },
  },
}));
jest.mock('../storage/review-kv', () => ({
  loadReviewAskedAt: () => mockReview.askedAt,
  storeReviewAskedAt: (ms: number) => {
    mockReview.askedAt = ms;
  },
}));

/** The week whose "Geçen haftan" card was closed. */
const mockClosedWeek = { value: null as string | null };
jest.mock('../storage/last-week-kv', () => ({
  loadClosedWeek: () => mockClosedWeek.value,
  storeClosedWeek: (weekStart: string) => {
    mockClosedWeek.value = weekStart;
  },
}));

jest.mock('../storage/kv', () => ({
  loadReminderPrefs: () => jest.requireActual('../domain/reminders').normalizeReminderPrefs(memory.reminderPrefs),
  storeReminderPrefs: (p: unknown) => {
    memory.reminderPrefs = p;
  },
  loadRemindersConfirmed: () => memory.remindersConfirmed,
  storeRemindersConfirmed: () => {
    memory.remindersConfirmed = true;
  },
  loadLiveActivityRecord: () => memory.liveActivityRecord,
  storeLiveActivityRecord: (r: typeof memory.liveActivityRecord) => {
    memory.liveActivityRecord = r;
  },
  loadProfile: () => memory.profile,
  storeProfile: (p: Profile) => {
    memory.profile = p;
  },
  loadActiveSession: () => memory.active,
  storeActiveSession: (s: ActiveSession | null) => {
    memory.active = s;
  },
  loadLastSubject: () => null,
  storeLastSubject: () => {},
  loadDailyGoal: () => memory.dailyGoal,
  // No history: the goal covers every day (the history itself runs in app-real-storage.test.tsx).
  loadDailyGoalHistory: () => [],
  storeDailyGoal: (m: number | null) => {
    memory.dailyGoal = m;
  },
  loadPomodoroConfig: () => memory.pomodoroConfig,
  storePomodoroConfig: (c: typeof memory.pomodoroConfig) => {
    memory.pomodoroConfig = c;
  },
  loadTimerMode: () => memory.timerMode,
  storeTimerMode: (m: 'stopwatch' | 'pomodoro') => {
    memory.timerMode = m;
  },
  loadCustomExamDate: (t: string) => memory.examDates[t] ?? null,
  storeCustomExamDate: (t: string, day: string | null) => {
    if (day === null) delete memory.examDates[t];
    else memory.examDates[t] = day;
  },
  loadNetTargets: () => memory.netTargets,
  storeNetTarget: (key: string, value: number | null) => {
    if (value === null) delete memory.netTargets[key];
    else memory.netTargets[key] = value;
  },
  storeNetTargets: (targets: Record<string, number>) => {
    memory.netTargets = { ...targets };
  },
  loadStoredPomodoroConfig: () => memory.pomodoroConfig,
  loadStoredTimerMode: () => memory.timerMode,
  restoreTimerSettings: () => {},
  clearLastSubject: () => {},
  loadTipsSeen: () => memory.tipsSeen,
  storeTipsSeen: () => {
    memory.tipsSeen = true;
  },
  clearTipsSeen: () => {
    memory.tipsSeen = false;
  },
  loadLastBackupAt: () => memory.lastBackupAt,
  storeLastBackupAt: (ms: number) => {
    memory.lastBackupAt = ms;
  },
  loadBackupNudgeDismissedAt: () => memory.backupNudgeDismissedAt,
  storeBackupNudgeDismissedAt: (ms: number) => {
    memory.backupNudgeDismissedAt = ms;
  },
  loadWidgetTip: () => memory.widgetTip,
  storeWidgetTip: (state: typeof memory.widgetTip) => {
    memory.widgetTip = state;
  },
  loadKeepAwake: () => memory.keepAwakeSetting,
  storeKeepAwake: (on: boolean) => {
    memory.keepAwakeSetting = on;
  },
  loadAwayRule: () => memory.awayRule,
  storeAwayRule: (rule: 'ask' | 'count') => {
    memory.awayRule = rule;
  },
  loadReplaceUndo: () => memory.replaceUndo,
  storeReplaceUndo: (undo: typeof memory.replaceUndo) => {
    memory.replaceUndo = undo;
  },
  wipeKeyValueStore: () => {
    memory.replaceUndo = null;
    memory.lastBackupAt = null;
    memory.backupNudgeDismissedAt = null;
    memory.widgetTip = 'waiting';
    memory.keepAwakeSetting = true;
    memory.awayRule = 'ask';
    memory.profile = null;
    memory.active = null;
    memory.dailyGoal = null;
    memory.examDates = {};
    memory.netTargets = {};
    memory.tipsSeen = false;
    memory.reminderPrefs = null;
    memory.remindersConfirmed = false;
    memory.liveActivityRecord = null;
  },
}));

// The real SQL of storage/backup.ts runs in storage/__tests__/backup-storage.test.ts.
jest.mock('../storage/backup', () => ({
  readBackupData: () => ({
    sessions: memory.sessions,
    exams: memory.exams.map((e) => ({ ...e, marks: memory.marks[e.id] ?? [] })),
    topicProgress: Object.entries(memory.topicStatuses).map(([topicId, status]) => ({
      topicId,
      status,
      updatedAt: 1,
    })),
    settings: {
      dailyGoalMinutes: memory.dailyGoal,
      pomodoro: null,
      timerMode: null,
      examDates: memory.examDates,
      netTargets: memory.netTargets,
      lastSubject: null,
    },
  }),
  writeBackupData: (data: {
    sessions: CompletedSession[];
    exams: (MockExamWithScores & { marks: TopicMark[] })[];
    topicProgress: { topicId: string; status: 'done' | 'review' }[];
    settings: { dailyGoalMinutes: number | null; netTargets: Record<string, number>; availability?: object };
  }) => {
    memory.sessions = [...data.sessions];
    // Like the real write: the total net is recomputed from the scores.
    const { totalNet } = jest.requireActual('../domain/net');
    memory.exams = data.exams.map(({ marks, ...e }) => ({ ...e, totalNet: totalNet(e.scores, e.kind) }));
    memory.marks = Object.fromEntries(data.exams.map((e) => [e.id, e.marks]));
    memory.topicStatuses = Object.fromEntries(data.topicProgress.map((t) => [t.topicId, t.status]));
    memory.dailyGoal = data.settings.dailyGoalMinutes;
    memory.netTargets = data.settings.netTargets;
    // Without it the example plan is empty on Sundays (the default availability keeps them off).
    const { availability } = data.settings;
    if (availability !== undefined) mockKvRows.set('etut.studyAvailability.v1', JSON.stringify(availability));
  },
}));

jest.mock('../storage/file-io', () => ({
  shareTextFile: async (name: string, content: string) => {
    memory.shared.push({ name, content });
    return 'shared';
  },
  shareImage: async (uri: string, name: string) => {
    memory.sharedImages.push({ uri, name });
    return 'shared';
  },
  pickTextFile: async () =>
    memory.pickText === null ? { kind: 'canceled' } : { kind: 'picked', text: memory.pickText },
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

jest.mock('../storage/age-guard', () => ({
  loadYoungestDeclaredBirthYear: () => memory.youngestBirthYear,
  storeYoungestDeclaredBirthYear: (y: number | null) => {
    memory.youngestBirthYear = y;
  },
}));

jest.mock('../storage/sessions', () => ({
  saveSession: (s: CompletedSession) => {
    memory.sessions = [...memory.sessions.filter((x) => x.id !== s.id), s];
  },
  sessionsOverlapping: (from: number, to: number) => {
    memory.sessionLoads += 1;
    return memory.sessions.filter((s) => s.endedAt > from && s.startedAt < to);
  },
  allSessions: () => memory.sessions,
  firstSessionStartedAt: () =>
    memory.sessions.length === 0 ? null : Math.min(...memory.sessions.map((s) => s.startedAt)),
  recentManualSessions: (limit: number) => {
    const manual = memory.sessions.filter((s) => s.source === 'manual').reverse();
    return limit < 0 ? manual : manual.slice(0, limit);
  },
  deleteManualSession: (id: string) => {
    memory.sessions = memory.sessions.filter((s) => !(s.id === id && s.source === 'manual'));
  },
  deleteSessionForUndo: (id: string) => {
    memory.sessions = memory.sessions.filter((s) => !(s.id === id && s.source === 'timer'));
  },
  deleteTimerSession: (id: string) => {
    memory.sessions = memory.sessions.filter((s) => !(s.id === id && s.source === 'timer'));
  },
  topicTotals: () => {
    const out: Record<string, number> = {};
    for (const s of memory.sessions) {
      if (s.topicId) out[s.topicId] = (out[s.topicId] ?? 0) + s.durationMs;
    }
    return out;
  },
  topicStudySince: (since: Record<string, number>) => {
    const out: Record<string, number> = {};
    for (const [topicId, from] of Object.entries(since)) {
      out[topicId] = memory.sessions
        .filter((s) => s.topicId === topicId && s.startedAt >= from)
        .reduce((sum, s) => sum + s.durationMs, 0);
    }
    return out;
  },
}));

jest.mock('../storage/topics', () => ({
  loadTopicStatuses: () => memory.topicStatuses,
  loadTopicMarks: () =>
    Object.fromEntries(
      Object.entries(memory.topicStatuses).map(([id, status]) => [id, { status, updatedAt: memory.topicTimes[id] ?? 0 }]),
    ),
  loadTopicMark: (id: string) => {
    const status = memory.topicStatuses[id];
    return status === undefined ? null : { status, updatedAt: memory.topicTimes[id] ?? 0 };
  },
  setTopicStatus: (id: string, status: 'done' | 'review' | null, now: number) => {
    const next = { ...memory.topicStatuses };
    if (status === null) delete next[id];
    else next[id] = status;
    memory.topicStatuses = next;
    memory.topicTimes = { ...memory.topicTimes, [id]: now };
  },
  setTopicStatuses: (ids: readonly string[], status: 'done' | 'review' | null, now: number) => {
    const { setTopicStatus } = jest.requireMock<typeof import('../storage/topics')>('../storage/topics');
    for (const id of ids) setTopicStatus(id, status, now);
  },
}));

jest.mock('../storage/mock-exams', () => ({
  listMockExams: () => memory.exams,
  listExamsNeedingAnalysis: () =>
    memory.exams.filter(
      (e) => e.analysisDoneAt === null && e.scores.some((s) => s.questions - s.correct > 0),
    ),
  getMockExam: (id: string) => memory.exams.find((e) => e.id === id) ?? null,
  // Same rules as the real SQL (storage/__tests__/mock-exams.test.ts): one row per id, newest first.
  saveMockExam: (exam: Omit<MockExamWithScores, 'totalNet' | 'analysisDoneAt' | 'scores'>, scores: MockExamWithScores['scores']) => {
    memory.saves += 1;
    if (memory.exams.some((e) => e.id === exam.id)) return;
    const { totalNet } = jest.requireActual('../domain/net');
    const { examNeedsAnalysis } = jest.requireActual('../domain/exam-analysis');
    memory.exams = [
      { ...exam, scores, totalNet: totalNet(scores, exam.kind), analysisDoneAt: examNeedsAnalysis(scores) ? null : exam.createdAt },
      ...memory.exams,
    ];
  },
  updateMockExam: (
    id: string,
    changes: Pick<MockExamWithScores, 'kind' | 'scope' | 'bransSectionId' | 'takenOn'>,
    scores: MockExamWithScores['scores'],
    now: number,
  ) => {
    const before = memory.exams.find((e) => e.id === id);
    if (!before) return false;
    const { totalNet } = jest.requireActual('../domain/net');
    const { analysisAfterEdit } = jest.requireActual('../domain/exam-analysis');
    const after = analysisAfterEdit({ ...before, marks: memory.marks[id] ?? [] }, changes.kind, scores, now);
    memory.marks[id] = after.marks;
    memory.exams = memory.exams.map((e) =>
      e.id === id
        ? { ...e, ...changes, scores, totalNet: totalNet(scores, changes.kind), analysisDoneAt: after.analysisDoneAt }
        : e,
    );
    return true;
  },
  deleteMockExam: (id: string) => {
    memory.exams = memory.exams.filter((e) => e.id !== id);
  },
  getExamMarks: (id: string) => memory.marks[id] ?? [],
  // With the exam's day and entry time, as the real JOIN (a mark of an exam not in memory.exams counts as 1 Oct).
  listAllMarks: () =>
    Object.entries(memory.marks).flatMap(([examId, marks]) => {
      const exam = memory.exams.find((e) => e.id === examId);
      return marks.map((m) => ({ ...m, examId, takenOn: exam?.takenOn ?? '2026-10-01', createdAt: exam?.createdAt ?? 0 }));
    }),
  saveExamAnalysis: (id: string, marks: TopicMark[], now: number) => {
    memory.marks[id] = marks.filter((m) => m.wrong + m.blank > 0);
    memory.exams = memory.exams.map((e) => (e.id === id ? { ...e, analysisDoneAt: now } : e));
  },
  sectionNetHistory: (kind: string, sectionId: string) =>
    memory.exams
      .filter((e) => e.kind === kind)
      .flatMap((e) =>
        e.scores
          .filter((s) => s.sectionId === sectionId)
          .map((s) => ({
            examId: e.id,
            takenOn: e.takenOn,
            scope: e.scope,
            net: jest.requireActual('../domain/net').net(s.correct, s.wrong, e.kind),
          })),
      ),
}));

jest.mock('../storage/db', () => ({
  newId: () => 'test-id',
  getDb: () => {
    throw new Error('no SQLite in tests');
  },
  wipeDatabase: () => {
    memory.sessions = [];
  },
}));
/** The real store behind the "delete all" pending flag (storage/wipe.ts). */
jest.mock('expo-sqlite/kv-store', () => {
  const rows = new Map<string, string>();
  return {
    __esModule: true,
    default: {
      getItemSync: (key: string) => rows.get(key) ?? null,
      setItemSync: (key: string, value: string) => {
        rows.set(key, value);
      },
      removeItemSync: (key: string) => rows.delete(key),
    },
  };
});
/** `kvStore()` rows (the study plan's availability). */
const mockKvRows = new Map<string, string>();
jest.mock('../storage/kv-store', () => ({
  isDemo: () => false,
  // Study plan availability (and anything else on `kvStore()`): an in-memory key-value store.
  kvStore: () => ({
    getItemSync: (key: string) => mockKvRows.get(key) ?? null,
    setItemSync: (key: string, value: string) => {
      mockKvRows.set(key, value);
    },
    removeItemSync: (key: string) => {
      mockKvRows.delete(key);
    },
    clearSync: () => mockKvRows.clear(),
  }),
}));
/**
 * Demo mode (storage/demo.ts) on the in-memory store: entering keeps the student's own data aside
 * and writes the real example data (domain/demo-data.ts) in its place; leaving puts it back.
 */
const mockDemo: { saved: Record<string, unknown> | null; fails: boolean } = { saved: null, fails: false };
jest.mock('../storage/demo', () => ({
  isDemo: () => mockDemo.saved !== null,
  enterDemo: (profile: Profile, now: number) => {
    if (mockDemo.saved === null && memory.active !== null) return 'timer_running';
    if (mockDemo.fails) throw new Error('disk full');
    if (mockDemo.saved === null) {
      const { sessions, exams, marks, topicStatuses, dailyGoal, netTargets, examDates, active } = memory;
      mockDemo.saved = { sessions, exams, marks, topicStatuses, dailyGoal, netTargets, examDates, active };
    }
    const { buildDemoData } = jest.requireActual('../domain/demo-data');
    jest.requireMock('../storage/backup').writeBackupData(buildDemoData(profile, now));
    memory.active = null;
    return 'ok';
  },
  exitDemo: () => {
    if (mockDemo.saved === null) return;
    Object.assign(memory, mockDemo.saved);
    mockDemo.saved = null;
  },
}));
beforeEach(() => {
  mockDemo.saved = null;
  mockDemo.fails = false;
});

const APP_DIR = './app';

/**
 * Onboarding (four steps): the exam (and YKS area), past the countdown and the daily goal, then
 * the birth year (`null`: none picked yet) on the last step, where Başla and "Örnek verilerle gez" are.
 */
function onboardTo(exam: string, birthYear: number | null, area?: string) {
  fireEvent.press(screen.getByText(exam));
  if (area !== undefined) fireEvent.press(screen.getByTestId(`yks-area-${area}`));
  for (let i = 0; i < 3; i++) fireEvent.press(screen.getByTestId('onboarding-next'));
  if (birthYear !== null) fireEvent.press(screen.getByText(String(birthYear)));
}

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

beforeEach(() => {
  mockKvRows.clear();
  mockClosedWeek.value = null;
  mockSettling.on = false;
  memory.profile = null;
  memory.active = null;
  memory.sessions = [];
  memory.youngestBirthYear = null;
  memory.dailyGoal = null;
  memory.timerMode = 'stopwatch';
  memory.pomodoroConfig = { workMin: 25, shortBreakMin: 5, longBreakMin: 15, longEvery: 4 };
  memory.topicStatuses = {};
  memory.topicTimes = {};
  memory.exams = [];
  memory.saves = 0;
  memory.marks = {};
  memory.examDates = {};
  memory.netTargets = {};
  memory.tipsSeen = true;
  memory.shared = [];
  memory.sharedImages = [];
  memory.pickText = null;
  memory.reminderPrefs = null;
  memory.remindersConfirmed = false;
  memory.liveActivityRecord = null;
  memory.keepAwakeSetting = true;
  memory.awayRule = 'ask';
  memory.replaceUndo = null;
  memory.lastBackupAt = null;
  memory.backupNudgeDismissedAt = null;
  memory.widgetTip = 'waiting';
  mockKeepAwake.clear();
  memory.sessionLoads = 0;
  memory.permission = 'undetermined';
  memory.grantOnRequest = true;
  memory.permissionRequests = 0;
  memory.answerPermission = false;
  memory.planned = [];
  memory.liveActivities = [];
  memory.liveActivityStaleAt = null;
  memory.widget = [];
});

it('first launch shows onboarding with no birth year pre-selected', () => {
  renderRouter(APP_DIR, { initialUrl: '/' });
  expect(screen.getByText('Hazırlandığın sınav')).toBeTruthy();
  expect(screen.getByTestId('onboarding-step').props.children).toBe('Adım 1/4');
  onboardTo('YKS', null, 'sayisal');
  expect(screen.getByText('Doğum yılın')).toBeTruthy();
  const start = screen.getByRole('button', { name: 'Başla' });
  expect(start.props.accessibilityState?.disabled ?? start.props['aria-disabled']).toBeTruthy();
});

it('completing onboarding opens the timer; an under-15 profile has no groups tab', () => {
  const year = new Date().getUTCFullYear() - 12;
  renderRouter(APP_DIR, { initialUrl: '/' });
  onboardTo('LGS', year);
  fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
  expect(memory.profile?.soloOnly).toBe(true);
  // The daily goal was skipped (nothing is pre-selected).
  expect(memory.dailyGoal).toBeNull();
  expect(screen.getByText('Ders seç')).toBeTruthy();
  expect(screen.queryByText('Gruplar')).toBeNull();
  // Native tabs: the groups tab item (an `RNSTabsScreenIOS` in tests) is hidden, if there at all (K-16).
  const groupsTab = screen.root.findAll((n) => String(n.type) === 'RNSTabsScreenIOS' && n.props.tabBarItemTestID === 'tab-groups');
  expect(groupsTab.filter((n) => n.props.hidden !== true)).toEqual([]);
});

it('onboarding: a daily goal can be picked (optional) and Başla says what is missing', () => {
  const year = new Date().getUTCFullYear() - 20;
  renderRouter(APP_DIR, { initialUrl: '/' });
  const next = () => screen.getByTestId('onboarding-next');
  expect(screen.getByTestId('onboarding-missing').props.children).toBe('Başlamak için sınavını seç.');
  expect(next().props.accessibilityState.disabled).toBe(true);
  fireEvent.press(screen.getByText('YKS'));
  expect(screen.getByTestId('onboarding-missing').props.children).toBe('Başlamak için alanını seç.');
  fireEvent.press(screen.getByTestId('yks-area-sayisal'));
  expect(screen.queryByTestId('onboarding-missing')).toBeNull();
  fireEvent.press(next());
  // Step 2: the countdown to the exam.
  expect(screen.getByTestId('onboarding-step').props.children).toBe('Adım 2/4');
  expect(screen.getByTestId('onboarding-countdown').props.children).toMatch(/^YKS’ye \d+ gün$/);
  fireEvent.press(next());
  // Step 3: tapping the chosen goal again clears it.
  fireEvent.press(screen.getByTestId('onboarding-goal-120'));
  fireEvent.press(screen.getByTestId('onboarding-goal-120'));
  fireEvent.press(screen.getByTestId('onboarding-goal-240'));
  fireEvent.press(next());
  // Step 4: the birth year; Başla says what is missing until it is picked.
  expect(screen.getByTestId('onboarding-missing').props.children).toBe('Başlamak için önce doğduğun yılı seç.');
  // Back and forth keeps the answers.
  fireEvent.press(screen.getByTestId('onboarding-back'));
  expect(screen.getByTestId('onboarding-goal-240').props.accessibilityState).toMatchObject({ selected: true });
  fireEvent.press(next());
  fireEvent.press(screen.getByText(String(year)));
  expect(screen.queryByTestId('onboarding-missing')).toBeNull();
  fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
  expect(memory.dailyGoal).toBe(240);
  expect(screen.getByTestId('goal-progress').props.children).toBe('Hedef 4 sa · %0');
});

describe('double tap on Başla / Bitir', () => {
  beforeEach(() => {
    memory.profile = ADULT_SAYISAL;
    mockSettling.on = true;
    jest.useFakeTimers();
    jest.setSystemTime(Date.parse('2026-10-07T09:00:00Z'));
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('touches right after a start or an end do nothing; then "Geri al" works', () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByTestId('timer-start'));
    fireEvent.press(screen.getByTestId('timer-finish'));
    expect(memory.active).not.toBeNull();
    act(() => jest.advanceTimersByTime(60_000));
    fireEvent.press(screen.getByTestId('timer-finish'));
    expect(memory.active).toBeNull();
    const id = memory.sessions[0].id;
    fireEvent.press(screen.getByTestId('timer-start'));
    fireEvent.press(screen.getByTestId('finish-undo'));
    expect(memory.active).toBeNull();
    expect(memory.sessions.map((s) => s.id)).toEqual([id]);
    act(() => jest.advanceTimersByTime(400));
    fireEvent.press(screen.getByTestId('finish-undo'));
    expect(memory.active).not.toBeNull();
    expect(memory.sessions).toHaveLength(0);
  });
});

describe('the moment after Bitir', () => {
  /** Jumps the clock and lets the 1 s render interval fire once. */
  function jump(ms: number) {
    act(() => {
      jest.setSystemTime(Date.now() + ms);
      jest.advanceTimersByTime(1000);
    });
  }

  /** The texts in the hero number size (40 pt) on the timer screen. */
  const displayTexts = () =>
    screen.root
      .findAll((n) => typeof n.type === 'string' && StyleSheet.flatten(n.props.style)?.fontSize === 40)
      .map((n) => n.props.children);
  /** The muted line of the summary, part by part. */
  const todayLine = () =>
    screen
      .getByTestId('finish-today')
      .findAll((n) => typeof n.type === 'string' && typeof n.props.children === 'string')
      .map((n) => n.props.children);
  /** The colour of the goal ring's first arc (the ring is hidden from screen readers). */
  const ringColour = () =>
    StyleSheet.flatten(screen.getByTestId('goal-ring-progress-right', { includeHiddenElements: true }).props.style)
      .borderBottomColor;

  beforeEach(() => {
    memory.profile = ADULT_SAYISAL;
    jest.useFakeTimers();
    jest.setSystemTime(Date.parse('2026-10-07T09:00:00Z')); // 12:00 Istanbul
    jest.mocked(Haptics.notificationAsync).mockClear();
  });

  it('shows time, subject and the goal step, with a success haptic and a VoiceOver announcement', () => {
    memory.dailyGoal = 60;
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByText('Fizik'));
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    jump(30 * 60_000);
    fireEvent.press(screen.getByRole('button', { name: 'Bitir' }));
    expect(screen.getByTestId('timer-saved').props.accessibilityLabel).toBe('Kaydedildi: 30 dk');
    // The saved time is the hero: "Kaydedildi" small above "30 dk" in the display size; VoiceOver
    // reads the two as one ("Kaydedildi: 30 dk").
    const saved = screen.getByTestId('timer-saved');
    expect(saved.props.accessible).toBe(true);
    const savedTexts = saved.findAll((n) => typeof n.type === 'string' && typeof n.props.children === 'string');
    expect(savedTexts.map((n) => n.props.children)).toEqual(['Kaydedildi', '30 dk']);
    expect(StyleSheet.flatten(savedTexts[1].props.style)).toMatchObject({ fontSize: 40, fontWeight: '800' });
    expect(screen.getByTestId('finish-detail').props.children).toBe('Fizik çalıştın\u00a0· Hedef: %0 → %50');
    expect(screen.queryByTestId('finish-goal-reached')).toBeNull();
    // One hero number and one ring on the card: today's total steps down to the muted line, the
    // ring shows the day's share of the goal (and still opens the goal sheet).
    expect(displayTexts()).toEqual(['30 dk']);
    expect(screen.getByTestId('today-total').props.children).toBe('30 dk');
    expect(StyleSheet.flatten(screen.getByTestId('today-total').props.style)).toMatchObject({ fontSize: 15 });
    expect(todayLine()).toEqual(['Bugün', '30 dk', '·', 'hedef 1 sa']);
    expect(screen.getAllByTestId('goal-ring')).toHaveLength(1);
    expect(screen.getByTestId('goal-ring').props.accessibilityValue).toEqual({ text: '%50' });
    expect(screen.queryByTestId('goal-edit')).toBeNull();
    expect(Haptics.notificationAsync).toHaveBeenCalledWith('success');
    expect(announce).toHaveBeenCalledWith('Kaydedildi: 30 dk. Bugün toplam 30 dk.');
    // The core loop is right there again: the subject stays picked, one tap starts.
    expect(screen.getByTestId('timer-start')).toBeTruthy();
    announce.mockRestore();
  });

  // The jest preset reports fontScale 2 (accessibility sizes: Geri al stacks under Kaydedildi).
  it.each([1, 2])(
    'text size %d: Bitir scrolls back to the summary at the top, so Kaydedildi and Geri al are in view (V-01)',
    (fontScale) => {
      const dimensions = jest
        .spyOn(Dimensions, 'get')
        .mockReturnValue({ width: 393, height: 852, scale: 3, fontScale });
      const scrollTo = jest.mocked(ScrollView.prototype.scrollTo);
      try {
        memory.dailyGoal = 30;
        renderRouter(APP_DIR, { initialUrl: '/' });
        fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
        jump(31 * 60_000);
        scrollTo.mockClear();
        fireEvent.press(screen.getByRole('button', { name: 'Bitir' }));
        expect(screen.getByTestId('finish-undo')).toBeTruthy();
        expect(screen.getByTestId('finish-goal-reached')).toBeTruthy();
        expect(scrollTo).toHaveBeenCalledTimes(1);
        // iOS: the top is minus the transparent large-title bar's height (44 pt in the test renderer,
        // no safe area), not 0, which would leave the summary's first lines under the bar.
        expect(scrollTo).toHaveBeenCalledWith({ y: -44, animated: true });
        // The timer screen's own scroll view (the summary sits at the top of its first card).
        const scrolled = scrollTo.mock.contexts[0] as { props: { testID?: string } };
        expect(scrolled.props.testID).toBe('timer-screen');
        // Başla clears the summary; nothing scrolls.
        fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
        expect(scrollTo).toHaveBeenCalledTimes(1);
      } finally {
        dimensions.mockRestore();
      }
    },
  );

  /** Lets the system answer "Reduce Motion?" the way a view mounted at launch hears it (`useReducedMotion`). */
  async function systemReducesMotion(value: boolean) {
    jest.mocked(AccessibilityInfo.isReduceMotionEnabled).mockResolvedValue(value);
    function Probe() {
      return <Text testID="probe">{String(useReducedMotion())}</Text>;
    }
    // The answer arrives with real timers (as in ring.test.tsx); the test's fake clock is put back.
    const now = Date.now();
    jest.useRealTimers();
    const probe = render(<Probe />);
    await act(async () => {});
    expect(screen.getByTestId('probe').props.children).toBe(String(value));
    probe.unmount();
    jest.useFakeTimers();
    jest.setSystemTime(now);
  }

  it('with Reduce Motion the jump back to the summary is not animated', async () => {
    await systemReducesMotion(true);
    const scrollTo = jest.mocked(ScrollView.prototype.scrollTo);
    try {
      renderRouter(APP_DIR, { initialUrl: '/' });
      await act(async () => {});
      fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
      jump(2 * 60_000);
      scrollTo.mockClear();
      fireEvent.press(screen.getByRole('button', { name: 'Bitir' }));
      expect(scrollTo).toHaveBeenCalledWith({ y: -44, animated: false });
    } finally {
      screen.unmount();
      await systemReducesMotion(false);
    }
  });

  it('a session that reaches the goal says so, once and without streak talk; the card ring fills to 100 %', () => {
    memory.dailyGoal = 30;
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
    const timing = jest.spyOn(Animated, 'timing');
    // Navigation animates too; the goal ring is the one 600 ms fill to 1.
    const ringFills = () => timing.mock.calls.filter(([, config]) => config.toValue === 1 && config.duration === 600);
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    jump(31 * 60_000);
    fireEvent.press(screen.getByRole('button', { name: 'Bitir' }));
    expect(screen.getByTestId('finish-goal-reached').props.children).toBe('Bugünkü hedef tamam');
    expect(StyleSheet.flatten(screen.getByTestId('finish-goal-reached').props.style)).toMatchObject({
      fontSize: 20,
      fontWeight: '700',
    });
    // The streak stays a number on the card; the summary has no streak sentence and no praise.
    expect(within(screen.getByTestId('finish-summary')).queryByText(/[Ss]eri|tebrik/)).toBeNull();
    expect(ringFills()).toHaveLength(1);
    expect(announce).toHaveBeenCalledWith('Kaydedildi: 31 dk. Bugün toplam 31 dk. Bugünkü hedef tamam.');
    // It is the card's own ring (no second one in the summary): full, in the success colour, with
    // the seal; the saved time stays the one big number.
    expect(screen.getAllByTestId('goal-ring')).toHaveLength(1);
    expect(screen.getByTestId('goal-ring').props.accessibilityValue).toEqual({ text: '%100' });
    expect(screen.UNSAFE_getByProps({ name: 'checkmark.seal.fill' })).toBeTruthy(); // exactly one
    expect(ringColour()).toBe(LIGHT.success);
    expect(displayTexts()).toEqual(['31 dk']);
    expect(todayLine()).toEqual(['Bugün', '31 dk', '·', 'hedef 30 dk']);
    // Başla: the summary goes, today's total is the card's big number again with the goal line.
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    expect(screen.queryByTestId('finish-summary')).toBeNull();
    expect(displayTexts()).toEqual([screen.getByTestId('today-total').props.children]);
    expect(screen.getByTestId('goal-edit')).toBeTruthy();
    // The next session of the day does not celebrate again: no fill, no seal.
    jump(5 * 60_000);
    fireEvent.press(screen.getByRole('button', { name: 'Bitir' }));
    expect(screen.queryByTestId('finish-goal-reached')).toBeNull();
    expect(ringFills()).toHaveLength(1);
    expect(screen.UNSAFE_queryAllByProps({ name: 'checkmark.seal.fill' })).toHaveLength(0);
    timing.mockRestore();
    announce.mockRestore();
  });

  it('the saved tick bounces once it is on screen; "Geri al" is the tonal red step back', () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    jump(2 * 60_000);
    fireEvent.press(screen.getByRole('button', { name: 'Bitir' }));
    const tick = () => screen.UNSAFE_getByProps({ name: 'checkmark.circle.fill' });
    expect(tick().props.animationSpec).toBeUndefined();
    fireEvent(tick(), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 28, height: 28 } } });
    expect(tick().props.animationSpec).toEqual({ effect: { type: 'bounce' } });
    expect(StyleSheet.flatten(screen.getByTestId('finish-undo').props.style).backgroundColor).toBe(LIGHT.dangerSoft);
  });

  it('a short session: no "Hedef: %0 → %0", and "1 dakikadan az" on the summary, today and Geçmiş (V-13, V-11)', () => {
    memory.dailyGoal = 240;
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByText('Fizik'));
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    jump(40_000);
    fireEvent.press(screen.getByRole('button', { name: 'Bitir' }));
    expect(screen.getByTestId('timer-saved').props.accessibilityLabel).toBe('Kaydedildi: 1 dakikadan az');
    // The 40 pt figure is the short form: the words took three lines beside the ring (IOS-05).
    expect(within(screen.getByTestId('timer-saved')).getByText('<1 dk')).toBeTruthy();
    // 40 s of a 4-hour goal moves nothing visible: the step line is left out.
    expect(screen.getByTestId('finish-detail').props.children).toBe('Fizik çalıştın');
    expect(screen.getByTestId('today-total').props.children).toBe('1 dakikadan az');
    act(() => router.push('/gecmis'));
    // The day and its subject line say the same as the summary, never "0 dk".
    expect(screen.getAllByText('1 dakikadan az').length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText('0 dk')).toBeNull();
  });

  it('the goal step stays when the whole percent moves', () => {
    memory.dailyGoal = 240;
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByText('Fizik'));
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    jump(5 * 60_000);
    fireEvent.press(screen.getByRole('button', { name: 'Bitir' }));
    expect(screen.getByTestId('finish-detail').props.children).toBe('Fizik çalıştın\u00a0· Hedef: %0 → %2');
  });

  it('"Geri al" right after an accidental Bitir brings the session back and removes the record', () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByText('Fizik'));
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    jump(2 * 60_000);
    fireEvent.press(screen.getByRole('button', { name: 'Bitir' }));
    expect(memory.sessions).toHaveLength(1);
    fireEvent.press(screen.getByTestId('finish-undo'));
    expect(memory.sessions).toHaveLength(0);
    expect(memory.active?.subjectId).toBe('fizik');
    expect(screen.getByTestId('timer-status').props.children).toBe('Çalışıyorsun');
    expect(screen.queryByTestId('timer-saved')).toBeNull();
    // Finishing again saves it once, with the whole time.
    jump(60_000);
    fireEvent.press(screen.getByRole('button', { name: 'Bitir' }));
    expect(memory.sessions).toHaveLength(1);
    expect(memory.sessions[0].durationMs).toBeGreaterThanOrEqual(3 * 60_000);
  });

  it('after the undo window the button is gone and the record stays', () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    jump(2 * 60_000);
    fireEvent.press(screen.getByRole('button', { name: 'Bitir' }));
    expect(screen.getByTestId('finish-undo')).toBeTruthy();
    act(() => jest.advanceTimersByTime(UNDO_FINISH_MS + 1000));
    expect(screen.queryByTestId('finish-undo')).toBeNull();
    expect(screen.getByTestId('timer-saved').props.accessibilityLabel).toBe('Kaydedildi: 2 dk');
    expect(memory.sessions).toHaveLength(1);
    // A new session clears the summary.
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    expect(screen.queryByTestId('timer-saved')).toBeNull();
  });

  it('the summary goes when the next session is started from a topic page', () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    jump(2 * 60_000);
    fireEvent.press(screen.getByRole('button', { name: 'Bitir' }));
    expect(screen.getByTestId('timer-saved')).toBeTruthy();
    act(() => router.push('/konu/tyt.fizik.basinc'));
    fireEvent.press(screen.getByTestId('topic-detail-start'));
    expect(memory.active?.topicId).toBe('tyt.fizik.basinc');
    expect(screen.getByTestId('timer-status').props.children).toBe('Çalışıyorsun');
    expect(screen.queryByTestId('timer-saved')).toBeNull();
  });

  it('the summary goes when the day changes', () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    jump(2 * 60_000);
    fireEvent.press(screen.getByRole('button', { name: 'Bitir' }));
    expect(screen.getByTestId('timer-saved')).toBeTruthy();
    jump(24 * 3_600_000);
    // The idle screen looks at the clock once a minute.
    act(() => jest.advanceTimersByTime(60_000));
    expect(screen.queryByTestId('timer-saved')).toBeNull();
    expect(memory.sessions).toHaveLength(1);
  });

  it('the summary goes when its session was deleted in Geçmiş', () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    jump(2 * 60_000);
    fireEvent.press(screen.getByRole('button', { name: 'Bitir' }));
    const { id, startedAt } = memory.sessions[0];
    const day = jest.requireActual('../domain/istanbul-day').istanbulDayKey(startedAt);
    act(() => router.push('/gecmis'));
    fireEvent.press(screen.getByTestId(`history-sessions-${day}`));
    fireEvent.press(screen.getByTestId(`history-delete-${id}`));
    fireEvent.press(screen.getByTestId(`history-delete-yes-${id}`));
    act(() => router.back());
    expect(screen.getByRole('button', { name: 'Başla' })).toBeTruthy();
    expect(screen.queryByTestId('timer-saved')).toBeNull();
  });

  it('the first Bitir that saved time brings the one-time widget card; "Gösterme" hides it for good', () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    expect(screen.queryByTestId('widget-tip')).toBeNull();
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    jump(2 * 60_000);
    fireEvent.press(screen.getByRole('button', { name: 'Bitir' }));
    expect(memory.widgetTip).toBe('due');
    expect(screen.getByTestId('widget-tip')).toBeTruthy();
    expect(screen.getByText('Ana ekrana widget ekle')).toBeTruthy();
    expect(screen.getByText('1. Ana ekranda boş bir yere basılı tut.')).toBeTruthy();
    // Not while a session runs; back on the idle screen until it is closed.
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    expect(screen.queryByTestId('widget-tip')).toBeNull();
    jump(60_000);
    fireEvent.press(screen.getByRole('button', { name: 'Bitir' }));
    expect(screen.getByTestId('widget-tip')).toBeTruthy();
    fireEvent.press(screen.getByRole('button', { name: 'Gösterme' }));
    expect(screen.queryByTestId('widget-tip')).toBeNull();
    expect(memory.widgetTip).toBe('dismissed');
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    jump(60_000);
    fireEvent.press(screen.getByRole('button', { name: 'Bitir' }));
    expect(screen.queryByTestId('widget-tip')).toBeNull();
  });

  it('no widget card where there is no widget (web, Android)', () => {
    const widget = jest.requireMock('../system/home-widget') as { homeWidget: { supported: boolean } };
    widget.homeWidget.supported = false;
    try {
      renderRouter(APP_DIR, { initialUrl: '/' });
      fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
      jump(2 * 60_000);
      fireEvent.press(screen.getByRole('button', { name: 'Bitir' }));
      expect(screen.getByTestId('timer-saved')).toBeTruthy();
      expect(screen.queryByTestId('widget-tip')).toBeNull();
      expect(memory.widgetTip).toBe('waiting');
    } finally {
      widget.homeWidget.supported = true;
    }
  });
});

describe('the running card', () => {
  const style = (id: string) => StyleSheet.flatten(screen.getByTestId(id).props.style);

  beforeEach(() => {
    memory.profile = ADULT_SAYISAL;
  });

  it('is tinted with the subject colour; Mola and Bitir are tonal and equally heavy; the status is plain text', () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByText('Fizik'));
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    expect(style('timer-card')).toMatchObject({
      backgroundColor: subjectTint('fizik', LIGHT),
      borderColor: subjectColor('fizik', LIGHT),
      borderWidth: 2,
    });
    expect(style('timer-pause')).toMatchObject({ backgroundColor: LIGHT.secondaryFill, minHeight: 72 });
    // Tonal red, not the full red fill of a delete confirmation.
    expect(style('timer-finish')).toMatchObject({ backgroundColor: LIGHT.dangerSoft, minHeight: 72 });
    expect(style('timer-clock')).toMatchObject({
      fontFamily: 'ui-rounded',
      fontSize: 72,
      fontWeight: '700',
      letterSpacing: -2,
      fontVariant: ['tabular-nums'],
    });
    expect(screen.getByTestId('timer-status').props.children).toBe('Çalışıyorsun');
    expect(style('timer-status')).toMatchObject({ fontSize: 13, fontWeight: '600', color: LIGHT.success });

    fireEvent.press(screen.getByTestId('timer-pause'));
    expect(screen.getByTestId('timer-status').props.children).toBe('Moladasın');
    expect(style('timer-status').color).toBe(LIGHT.warning);
    // Paused: the subject outline gives way to the neutral one; the tint stays.
    expect(style('timer-card')).toMatchObject({
      backgroundColor: subjectTint('fizik', LIGHT),
      borderColor: LIGHT.controlBorder,
    });
    expect(style('timer-resume').backgroundColor).toBe(LIGHT.primary);
  });

  it('pomodoro: the running total is a muted fact, not a green pill', () => {
    memory.timerMode = 'pomodoro';
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    expect(screen.getByTestId('timer-status').props.children).toMatch(/^Toplam çalışma: /);
    expect(style('timer-status').color).toBe(LIGHT.textMuted);
  });
});

describe('root error screen (V-15)', () => {
  it('a render error shows plain text and "Yeniden dene"; nothing is deleted and retry opens the app', () => {
    memory.profile = ADULT_SAYISAL;
    memory.sessions = [
      { id: 's1', subjectId: 'fizik', topicId: null, startedAt: 1, endedAt: 60_001, pauses: [], durationMs: 60_000, source: 'timer' },
    ];
    const kv = jest.requireMock('../storage/kv') as { loadProfile: () => Profile | null };
    let broken = true;
    const load = jest.spyOn(kv, 'loadProfile').mockImplementation(() => {
      if (broken) throw new Error('bozuk satır');
      return memory.profile;
    });
    // React reports the caught error on the console; that is expected here.
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      renderRouter(APP_DIR, { initialUrl: '/' });
      expect(screen.getByTestId('error-screen')).toBeTruthy();
      expect(screen.getByText('Bir şey ters gitti')).toBeTruthy();
      expect(screen.getByText('Bu ekran açılırken bir hata oldu. Kayıtların cihazında duruyor; hiçbiri silinmedi.')).toBeTruthy();
      // No error details on screen.
      expect(screen.queryByText(/bozuk satır/)).toBeNull();
      // The contact address is still the placeholder in tests: no line for it.
      expect(screen.queryByTestId('error-contact')).toBeNull();
      expect(memory.profile).toEqual(ADULT_SAYISAL);
      expect(memory.sessions).toHaveLength(1);
      broken = false;
      fireEvent.press(screen.getByRole('button', { name: 'Yeniden dene' }));
      expect(screen.queryByTestId('error-screen')).toBeNull();
      expect(screen.getByTestId('timer-screen')).toBeTruthy();
      expect(memory.sessions).toHaveLength(1);
    } finally {
      load.mockRestore();
      consoleError.mockRestore();
    }
  });
});

it('with the group module off a 15+ profile does not see the Groups tab; start, pause, finish saves a session', () => {
  memory.profile = {
    birthYear: 2000,
    examType: 'YKS',
    yksArea: 'sayisal',
    soloOnly: false,
    createdAt: 0,
  };
  renderRouter(APP_DIR, { initialUrl: '/' });
  // Native tabs: each tab item is an `RNSTabsScreenIOS` in tests; the groups one is hidden, if there at all (0.5.0).
  const groupsTab = screen.root.findAll((n) => String(n.type) === 'RNSTabsScreenIOS' && n.props.tabBarItemTestID === 'tab-groups');
  expect(groupsTab.filter((n) => n.props.hidden !== true)).toEqual([]);
  fireEvent.press(screen.getByText('Fizik'));
  fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
  expect(memory.active?.subjectId).toBe('fizik');
  fireEvent.press(screen.getByRole('button', { name: 'Mola' }));
  expect(screen.getByText('Moladasın')).toBeTruthy();
  fireEvent.press(screen.getByRole('button', { name: 'Devam' }));
  act(() => jest.advanceTimersByTime(65_000));
  fireEvent.press(screen.getByRole('button', { name: 'Bitir' }));
  expect(memory.active).toBeNull();
  expect(memory.sessions).toHaveLength(1);
  expect(memory.sessions[0].subjectId).toBe('fizik');
  expect(memory.sessions[0].durationMs).toBeGreaterThanOrEqual(65_000);
  expect(screen.getByText('Ders seç')).toBeTruthy();
});

const ADULT_SAYISAL: Profile = {
  birthYear: 2000,
  examType: 'YKS',
  yksArea: 'sayisal',
  soloOnly: false,
  createdAt: 0,
};

describe('topic tracking', () => {
  beforeEach(() => {
    memory.profile = ADULT_SAYISAL;
  });

  it('the optional topic picked on the timer is saved with the session', () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByText('Fizik'));
    fireEvent.press(screen.getByTestId('topic-picker-toggle'));
    fireEvent.press(screen.getByTestId('topic-tyt.fizik.basinc'));
    expect(screen.getByText('Basınç')).toBeTruthy();
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    expect(memory.active?.topicId).toBe('tyt.fizik.basinc');
    act(() => jest.advanceTimersByTime(61_000));
    fireEvent.press(screen.getByRole('button', { name: 'Bitir' }));
    expect(memory.sessions[0]).toMatchObject({ topicId: 'tyt.fizik.basinc', source: 'timer' });
  });

  it('the summary marks the topic "Bitti" / "Tekrar lazım"; "Geri al" puts the earlier mark back', () => {
    memory.topicStatuses = { 'tyt.fizik.basinc': 'review' };
    memory.topicTimes = { 'tyt.fizik.basinc': 7 };
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByText('Fizik'));
    fireEvent.press(screen.getByTestId('topic-picker-toggle'));
    fireEvent.press(screen.getByTestId('topic-tyt.fizik.basinc'));
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    act(() => jest.advanceTimersByTime(61_000));
    fireEvent.press(screen.getByRole('button', { name: 'Bitir' }));
    const selected = (id: string) => screen.getByTestId(id).props.accessibilityState?.selected;
    expect(screen.getByText('Konuyu işaretle (isteğe bağlı)')).toBeTruthy();
    expect(selected('finish-topic-review')).toBe(true);
    expect(screen.getByLabelText('Basınç: Bitti')).toBeTruthy();
    fireEvent.press(screen.getByTestId('finish-topic-done'));
    expect(memory.topicStatuses['tyt.fizik.basinc']).toBe('done');
    expect(selected('finish-topic-done')).toBe(true);
    expect(selected('finish-topic-review')).toBe(false);
    // Tapping the chosen one again clears it, as on Konular.
    fireEvent.press(screen.getByTestId('finish-topic-done'));
    expect(memory.topicStatuses['tyt.fizik.basinc']).toBeUndefined();
    fireEvent.press(screen.getByTestId('finish-topic-done'));
    expect(screen.getByTestId('finish-undo').props.accessibilityHint).toBe(
      'Kaydı siler ve konu işaretini eski hâline getirir; sayaç kaldığı yerden devam eder.',
    );
    fireEvent.press(screen.getByTestId('finish-undo'));
    expect(memory.sessions).toHaveLength(0);
    expect(memory.topicStatuses['tyt.fizik.basinc']).toBe('review');
    expect(memory.topicTimes['tyt.fizik.basinc']).toBe(7);
    expect(memory.active?.topicId).toBe('tyt.fizik.basinc');
  });

  it('a mark from the summary stays after the undo window; a session without a topic has no chips', () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByText('Fizik'));
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    act(() => jest.advanceTimersByTime(61_000));
    fireEvent.press(screen.getByRole('button', { name: 'Bitir' }));
    expect(screen.getByTestId('timer-saved')).toBeTruthy();
    expect(screen.queryByTestId('finish-topic-done')).toBeNull();

    fireEvent.press(screen.getByTestId('topic-picker-toggle'));
    fireEvent.press(screen.getByTestId('topic-tyt.fizik.basinc'));
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    act(() => jest.advanceTimersByTime(61_000));
    fireEvent.press(screen.getByRole('button', { name: 'Bitir' }));
    fireEvent.press(screen.getByTestId('finish-topic-review'));
    act(() => jest.advanceTimersByTime(UNDO_FINISH_MS + 1_000));
    expect(screen.queryByTestId('finish-undo')).toBeNull();
    expect(memory.topicStatuses['tyt.fizik.basinc']).toBe('review');
    expect(memory.sessions[0].topicId).toBe('tyt.fizik.basinc');
  });

  it('changing the subject clears the topic', () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByText('Fizik'));
    // Nothing picked: one line only, no second line saying so.
    expect(screen.getByText('Konu (isteğe bağlı)')).toBeTruthy();
    expect(screen.queryByText('Konu seçilmedi')).toBeNull();
    expect(screen.getByRole('button', { name: 'Konu seç' })).toBeTruthy();
    fireEvent.press(screen.getByTestId('topic-picker-toggle'));
    fireEvent.press(screen.getByTestId('topic-tyt.fizik.basinc'));
    fireEvent.press(screen.getByText('Kimya'));
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    expect(memory.active).toMatchObject({ subjectId: 'kimya', topicId: null });
  });

  it('changing the area in settings drops a topic of the old subject (never saved under another subject)', () => {
    memory.profile = { ...ADULT_SAYISAL, yksArea: 'esit_agirlik' };
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByTestId('subject-edebiyat'));
    fireEvent.press(screen.getByTestId('topic-picker-toggle'));
    fireEvent.press(screen.getByTestId('topic-ayt.edebiyat.anlam-bilgisi'));
    act(() => router.push('/ayarlar'));
    fireEvent.press(screen.getByTestId('settings-yks-area-sayisal'));
    fireEvent.press(screen.getByTestId('settings-exam-save'));
    act(() => router.push('/'));
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    expect(memory.active?.subjectId).not.toBe('edebiyat');
    expect(memory.active?.topicId).toBeNull();
  });

  it('topics screen: "bitti" raises the progress, tapping again clears it', () => {
    memory.sessions = [
      {
        id: 's',
        subjectId: 'fizik',
        topicId: 'tyt.fizik.basinc',
        startedAt: 0,
        endedAt: 45 * 60_000,
        pauses: [],
        durationMs: 45 * 60_000,
        source: 'timer',
      },
    ];
    renderRouter(APP_DIR, { initialUrl: '/konular' });
    fireEvent.press(screen.getByTestId('topics-subject-fizik'));
    expect(screen.getByText('45 dk')).toBeTruthy();
    const before = screen.getByTestId('topics-progress').props.children as string;
    expect(before.startsWith('%0 · 0/')).toBe(true);
    fireEvent.press(screen.getByTestId('topic-done-tyt.fizik.basinc'));
    expect(memory.topicStatuses['tyt.fizik.basinc']).toBe('done');
    expect(screen.getByTestId('topics-progress').props.children).toMatch(/^%\d+ · 1\//);
    fireEvent.press(screen.getByTestId('topic-done-tyt.fizik.basinc'));
    expect(memory.topicStatuses['tyt.fizik.basinc']).toBeUndefined();
    fireEvent.press(screen.getByTestId('topic-review-tyt.fizik.basinc'));
    expect(screen.getByText('1 konu tekrar bekliyor')).toBeTruthy();
  });

  it('quick marking: one tap per topic, the earlier ones in one go, and back', () => {
    memory.topicStatuses = { 'tyt.fizik.madde-ve-ozellikleri': 'review' };
    renderRouter(APP_DIR, { initialUrl: '/konular' });
    fireEvent.press(screen.getByTestId('topics-subject-fizik'));
    fireEvent.press(screen.getByTestId('topics-quick'));
    // Curriculum order, no per-topic chips.
    const rows = screen.getAllByTestId(/^topic-quick-tyt\./).map((n) => n.props.testID as string);
    expect(rows.slice(0, 2)).toEqual([
      'topic-quick-tyt.fizik.fizik-bilimine-giris',
      'topic-quick-tyt.fizik.madde-ve-ozellikleri',
    ]);
    expect(screen.queryByTestId('topic-done-tyt.fizik.basinc')).toBeNull();
    expect(screen.getByTestId('topic-quick-tyt.fizik.madde-ve-ozellikleri').props.accessibilityLabel).toBe(
      'TYT Madde ve Özellikleri: Tekrar lazım',
    );

    const target = rows[4].replace('topic-quick-', '');
    fireEvent.press(screen.getByTestId(rows[4]));
    expect(screen.getByTestId(rows[4]).props.accessibilityState).toMatchObject({ checked: true });
    // Four come before it; the "tekrar lazım" one keeps its mark.
    expect(screen.getByText('Önceki 3 konuyu da bitti say')).toBeTruthy();
    fireEvent.press(screen.getByTestId('topics-mark-earlier'));
    expect(Object.values(memory.topicStatuses).filter((s) => s === 'done')).toHaveLength(4);
    expect(memory.topicStatuses['tyt.fizik.madde-ve-ozellikleri']).toBe('review');
    fireEvent.press(screen.getByTestId('topics-earlier-undo'));
    expect(memory.topicStatuses).toEqual({ 'tyt.fizik.madde-ve-ozellikleri': 'review', [target]: 'done' });
    expect(screen.queryByTestId('topics-mark-earlier')).toBeNull();

    // A second tap takes the mark off; the review filter and quick marking exclude each other.
    fireEvent.press(screen.getByTestId(rows[4]));
    expect(memory.topicStatuses[target]).toBeUndefined();
    fireEvent.press(screen.getByTestId('topics-filter-review'));
    expect(screen.queryAllByTestId(/^topic-quick-/)).toHaveLength(0);
    expect(screen.getByTestId('topic-review-tyt.fizik.madde-ve-ozellikleri')).toBeTruthy();
  });

  it('quick marking: the earlier-topics offer leaves out unmarked topics waiting for a review', () => {
    const missed = 'tyt.fizik.fizik-bilimine-giris';
    memory.marks = { e1: [{ sectionId: 'fen', topicId: missed, wrong: 2, blank: 0 }] };
    renderRouter(APP_DIR, { initialUrl: '/konular' });
    fireEvent.press(screen.getByTestId('topics-subject-fizik'));
    fireEvent.press(screen.getByTestId('topics-quick'));
    const rows = screen.getAllByTestId(/^topic-quick-tyt\./).map((n) => n.props.testID as string);
    // Only the missed topic comes before the second one: nothing to offer.
    fireEvent.press(screen.getByTestId(rows[1]));
    expect(screen.queryByTestId('topics-mark-earlier')).toBeNull();
    fireEvent.press(screen.getByTestId(rows[4]));
    expect(screen.getByText('Önceki 2 konuyu da bitti say')).toBeTruthy();
    fireEvent.press(screen.getByTestId('topics-mark-earlier'));
    expect(Object.values(memory.topicStatuses).filter((s) => s === 'done')).toHaveLength(4);
    expect(memory.topicStatuses[missed]).toBeUndefined();
  });

  it('quick marking: undoing the earlier topics keeps a mark set on a topic screen in between', () => {
    renderRouter(APP_DIR, { initialUrl: '/konular' });
    fireEvent.press(screen.getByTestId('topics-subject-fizik'));
    fireEvent.press(screen.getByTestId('topics-quick'));
    const rows = screen.getAllByTestId(/^topic-quick-tyt\./).map((n) => n.props.testID as string);
    const target = rows[2].replace('topic-quick-', '');
    fireEvent.press(screen.getByTestId(rows[2]));
    fireEvent.press(screen.getByTestId('topics-mark-earlier'));
    const changed = 'tyt.fizik.madde-ve-ozellikleri';
    expect(memory.topicStatuses[changed]).toBe('done');
    act(() => router.push({ pathname: '/konu/[id]', params: { id: changed } }));
    fireEvent.press(screen.getByTestId('topic-detail-review'));
    act(() => router.back());
    fireEvent.press(screen.getByTestId('topics-earlier-undo'));
    expect(memory.topicStatuses).toEqual({ [changed]: 'review', [target]: 'done' });
  });

  it('quick marking: applying the earlier topics keeps a mark set on a topic screen in between', () => {
    renderRouter(APP_DIR, { initialUrl: '/konular' });
    fireEvent.press(screen.getByTestId('topics-subject-fizik'));
    fireEvent.press(screen.getByTestId('topics-quick'));
    const rows = screen.getAllByTestId(/^topic-quick-tyt\./).map((n) => n.props.testID as string);
    const [first, changed, third, target] = rows.map((id) => id.replace('topic-quick-', ''));
    fireEvent.press(screen.getByTestId(rows[3]));
    expect(screen.getByTestId('topics-mark-earlier')).toBeTruthy();
    act(() => router.push({ pathname: '/konu/[id]', params: { id: changed } }));
    fireEvent.press(screen.getByTestId('topic-detail-review'));
    act(() => router.back());
    fireEvent.press(screen.getByTestId('topics-mark-earlier'));
    expect(memory.topicStatuses).toEqual({ [first]: 'done', [changed]: 'review', [third]: 'done', [target]: 'done' });
    fireEvent.press(screen.getByTestId('topics-earlier-undo'));
    expect(memory.topicStatuses).toEqual({ [changed]: 'review', [target]: 'done' });
  });

  it('topics screen: "tekrar lazım" topics come first; a mark made there does not move the rows', () => {
    memory.topicStatuses = { 'tyt.fizik.dalgalar': 'review', 'tyt.fizik.basinc': 'done' };
    renderRouter(APP_DIR, { initialUrl: '/konular' });
    fireEvent.press(screen.getByTestId('topics-subject-fizik'));
    const order = () => screen.getAllByTestId(/^topic-review-tyt\.fizik\./).map((n) => n.props.testID as string);
    const opened = order();
    expect(opened.slice(0, 3)).toEqual([
      'topic-review-tyt.fizik.dalgalar',
      'topic-review-tyt.fizik.fizik-bilimine-giris',
      'topic-review-tyt.fizik.madde-ve-ozellikleri',
    ]);
    fireEvent.press(screen.getByTestId('topic-review-tyt.fizik.hareket'));
    expect(memory.topicStatuses['tyt.fizik.hareket']).toBe('review');
    expect(order()).toEqual(opened);
    // Opening the subject again sorts with the new mark.
    fireEvent.press(screen.getByTestId('topics-subject-kimya'));
    fireEvent.press(screen.getByTestId('topics-subject-fizik'));
    expect(order().slice(0, 2)).toEqual(['topic-review-tyt.fizik.hareket', 'topic-review-tyt.fizik.dalgalar']);
  });
});

describe('quick marking: the second tap', () => {
  const REVIEW = 'tyt.fizik.madde-ve-ozellikleri';
  const DONE = 'tyt.fizik.basinc';
  const tap = (id: string) => fireEvent.press(screen.getByTestId(`topic-quick-${id}`));

  beforeEach(() => {
    memory.profile = ADULT_SAYISAL;
    memory.topicStatuses = { [REVIEW]: 'review', [DONE]: 'done' };
    memory.topicTimes = { [REVIEW]: 7, [DONE]: 8 };
    renderRouter(APP_DIR, { initialUrl: '/konular' });
    fireEvent.press(screen.getByTestId('topics-subject-fizik'));
    fireEvent.press(screen.getByTestId('topics-quick'));
  });

  it('gives back the mark and its time from before the first tap', () => {
    tap(REVIEW);
    expect(memory.topicStatuses[REVIEW]).toBe('done');
    tap(REVIEW);
    expect(memory.topicStatuses[REVIEW]).toBe('review');
    expect(memory.topicTimes[REVIEW]).toBe(7);
    // Done before: the first tap clears it, the second one brings it back.
    tap(DONE);
    expect(memory.topicStatuses[DONE]).toBeUndefined();
    tap(DONE);
    expect(memory.topicStatuses[DONE]).toBe('done');
    expect(memory.topicTimes[DONE]).toBe(8);
  });

  it('is forgotten when quick marking is closed', () => {
    tap(REVIEW);
    fireEvent.press(screen.getByTestId('topics-quick'));
    fireEvent.press(screen.getByTestId('topics-quick'));
    tap(REVIEW);
    expect(memory.topicStatuses[REVIEW]).toBeUndefined();
  });
});

describe('manual entry ("elle")', () => {
  beforeEach(() => {
    memory.profile = ADULT_SAYISAL;
  });

  function fill(hour: string, minute: string, hours: string, minutes: string) {
    fireEvent.changeText(screen.getByTestId('manual-start-hour'), hour);
    fireEvent.changeText(screen.getByTestId('manual-start-minute'), minute);
    fireEvent.changeText(screen.getByTestId('manual-duration-hours'), hours);
    fireEvent.changeText(screen.getByTestId('manual-duration-minutes'), minutes);
    fireEvent.press(screen.getByTestId('manual-add'));
  }

  it('lists the last 10 entries; "Tümünü göster" brings the older ones', () => {
    const entry = (i: number): CompletedSession => ({
      id: `m${i}`,
      subjectId: 'fizik',
      topicId: null,
      startedAt: Date.parse('2026-09-01T09:00:00Z') + i * 3_600_000,
      endedAt: Date.parse('2026-09-01T09:30:00Z') + i * 3_600_000,
      pauses: [],
      durationMs: 30 * 60_000,
      source: 'manual',
    });
    memory.sessions = Array.from({ length: 10 }, (_, i) => entry(i));
    renderRouter(APP_DIR, { initialUrl: '/elle-ekle' });
    expect(screen.getAllByTestId(/^manual-delete-m/)).toHaveLength(10);
    expect(screen.queryByTestId('manual-show-all')).toBeNull();
    screen.unmount();

    memory.sessions = Array.from({ length: 12 }, (_, i) => entry(i));
    renderRouter(APP_DIR, { initialUrl: '/elle-ekle' });
    expect(screen.getAllByTestId(/^manual-delete-m/)).toHaveLength(10);
    expect(screen.queryByTestId('manual-delete-m1')).toBeNull();
    fireEvent.press(screen.getByTestId('manual-show-all'));
    expect(screen.getAllByTestId(/^manual-delete-m/)).toHaveLength(12);
    expect(screen.queryByTestId('manual-show-all')).toBeNull();
  });

  it('adds a past session labelled "elle", refuses overlaps and over-long entries', () => {
    jest.useFakeTimers();
    jest.setSystemTime(Date.parse('2026-10-07T09:00:00Z'));
    renderRouter(APP_DIR, { initialUrl: '/elle-ekle' });
    fireEvent.press(screen.getByTestId('manual-subject-kimya'));
    fireEvent.press(screen.getByTestId('manual-prev-day'));
    fill('10', '00', '0', '45');
    expect(memory.sessions).toHaveLength(1);
    expect(memory.sessions[0]).toMatchObject({ subjectId: 'kimya', source: 'manual', durationMs: 45 * 60_000 });
    expect(screen.getByTestId('manual-added').props.children).toBe('Eklendi: 45 dk (elle)');
    expect(screen.getAllByText('elle').length).toBeGreaterThan(0);

    jest.setSystemTime(Date.now() + 1_000); // not a double tap
    fill('10', '30', '1', '0');
    expect(screen.getByTestId('manual-error').props.children).toBe('Bu saatlerde başka bir çalışma kaydın var.');
    // Not a dead end: it says what to change.
    expect(screen.getByTestId('manual-overlap-hint').props.children).toBe('Süreyi kısalt ya da başka bir saat seç.');
    expect(memory.sessions).toHaveLength(1);

    fill('11', '00', '10', '1');
    expect(screen.getByTestId('manual-error').props.children).toBe('Tek kayıt en fazla 10 saat olabilir.');

    fill('25', '00', '1', '0');
    expect(screen.getByTestId('manual-error').props.children).toBe(
      'Başlangıç saati eksik ya da yanlış: 00.00 ile 23.59 arasında bir saat yaz.',
    );

    const id = memory.sessions[0].id;
    fireEvent.press(screen.getByTestId(`manual-delete-${id}`));
    fireEvent.press(screen.getByTestId(`manual-delete-yes-${id}`));
    expect(memory.sessions).toHaveLength(0);
  });

  it('a double tap on Ekle adds one record and leaves its message; a later tap counts again', () => {
    jest.useFakeTimers();
    jest.setSystemTime(Date.parse('2026-10-07T09:00:00Z'));
    renderRouter(APP_DIR, { initialUrl: '/elle-ekle' });
    fireEvent.press(screen.getByTestId('manual-duration-chip-45'));
    fireEvent.press(screen.getByTestId('manual-add'));
    jest.setSystemTime(Date.now() + 300);
    fireEvent.press(screen.getByTestId('manual-add'));
    expect(screen.queryByTestId('manual-error')).toBeNull();
    expect(screen.getByTestId('manual-added').props.children).toBe('Eklendi: 45 dk (elle)');
    expect(memory.sessions).toHaveLength(1);
    jest.setSystemTime(Date.now() + 1_000);
    fireEvent.press(screen.getByTestId('manual-add'));
    expect(screen.getByTestId('manual-error').props.children).toBe('Süre en az 1 dakika olmalı.');
  });

  it('on a past day the start time says it is required, and the error names the wrong field', () => {
    renderRouter(APP_DIR, { initialUrl: '/elle-ekle' });
    fireEvent.press(screen.getByTestId('manual-prev-day'));
    expect(screen.getByText('Başlangıç saati (zorunlu, Türkiye saati)')).toBeTruthy();
    const error = () => screen.getByTestId('manual-error').props.children;
    fill('', '', '0', '45');
    expect(error()).toMatch(/^Başlangıç saati eksik ya da yanlış:/);
    fill('10', '00', '1', '75');
    expect(error()).toMatch(/^Süre yanlış:/);
    fill('', '', '', '');
    expect(error()).toMatch(/^Başlangıç saati ve süre eksik ya da yanlış:/);
    fill('10', '00', '', '');
    expect(error()).toBe('Süre en az 1 dakika olmalı.');
    expect(memory.sessions).toHaveLength(0);
  });

  it('only the last 7 days can be chosen', () => {
    renderRouter(APP_DIR, { initialUrl: '/elle-ekle' });
    const prev = screen.getByTestId('manual-prev-day');
    for (let i = 0; i < 6; i++) fireEvent.press(screen.getByTestId('manual-prev-day'));
    const disabled = (el: typeof prev) => el.props.accessibilityState?.disabled ?? el.props['aria-disabled'];
    expect(disabled(screen.getByTestId('manual-prev-day'))).toBeTruthy();
  });

  it('a future time is refused', () => {
    renderRouter(APP_DIR, { initialUrl: '/elle-ekle' });
    fireEvent.press(screen.getByTestId('manual-change-time'));
    // Today, ending 23:59 + 10 h is always after now.
    fill('23', '59', '10', '0');
    expect(screen.getByTestId('manual-error').props.children).toBe('Henüz gelmemiş bir zaman eklenemez.');
  });

  it('today the entry "just finished" by default: a duration chip and Ekle are enough', () => {
    renderRouter(APP_DIR, { initialUrl: '/elle-ekle' });
    expect(screen.queryByTestId('manual-start-hour')).toBeNull();
    expect(screen.getByTestId('manual-just-finished').props.children).toBe('Az önce bitti');
    // A chip fills the duration fields (any other length is typed there).
    fireEvent.press(screen.getByTestId('manual-duration-chip-90'));
    expect(screen.getByTestId('manual-duration-hours').props.value).toBe('1');
    expect(screen.getByTestId('manual-duration-minutes').props.value).toBe('30');
    expect(screen.getByTestId('manual-duration-chip-90').props.accessibilityState).toMatchObject({ selected: true });
    fireEvent.press(screen.getByTestId('manual-duration-chip-45'));
    expect(screen.getByTestId('manual-duration-chip-90').props.accessibilityState).toMatchObject({ selected: false });
    const span = screen.getByTestId('manual-just-finished').props.children as string;
    fireEvent.press(screen.getByTestId('manual-add'));
    expect(screen.getByTestId('manual-added').props.children).toBe('Eklendi: 45 dk (elle)');
    const [saved] = memory.sessions;
    expect(saved).toMatchObject({ source: 'manual', durationMs: 45 * 60_000 });
    // Ends at the start of the current minute.
    expect(saved.endedAt % 60_000).toBe(0);
    expect(Date.now() - saved.endedAt).toBeGreaterThanOrEqual(0);
    expect(Date.now() - saved.endedAt).toBeLessThan(60_000);
    const clock = (ms: number) => new Date(ms + 3 * 3_600_000).toISOString().slice(11, 16);
    expect(span).toBe(`Az önce bitti: ${clock(saved.startedAt)}–${clock(saved.endedAt)}`);
  });

  it('right after a timer session "Az önce bitti" ends where that session started, and Ekle takes it (IOS-06)', () => {
    jest.useFakeTimers();
    jest.setSystemTime(Date.parse('2026-10-07T09:00:20Z')); // 12:00:20 Istanbul
    // Saved from the timer three minutes ago: 11:50:10–11:57:40.
    const timer: CompletedSession = {
      id: 't1',
      subjectId: 'fizik',
      topicId: null,
      startedAt: Date.parse('2026-10-07T08:50:10Z'),
      endedAt: Date.parse('2026-10-07T08:57:40Z'),
      pauses: [],
      durationMs: 450_000,
      source: 'timer',
    };
    memory.sessions = [timer];
    renderRouter(APP_DIR, { initialUrl: '/elle-ekle' });
    fireEvent.press(screen.getByTestId('manual-duration-chip-60'));
    expect(screen.getByTestId('manual-just-finished').props.children).toBe('Az önce bitti: 10:50–11:50');
    expect(screen.getByTestId('manual-moved-before').props.children).toBe(
      'Başka bir kaydınla çakışmasın diye o kayıttan önceye yerleştirildi.',
    );
    fireEvent.press(screen.getByTestId('manual-add'));
    expect(screen.queryByTestId('manual-error')).toBeNull();
    expect(screen.getByTestId('manual-added').props.children).toBe('Eklendi: 1 sa (elle)');
    const manual = memory.sessions.find((x) => x.source === 'manual');
    expect(manual).toMatchObject({ startedAt: Date.parse('2026-10-07T07:50:00Z'), endedAt: Date.parse('2026-10-07T08:50:00Z') });
  });

  it('with nothing in the way "Az önce bitti" still ends now, without the note', () => {
    renderRouter(APP_DIR, { initialUrl: '/elle-ekle' });
    fireEvent.press(screen.getByTestId('manual-duration-chip-30'));
    expect(screen.queryByTestId('manual-moved-before')).toBeNull();
  });

  it('the number boxes show examples, not values, and have a "Bitti" bar that closes the keyboard (IOS-07)', () => {
    renderRouter(APP_DIR, { initialUrl: '/elle-ekle' });
    const hours = screen.getByTestId('manual-duration-hours');
    expect(hours.props.placeholder).toBe('ör. 1');
    expect(screen.getByTestId('manual-duration-minutes').props.placeholder).toBe('ör. 45');
    // The number pad has no return key: the system bar above it with "Bitti", which ends editing
    // (no <InputAccessoryView>: a mounted one crashed the layout animations on Başla).
    expect(hours.props.keyboardType).toBe('number-pad');
    expect(hours.props.inputAccessoryViewButtonLabel).toBe('Bitti');
    expect(hours.props.returnKeyType).toBe('done');
    expect(hours.props.inputAccessoryViewID).toBeUndefined();
    expect(screen.UNSAFE_queryAllByType(InputAccessoryView)).toHaveLength(0);
  });

  it('"Saati değiştir" opens the start fields, "Az önce bitti" closes them; another day always asks', () => {
    renderRouter(APP_DIR, { initialUrl: '/elle-ekle' });
    fireEvent.press(screen.getByTestId('manual-change-time'));
    expect(screen.queryByTestId('manual-just-finished')).toBeNull();
    fireEvent.press(screen.getByTestId('manual-use-just-finished'));
    expect(screen.queryByTestId('manual-start-hour')).toBeNull();
    fireEvent.press(screen.getByTestId('manual-prev-day'));
    expect(screen.getByTestId('manual-start-hour')).toBeTruthy();
    expect(screen.queryByTestId('manual-use-just-finished')).toBeNull();
  });

  it('history shows the manual part of a day', () => {
    const now = Date.now();
    memory.sessions = [
      {
        id: 'm',
        subjectId: 'fizik',
        topicId: null,
        startedAt: now - 3 * 3_600_000,
        endedAt: now - 3 * 3_600_000 + 30 * 60_000,
        pauses: [],
        durationMs: 30 * 60_000,
        source: 'manual',
      },
    ];
    renderRouter(APP_DIR, { initialUrl: '/gecmis' });
    expect(screen.getByText('Elle eklenen: 30 dk')).toBeTruthy();
  });
});

describe('mock exam analysis', () => {
  beforeEach(() => {
    memory.profile = ADULT_SAYISAL;
    memory.exams = [
      {
        id: 'e1',
        kind: 'TYT',
        scope: 'genel',
        bransSectionId: null,
        takenOn: '2026-10-01',
        totalNet: 68.5,
        createdAt: 1,
        analysisDoneAt: null,
        scores: [
          { sectionId: 'turkce', questions: 40, correct: 40, wrong: 0 },
          { sectionId: 'matematik', questions: 40, correct: 30, wrong: 6 },
        ],
      },
    ];
  });

  it('leaving with unsaved marks asks first; saving and unchanged marks do not', () => {
    const topic = 'analysis-add-tyt.matematik.mutlak-deger';
    const scrollToEnd = jest.mocked(ScrollView.prototype.scrollToEnd);
    renderRouter(APP_DIR, { initialUrl: '/denemeler' });
    const open = () => act(() => router.push('/analiz/e1'));
    open();
    act(() => router.back());
    expect(screen.queryByTestId('analysis-save')).toBeNull();

    open();
    fireEvent.press(screen.getByTestId(topic));
    scrollToEnd.mockClear();
    act(() => router.back());
    expect(screen.getByTestId('analysis-discard-question')).toBeTruthy();
    expect(scrollToEnd).toHaveBeenCalledTimes(1);
    fireEvent.press(screen.getByTestId('analysis-discard-stay'));
    expect(screen.queryByTestId('analysis-discard-question')).toBeNull();
    expect(screen.getByTestId('analysis-tagged-matematik').props.children).toBe('İşaretlenen: 1/6 yanlış · 0/4 boş');
    act(() => router.back());
    fireEvent.press(screen.getByTestId('analysis-discard-leave'));
    expect(screen.queryByTestId('analysis-save')).toBeNull();
    expect(memory.marks.e1 ?? []).toEqual([]);

    open();
    fireEvent.press(screen.getByTestId(topic));
    fireEvent.press(screen.getByTestId('analysis-save'));
    expect(screen.queryByTestId('analysis-save')).toBeNull();
    expect(memory.marks.e1).toHaveLength(1);
    // Stored marks opened again are not a change.
    open();
    act(() => router.back());
    expect(screen.queryByTestId('analysis-save')).toBeNull();
  });

  it('reminds about the pending analysis, tags topics and then drops the reminder', () => {
    renderRouter(APP_DIR, { initialUrl: '/denemeler' });
    expect(screen.getByTestId('analysis-reminder').props.children).toBe('Analizi bekleyen 1 deneme var');
    expect(screen.getByText('analiz bekliyor')).toBeTruthy();
    fireEvent.press(screen.getByTestId('analysis-reminder-start'));

    // Only the section with wrong/blank answers is offered.
    expect(screen.queryByTestId('analysis-tagged-turkce')).toBeNull();
    expect(screen.getByTestId('analysis-tagged-matematik').props.children).toBe(
      'İşaretlenen: 0/6 yanlış · 0/4 boş',
    );
    // Quick analysis: the topic chips are always there, one tap adds 1 of the kind on the switch.
    expect(screen.getByTestId('analysis-add-topic-matematik').props.children).toBe(
      'Bir konuya dokununca ona 1 yanlış eklenir.',
    );
    fireEvent.press(screen.getByTestId('analysis-add-tyt.matematik.mutlak-deger'));
    fireEvent.press(screen.getByTestId('analysis-add-tyt.matematik.mutlak-deger'));
    fireEvent.press(screen.getByTestId('analysis-add-tyt.matematik.mutlak-deger'));
    fireEvent.press(screen.getByTestId('analysis-kind-matematik-blank'));
    fireEvent.press(screen.getByTestId('analysis-add-tyt.matematik.mutlak-deger'));
    expect(screen.getByTestId('analysis-tagged-matematik').props.children).toBe(
      'İşaretlenen: 3/6 yanlış · 1/4 boş',
    );
    fireEvent.press(screen.getByTestId('analysis-save'));

    expect(memory.marks.e1).toEqual([
      { sectionId: 'matematik', topicId: 'tyt.matematik.mutlak-deger', wrong: 3, blank: 1 },
    ]);
    expect(memory.exams[0].analysisDoneAt).not.toBeNull();
    expect(screen.queryByTestId('analysis-reminder')).toBeNull();
    expect(screen.getByText('1. Mutlak Değer')).toBeTruthy();
    expect(screen.getByText('3 Y · 1 B')).toBeTruthy();
  });

  it('the count badge is outside the chip layout, so the other chips do not move', () => {
    renderRouter(APP_DIR, { initialUrl: '/denemeler' });
    act(() => router.push('/analiz/e1'));
    const chip = () => screen.getByTestId('analysis-add-tyt.matematik.mutlak-deger');
    const before = StyleSheet.flatten(chip().props.style);
    fireEvent.press(chip());
    expect(StyleSheet.flatten(chip().props.style)).toEqual(before);
    const outOfFlow = chip().findAll(
      (n) => typeof n.type === 'string' && StyleSheet.flatten(n.props.style)?.position === 'absolute',
    );
    expect(outOfFlow).toHaveLength(1);
    expect(within(outOfFlow[0]).getByText('1 Y')).toBeTruthy();
  });

  it('"Son işareti geri al" takes back the last mark of the lesson, one per tap, and is gone without one', () => {
    renderRouter(APP_DIR, { initialUrl: '/denemeler' });
    act(() => router.push('/analiz/e1'));
    const undo = 'analysis-undo-matematik';
    const tagged = () => screen.getByTestId('analysis-tagged-matematik').props.children;
    expect(screen.queryByTestId(undo)).toBeNull();
    fireEvent.press(screen.getByTestId('analysis-add-tyt.matematik.mutlak-deger'));
    fireEvent.press(screen.getByTestId('analysis-kind-matematik-blank'));
    fireEvent.press(screen.getByTestId('analysis-add-tyt.matematik.fonksiyonlar'));
    expect(tagged()).toBe('İşaretlenen: 1/6 yanlış · 1/4 boş');
    expect(screen.getByTestId(undo).props.accessibilityLabel).toMatch(/^Son işareti geri al: .*Fonksiyonlar, 1 boş$/);
    fireEvent.press(screen.getByTestId(undo));
    expect(tagged()).toBe('İşaretlenen: 1/6 yanlış · 0/4 boş');
    fireEvent.press(screen.getByTestId(undo));
    expect(tagged()).toBe('İşaretlenen: 0/6 yanlış · 0/4 boş');
    expect(screen.queryByTestId(undo)).toBeNull();

    // A mark already taken back under "Ayrıntı" is not undone a second time.
    fireEvent.press(screen.getByTestId('analysis-add-tyt.matematik.mutlak-deger'));
    fireEvent.press(screen.getByTestId('analysis-details-matematik'));
    fireEvent.press(screen.getByTestId('analysis-blank-tyt.matematik.mutlak-deger-minus'));
    expect(screen.queryByTestId(undo)).toBeNull();
  });

  it('the exam list names the lesson that costs the most net and opens its report card', () => {
    renderRouter(APP_DIR, { initialUrl: '/denemeler' });
    const line = screen.getByTestId('exams-most-lost');
    expect(line.props.accessibilityLabel).toBe('Son TYT denemende en çok net kaybettiğin ders: Matematik, 11,5 net.');
    fireEvent.press(line);
    expect(screen.getByTestId('report-screen')).toBeTruthy();
  });

  it('without a full paper the exam list has no such line', () => {
    memory.exams = memory.exams.map((e) => ({ ...e, scope: 'brans' as const, bransSectionId: 'matematik' }));
    renderRouter(APP_DIR, { initialUrl: '/denemeler' });
    expect(screen.queryByTestId('exams-most-lost')).toBeNull();
  });

  it('taps stop at the section wrong count; then blanks on the switch; "Ayrıntı" lowers a count', () => {
    renderRouter(APP_DIR, { initialUrl: '/denemeler' });
    act(() => router.push('/analiz/e1'));
    const chip = 'analysis-add-tyt.matematik.mutlak-deger';
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
    for (let i = 0; i < 5; i++) fireEvent.press(screen.getByTestId(chip));
    expect(announce).toHaveBeenLastCalledWith('Mutlak Değer: 5 yanlış, 0 boş');
    // The tap on the last wrong answer says so; the chips are then off for wrong answers.
    fireEvent.press(screen.getByTestId(chip));
    expect(announce).toHaveBeenLastCalledWith(
      'Mutlak Değer: 6 yanlış, 0 boş. Bu dersteki yanlışların hepsini işaretledin.',
    );
    announce.mockRestore();
    for (let i = 0; i < 4; i++) fireEvent.press(screen.getByTestId(chip));
    expect(screen.getByTestId('analysis-tagged-matematik').props.children).toBe(
      'İşaretlenen: 6/6 yanlış · 0/4 boş',
    );
    expect(screen.getByTestId(chip).props.accessibilityState).toMatchObject({ disabled: true });
    expect(screen.getByTestId('analysis-add-topic-matematik').props.children).toBe(
      'Bu dersteki yanlışların hepsini işaretledin.',
    );
    fireEvent.press(screen.getByTestId('analysis-kind-matematik-blank'));
    fireEvent.press(screen.getByTestId('analysis-add-tyt.matematik.temel-kavramlar'));
    expect(screen.getByTestId('analysis-tagged-matematik').props.children).toBe(
      'İşaretlenen: 6/6 yanlış · 1/4 boş',
    );

    // The steppers are folded away; their + stops at the section count too, − lowers it.
    expect(screen.queryByTestId('analysis-wrong-tyt.matematik.mutlak-deger-plus')).toBeNull();
    fireEvent.press(screen.getByTestId('analysis-details-matematik'));
    for (let i = 0; i < 3; i++) fireEvent.press(screen.getByTestId('analysis-wrong-tyt.matematik.mutlak-deger-plus'));
    fireEvent.press(screen.getByTestId('analysis-wrong-tyt.matematik.mutlak-deger-minus'));
    expect(screen.getByTestId('analysis-tagged-matematik').props.children).toBe(
      'İşaretlenen: 5/6 yanlış · 1/4 boş',
    );
    fireEvent.press(screen.getByTestId('analysis-details-matematik'));
    expect(screen.queryByTestId('analysis-wrong-tyt.matematik.mutlak-deger-plus')).toBeNull();
    fireEvent.press(screen.getByTestId('analysis-save'));
    expect(memory.marks.e1).toEqual([
      { sectionId: 'matematik', topicId: 'tyt.matematik.mutlak-deger', wrong: 5, blank: 0 },
      { sectionId: 'matematik', topicId: 'tyt.matematik.temel-kavramlar', wrong: 0, blank: 1 },
    ]);
  });

  it('VoiceOver hears the Yanlış | Boş switch (state and count) and each topic chip with its count', () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
    announce.mockClear();
    renderRouter(APP_DIR, { initialUrl: '/analiz/e1' });
    const wrong = screen.getByTestId('analysis-kind-matematik-wrong');
    const blank = screen.getByTestId('analysis-kind-matematik-blank');
    expect(wrong.props).toMatchObject({
      accessibilityRole: 'button',
      accessibilityLabel: 'Yanlış: 6 sorudan 0 tanesi işaretlendi',
      accessibilityState: { selected: true },
    });
    expect(blank.props.accessibilityState).toMatchObject({ selected: false });
    const chip = screen.getByTestId('analysis-add-tyt.matematik.mutlak-deger');
    expect(chip.props).toMatchObject({ accessibilityLabel: 'Mutlak Değer', accessibilityHint: '1 yanlış ekler' });

    fireEvent.press(chip);
    expect(announce).toHaveBeenLastCalledWith('Mutlak Değer: 1 yanlış, 0 boş');
    expect(screen.getByTestId('analysis-add-tyt.matematik.mutlak-deger').props.accessibilityLabel).toBe(
      'Mutlak Değer: 1 yanlış, 0 boş',
    );
    // The badge on the chip shows the same count.
    expect(screen.getByText('1 Y')).toBeTruthy();
    expect(screen.getByTestId('analysis-kind-matematik-wrong').props.accessibilityLabel).toBe(
      'Yanlış: 6 sorudan 1 tanesi işaretlendi',
    );

    fireEvent.press(screen.getByTestId('analysis-kind-matematik-blank'));
    expect(screen.getByTestId('analysis-kind-matematik-blank').props.accessibilityState).toMatchObject({ selected: true });
    expect(screen.getByTestId('analysis-kind-matematik-wrong').props.accessibilityState).toMatchObject({ selected: false });
    expect(screen.getByTestId('analysis-add-tyt.matematik.mutlak-deger').props.accessibilityHint).toBe('1 boş ekler');
    fireEvent.press(screen.getByTestId('analysis-add-tyt.matematik.mutlak-deger'));
    expect(announce).toHaveBeenLastCalledWith('Mutlak Değer: 1 yanlış, 1 boş');
    expect(screen.getByText('1 Y · 1 B')).toBeTruthy();
    announce.mockRestore();
  });

  it('a section with only blanks has no switch; topics missed most in recent exams come first', () => {
    memory.exams = [
      {
        ...memory.exams[0],
        scores: [{ sectionId: 'matematik', questions: 40, correct: 36, wrong: 0 }],
      },
      {
        id: 'old',
        kind: 'TYT',
        scope: 'genel',
        bransSectionId: null,
        takenOn: '2026-09-20',
        totalNet: 30,
        createdAt: 0,
        analysisDoneAt: 1,
        scores: [{ sectionId: 'matematik', questions: 40, correct: 30, wrong: 6 }],
      },
    ];
    memory.marks = {
      old: [
        { sectionId: 'matematik', topicId: 'tyt.matematik.olasilik', wrong: 4, blank: 0 },
        { sectionId: 'matematik', topicId: 'tyt.matematik.mutlak-deger', wrong: 2, blank: 0 },
      ],
    };
    renderRouter(APP_DIR, { initialUrl: '/analiz/e1' });
    expect(screen.queryByTestId('analysis-kind-matematik-wrong')).toBeNull();
    expect(screen.getByTestId('analysis-add-topic-matematik').props.children).toBe(
      'Bir konuya dokununca ona 1 boş eklenir.',
    );
    const chips = screen.queryAllByTestId(/^analysis-add-tyt\./).map((el) => el.props.testID);
    expect(chips.slice(0, 3)).toEqual([
      'analysis-add-tyt.matematik.olasilik',
      'analysis-add-tyt.matematik.mutlak-deger',
      'analysis-add-tyt.matematik.temel-kavramlar',
    ]);
    fireEvent.press(screen.getByTestId('analysis-add-tyt.matematik.olasilik'));
    expect(screen.getByTestId('analysis-tagged-matematik').props.children).toBe(
      'İşaretlenen: 0/0 yanlış · 1/4 boş',
    );
  });

  it('per-section net trend with a target and the distance to it', () => {
    renderRouter(APP_DIR, { initialUrl: '/denemeler' });
    fireEvent.press(screen.getByTestId('trend-section-matematik'));
    // The rule is said before a target is set (TARGET_WINDOW = 3).
    expect(screen.getByTestId('trend-target-rule').props.children).toBe(
      'Hedef netin, bu dersteki son 3 denemedeki (genel ya da branş) netlerinin ortalamasıyla kıyaslanır.',
    );
    expect(screen.getByTestId('trend-target').props.children).toBe('Bu ders için hedef koymadın.');
    fireEvent.changeText(screen.getByTestId('trend-target-input'), '45');
    fireEvent.press(screen.getByTestId('trend-target-save'));
    expect(screen.getByText('0’dan büyük, en fazla 40 olan ve en çok iki ondalıklı bir net gir (ör. 30).')).toBeTruthy();
    fireEvent.changeText(screen.getByTestId('trend-target-input'), '30');
    fireEvent.press(screen.getByTestId('trend-target-save'));
    expect(memory.netTargets['TYT:matematik']).toBe(30);
    expect(screen.getByTestId('trend-target').props.children).toBe('Hedef: 30 net');
    expect(screen.getByTestId('trend-gap').props.children).toBe(
      'Hedefe 1,5 net kaldı (son denemelerin ortalaması: 28,5).',
    );
  });

  it('the target example fits the section; two decimals are allowed', () => {
    renderRouter(APP_DIR, { initialUrl: '/denemeler' });
    fireEvent.press(screen.getByTestId('trend-section-tarih'));
    expect(screen.getByTestId('trend-target-input').props.placeholder).toBe('ör. 3,75');
    fireEvent.changeText(screen.getByTestId('trend-target-input'), '6');
    fireEvent.press(screen.getByTestId('trend-target-save'));
    expect(screen.getByText('0’dan büyük, en fazla 5 olan ve en çok iki ondalıklı bir net gir (ör. 3,75).')).toBeTruthy();
    fireEvent.changeText(screen.getByTestId('trend-target-input'), '3,67');
    fireEvent.press(screen.getByTestId('trend-target-save'));
    expect(memory.netTargets['TYT:tarih']).toBe(3.67);
  });
});

describe('mock exam entry, editing and charts', () => {
  const TYT_E1: MockExamWithScores = {
    id: 'e1',
    kind: 'TYT',
    scope: 'genel',
    bransSectionId: null,
    takenOn: '2026-10-01',
    totalNet: 57.5,
    createdAt: 1,
    analysisDoneAt: 5,
    scores: [
      { sectionId: 'turkce', questions: 40, correct: 30, wrong: 4 },
      { sectionId: 'matematik', questions: 40, correct: 30, wrong: 6 },
    ],
  };

  beforeEach(() => {
    memory.profile = ADULT_SAYISAL;
  });

  it('a double tap on Kaydet saves the exam once', () => {
    renderRouter(APP_DIR, { initialUrl: '/denemeler' });
    fireEvent.press(screen.getByTestId('exams-add'));
    fireEvent.changeText(screen.getByTestId('exam-correct-turkce'), '10');
    const save = screen.getByTestId('exam-save');
    fireEvent.press(save);
    fireEvent.press(save);
    expect(memory.saves).toBe(1);
    expect(memory.exams).toHaveLength(1);
    expect(memory.exams[0]).toMatchObject({ kind: 'TYT', totalNet: 10 });
    // Back on the list (the form closed after the first tap).
    expect(screen.getByTestId('exam-item-0-net').props.children).toEqual(['10', ' ', 'net']);
  });

  it('Kaydet on a form with nothing entered is refused with the reason', () => {
    renderRouter(APP_DIR, { initialUrl: '/denemeler' });
    fireEvent.press(screen.getByTestId('exams-add'));
    fireEvent.press(screen.getByTestId('exam-save'));
    expect(memory.saves).toBe(0);
    expect(screen.getByTestId('exam-empty-error').props.children).toBe(
      'Kaydetmek için en az bir derse doğru ya da yanlış sayısı gir.',
    );
    // A typed 0 is still nothing entered.
    fireEvent.changeText(screen.getByTestId('exam-correct-turkce'), '0');
    fireEvent.press(screen.getByTestId('exam-save'));
    expect(memory.saves).toBe(0);
    fireEvent.changeText(screen.getByTestId('exam-wrong-turkce'), '2');
    expect(screen.queryByTestId('exam-empty-error')).toBeNull();
    fireEvent.press(screen.getByTestId('exam-save'));
    expect(memory.exams[0]).toMatchObject({ totalNet: -0.5 });
  });

  it('Vazgeç closes an untouched form; with something entered it asks first', () => {
    renderRouter(APP_DIR, { initialUrl: '/denemeler' });
    fireEvent.press(screen.getByTestId('exams-add'));
    fireEvent.press(screen.getByTestId('exam-cancel'));
    expect(screen.queryByTestId('exam-form')).toBeNull();

    fireEvent.press(screen.getByTestId('exams-add'));
    fireEvent.changeText(screen.getByTestId('exam-correct-turkce'), '10');
    fireEvent.press(screen.getByTestId('exam-cancel'));
    expect(screen.getByTestId('exam-discard-question').props.children).toBe('Girdiklerin kaydedilmeyecek. Çıkılsın mı?');
    fireEvent.press(screen.getByTestId('exam-discard-stay'));
    expect(screen.queryByTestId('exam-discard-question')).toBeNull();
    expect(screen.getByTestId('exam-correct-turkce').props.value).toBe('10');
    // Any other way out (pulling the sheet down lands here too) is held the same way.
    act(() => router.back());
    expect(screen.getByTestId('exam-discard-question')).toBeTruthy();
    fireEvent.press(screen.getByTestId('exam-discard-leave'));
    expect(screen.queryByTestId('exam-form')).toBeNull();
    expect(memory.saves).toBe(0);
  });

  it('each paper keeps its own counts; only the shown one is saved', () => {
    renderRouter(APP_DIR, { initialUrl: '/denemeler' });
    fireEvent.press(screen.getByTestId('exams-add'));
    fireEvent.changeText(screen.getByTestId('exam-correct-matematik'), '30');
    fireEvent.press(screen.getByTestId('exam-kind-AYT_SAY'));
    expect(screen.getByTestId('exam-correct-matematik').props.value).toBe('');
    fireEvent.changeText(screen.getByTestId('exam-correct-matematik'), '12');
    fireEvent.press(screen.getByTestId('exam-kind-TYT'));
    expect(screen.getByTestId('exam-correct-matematik').props.value).toBe('30');
    fireEvent.press(screen.getByTestId('exam-save'));
    expect(memory.exams).toHaveLength(1);
    expect(memory.exams[0]).toMatchObject({ kind: 'TYT', totalNet: 30 });
  });

  it('counts typed on another paper: a note says they are not saved, and Vazgeç asks', () => {
    renderRouter(APP_DIR, { initialUrl: '/denemeler' });
    fireEvent.press(screen.getByTestId('exams-add'));
    // A typed 0 is nothing entered.
    fireEvent.changeText(screen.getByTestId('exam-correct-turkce'), '0');
    fireEvent.press(screen.getByTestId('exam-kind-AYT_SAY'));
    expect(screen.queryByTestId('exam-form-other-kinds')).toBeNull();
    fireEvent.press(screen.getByTestId('exam-kind-TYT'));
    fireEvent.changeText(screen.getByTestId('exam-correct-turkce'), '10');
    expect(screen.queryByTestId('exam-form-other-kinds')).toBeNull();
    fireEvent.press(screen.getByTestId('exam-kind-AYT_SAY'));
    expect(screen.getByTestId('exam-form-other-kinds').props.children).toBe(
      'Kaydet yalnız AYT Sayısal sayılarını kaydeder. TYT için yazdıkların kaydedilmez.',
    );
    fireEvent.press(screen.getByTestId('exam-cancel'));
    expect(screen.getByTestId('exam-discard-question')).toBeTruthy();
    fireEvent.press(screen.getByTestId('exam-discard-leave'));
    expect(screen.queryByTestId('exam-form')).toBeNull();
    expect(memory.saves).toBe(0);
  });

  it('edit: the saved counts of the first paper are not new input, a changed one is', () => {
    memory.exams = [TYT_E1];
    renderRouter(APP_DIR, { initialUrl: '/deneme/e1' });
    fireEvent.press(screen.getByTestId('exam-edit'));
    fireEvent.press(screen.getByTestId('exam-kind-AYT_SAY'));
    expect(screen.queryByTestId('exam-form-other-kinds')).toBeNull();
    fireEvent.changeText(screen.getByTestId('exam-correct-matematik'), '12');
    // Back on the saved paper, unchanged: the counts typed for AYT alone make leaving ask.
    fireEvent.press(screen.getByTestId('exam-kind-TYT'));
    expect(screen.getByTestId('exam-form-other-kinds').props.children).toMatch(/AYT Sayısal için yazdıkların/);
    fireEvent.press(screen.getByTestId('exam-cancel'));
    expect(screen.getByTestId('exam-discard-question')).toBeTruthy();
    fireEvent.press(screen.getByTestId('exam-discard-stay'));
    fireEvent.changeText(screen.getByTestId('exam-correct-turkce'), '31');
    fireEvent.press(screen.getByTestId('exam-kind-AYT_SAY'));
    expect(screen.getByTestId('exam-form-other-kinds').props.children).toMatch(/TYT için yazdıkların/);
  });

  it('edit: closing unchanged does not ask, a change does; an emptied form is not saved', () => {
    memory.exams = [TYT_E1];
    renderRouter(APP_DIR, { initialUrl: '/deneme/e1' });
    fireEvent.press(screen.getByTestId('exam-edit'));
    fireEvent.press(screen.getByTestId('exam-cancel'));
    expect(screen.queryByTestId('exam-form')).toBeNull();
    expect(screen.getByTestId('exam-detail-total')).toBeTruthy();

    fireEvent.press(screen.getByTestId('exam-edit'));
    fireEvent.press(screen.getByTestId('exam-prev-day'));
    fireEvent.press(screen.getByTestId('exam-cancel'));
    expect(screen.getByTestId('exam-discard-question').props.children).toBe(
      'Değişikliklerin kaydedilmeyecek. Çıkılsın mı?',
    );
    fireEvent.press(screen.getByTestId('exam-discard-stay'));
    for (const id of ['exam-correct-turkce', 'exam-wrong-turkce', 'exam-correct-matematik', 'exam-wrong-matematik']) {
      fireEvent.changeText(screen.getByTestId(id), '');
    }
    fireEvent.press(screen.getByTestId('exam-save'));
    expect(screen.getByTestId('exam-empty-error')).toBeTruthy();
    fireEvent.press(screen.getByTestId('exam-cancel'));
    fireEvent.press(screen.getByTestId('exam-discard-leave'));
    expect(memory.exams[0]).toMatchObject({ takenOn: '2026-10-01', totalNet: 57.5 });
  });

  it('exam detail: each section row is read as one sentence; no rounding note when the nets add up', () => {
    memory.exams = [TYT_E1];
    renderRouter(APP_DIR, { initialUrl: '/deneme/e1' });
    expect(screen.getByLabelText('Türkçe: 30 doğru, 4 yanlış, 29 net')).toBeTruthy();
    expect(screen.queryByTestId('exam-detail-rounding')).toBeNull();
  });

  it.each(['/deneme/e1', '/elle-ekle', '/gecmis'] as const)('%s: a double tap on "Sil" asks and does not delete', (initialUrl) => {
    jest.useFakeTimers();
    mockSettling.on = true;
    const startedAt = Date.now() - 2 * 3_600_000;
    memory.exams = [TYT_E1];
    memory.sessions = [
      { id: 's1', subjectId: 'fizik', topicId: null, startedAt, endedAt: startedAt + 1_800_000, pauses: [], durationMs: 1_800_000, source: initialUrl === '/gecmis' ? 'timer' : 'manual' },
    ];
    renderRouter(APP_DIR, { initialUrl: '/' });
    act(() => router.push(initialUrl));
    if (initialUrl === '/gecmis') fireEvent.press(screen.getByTestId(/^history-sessions-/));
    const tapDelete = () => fireEvent.press(screen.getByRole('button', { name: /^Sil/ }));
    const left = () => memory.exams.length + memory.sessions.length;
    tapDelete();
    // The second tap lands on the "Sil" of the question.
    expect(screen.getByRole('button', { name: 'Vazgeç' })).toBeTruthy();
    tapDelete();
    expect(left()).toBe(2);
    act(() => jest.advanceTimersByTime(400));
    tapDelete();
    expect(left()).toBe(1);
  });

  it('exam detail: LGS section nets that do not add up to the total get a note', () => {
    memory.profile = { ...ADULT_SAYISAL, examType: 'LGS', yksArea: null };
    const s = (sectionId: string, questions: number, correct: number, wrong: number) => ({ sectionId, questions, correct, wrong });
    memory.exams = [
      {
        ...TYT_E1,
        kind: 'LGS',
        totalNet: 46 + 1 / 3,
        // 9,67 + 4,33 + 6,67 + 5,67 + 9,67 + 10,33 = 46,34, total 46,33.
        scores: [s('turkce', 20, 10, 1), s('inkilap', 10, 5, 2), s('din', 10, 7, 1), s('yabanci_dil', 10, 6, 1), s('matematik', 20, 10, 1), s('fen', 20, 11, 2)],
      },
    ];
    renderRouter(APP_DIR, { initialUrl: '/deneme/e1' });
    expect(screen.getByTestId('exam-detail-total').props.children).toBe('46,33');
    expect(screen.getByTestId('exam-detail-rounding')).toBeTruthy();
  });

  it('after Kaydet the list confirms the net and offers the analysis once', () => {
    jest.mocked(Haptics.notificationAsync).mockClear();
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
    renderRouter(APP_DIR, { initialUrl: '/denemeler' });
    fireEvent.press(screen.getByTestId('exams-add'));
    // Türkçe 10 doğru 6 yanlış = 8,5 net; the other sections stay blank, so there is something to analyse.
    fireEvent.changeText(screen.getByTestId('exam-correct-turkce'), '10');
    fireEvent.changeText(screen.getByTestId('exam-wrong-turkce'), '6');
    fireEvent.press(screen.getByTestId('exam-save'));

    expect(screen.getByTestId('exams-saved-title').props.children).toBe('8,5 net kaydedildi');
    expect(Haptics.notificationAsync).toHaveBeenCalledWith('success');
    expect(announce).toHaveBeenCalledWith('8,5 net kaydedildi');
    // The reminder card would repeat the same offer for the same exam.
    expect(screen.queryByTestId('analysis-reminder')).toBeNull();
    fireEvent.press(screen.getByTestId('exams-saved-analysis'));
    expect(screen.getByTestId('analysis-tagged-turkce')).toBeTruthy();
    // One lesson open at a time: the first to analyse, then the next one on its button or header.
    const openChips = () =>
      new Set(screen.queryAllByTestId(/^analysis-add-tyt\./).map((n) => (n.props.testID as string).split('.')[1]));
    const expanded = (id: string) =>
      screen.getByTestId(`analysis-section-${id}`).props.accessibilityState.expanded as boolean;
    expect(openChips()).toEqual(new Set(['turkce']));
    expect(expanded('turkce')).toBe(true);
    fireEvent.press(screen.getByTestId('analysis-next-turkce'));
    expect(expanded('turkce')).toBe(false);
    expect(openChips().has('turkce')).toBe(false);
    expect(openChips().size).toBe(1);
    fireEvent.press(screen.getByTestId('analysis-section-turkce'));
    expect(openChips()).toEqual(new Set(['turkce']));
    fireEvent.press(screen.getByTestId('analysis-section-turkce'));
    expect(openChips().size).toBe(0);

    // Back on the list: the confirmation was a moment; the usual reminder takes over.
    act(() => router.back());
    expect(screen.queryByTestId('exams-saved')).toBeNull();
    expect(screen.getByTestId('analysis-reminder').props.children).toBe('Analizi bekleyen 1 deneme var');
    announce.mockRestore();
  });

  it('an exam with nothing to analyse is only confirmed; "Kapat" removes the card', () => {
    renderRouter(APP_DIR, { initialUrl: '/denemeler' });
    fireEvent.press(screen.getByTestId('exams-add'));
    fireEvent.press(screen.getByTestId('exam-scope-brans'));
    fireEvent.changeText(screen.getByTestId('exam-correct-turkce'), '40');
    fireEvent.press(screen.getByTestId('exam-save'));
    expect(screen.getByTestId('exams-saved-title').props.children).toBe('40 net kaydedildi');
    expect(screen.queryByTestId('exams-saved-analysis')).toBeNull();
    fireEvent.press(screen.getByLabelText('Kaydedildi bilgisini kapat'));
    expect(screen.queryByTestId('exams-saved')).toBeNull();
  });

  it('the confirmation is gone once the student leaves the list and comes back', () => {
    renderRouter(APP_DIR, { initialUrl: '/denemeler' });
    fireEvent.press(screen.getByTestId('exams-add'));
    fireEvent.changeText(screen.getByTestId('exam-correct-turkce'), '5');
    fireEvent.press(screen.getByTestId('exam-save'));
    expect(screen.getByTestId('exams-saved')).toBeTruthy();
    fireEvent.press(screen.getByTestId('exam-item-0'));
    expect(screen.getByTestId('exam-detail-total')).toBeTruthy();
    act(() => router.back());
    expect(screen.getByTestId('exam-item-0')).toBeTruthy();
    expect(screen.queryByTestId('exams-saved')).toBeNull();
  });

  it('the list draws 20 exams at a time; "Daha fazla göster" adds the next 20', () => {
    memory.exams = Array.from({ length: 45 }, (_, i) => ({ ...TYT_E1, id: `e${i}`, totalNet: i }));
    renderRouter(APP_DIR, { initialUrl: '/denemeler' });
    expect(screen.getByTestId('exam-item-19-net').props.children).toEqual(['19', ' ', 'net']);
    expect(screen.queryByTestId('exam-item-20')).toBeNull();
    fireEvent.press(screen.getByTestId('exams-more'));
    expect(screen.getByTestId('exam-item-39')).toBeTruthy();
    expect(screen.queryByTestId('exam-item-40')).toBeNull();
    fireEvent.press(screen.getByTestId('exams-more'));
    expect(screen.getByTestId('exam-item-44-net').props.children).toEqual(['44', ' ', 'net']);
    expect(screen.queryByTestId('exams-more')).toBeNull();
  });

  it('20 exams or fewer: no "Daha fazla göster"', () => {
    memory.exams = Array.from({ length: 20 }, (_, i) => ({ ...TYT_E1, id: `e${i}` }));
    renderRouter(APP_DIR, { initialUrl: '/denemeler' });
    expect(screen.getByTestId('exam-item-19')).toBeTruthy();
    expect(screen.queryByTestId('exams-more')).toBeNull();
  });

  it('"Dün" picks yesterday in one tap; the boxes move on with the return key / keyboard bar', () => {
    const keyboardListeners: { show?: (e: object) => void; hide?: (e: object) => void } = {};
    const keyboardSpy = jest.spyOn(Keyboard, 'addListener').mockImplementation(((event: string, cb: (e: object) => void) => {
      if (event === 'keyboardWillShow' || event === 'keyboardDidShow') keyboardListeners.show = cb;
      if (event === 'keyboardWillHide' || event === 'keyboardDidHide') keyboardListeners.hide = cb;
      return { remove: () => {} };
    }) as unknown as typeof Keyboard.addListener);
    renderRouter(APP_DIR, { initialUrl: '/denemeler' });
    fireEvent.press(screen.getByTestId('exams-add'));
    fireEvent.press(screen.getByTestId('exam-day-yesterday'));
    expect(screen.getByTestId('exam-day-yesterday').props.accessibilityState).toMatchObject({ selected: true });
    expect(screen.getByTestId('exam-correct-turkce').props.returnKeyType).toBe('next');
    expect(screen.getByTestId('exam-wrong-biyoloji').props.returnKeyType).toBe('done');
    // The number pad has no return key, so a "‹ Önceki / Sonraki › / Bitti" bar is drawn right above
    // it while it is open (not an InputAccessoryView: that is not drawn inside the sheet).
    expect(screen.queryByTestId('exam-keyboard-bar')).toBeNull();
    act(() => keyboardListeners.show?.({ endCoordinates: { height: 300 } }));
    expect(screen.getByTestId('exam-keyboard-bar').props.style).toEqual(
      expect.arrayContaining([expect.objectContaining({ bottom: 300 })]),
    );
    expect(screen.getByLabelText('Sonraki kutu')).toBeTruthy();
    fireEvent.press(screen.getByTestId('exam-keyboard-done'));
    act(() => keyboardListeners.hide?.({}));
    expect(screen.queryByTestId('exam-keyboard-bar')).toBeNull();
    fireEvent(screen.getByTestId('exam-correct-turkce'), 'submitEditing');
    fireEvent.changeText(screen.getByTestId('exam-correct-turkce'), '8');
    fireEvent.press(screen.getByTestId('exam-save'));
    const { addDays, istanbulDayKey } = jest.requireActual('../domain/istanbul-day');
    expect(memory.exams[0].takenOn).toBe(addDays(istanbulDayKey(Date.now()), -1));
    keyboardSpy.mockRestore();
  });

  it.each([
    ['28', false, 1],
    ['2', false, 0],
    ['28', true, 0],
  ])('typing %s with screen reader=%s focuses the next field %i times', async (value, screenReader, calls) => {
    const checkReader = AccessibilityInfo.isScreenReaderEnabled;
    const readerWasMocked = jest.isMockFunction(checkReader);
    const originalCheck = readerWasMocked ? checkReader.getMockImplementation() : undefined;
    const reader = jest.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockResolvedValue(screenReader);
    let focus: jest.SpyInstance | undefined;
    try {
      renderRouter(APP_DIR, { initialUrl: '/deneme/yeni' });
      await act(async () => {});
      expect(reader).toHaveBeenCalled();

      const wrong = screen.UNSAFE_getAllByType(TextInput).find((input) => input.props.testID === 'exam-wrong-turkce');
      focus = jest.spyOn(wrong!.instance as TextInput, 'focus').mockImplementation(() => {});
      // The jest TextInput shares one focus mock between all inputs and tests.
      focus.mockClear();
      fireEvent.changeText(screen.getByTestId('exam-correct-turkce'), value);
      expect(screen.getByTestId('exam-correct-turkce').props.value).toBe(value);
      expect(focus).toHaveBeenCalledTimes(calls);
      if (calls > 0) expect(focus.mock.contexts[0]).toBe(wrong!.instance);
    } finally {
      focus?.mockRestore();
      if (originalCheck) reader.mockImplementation(originalCheck);
      else reader.mockRestore();
    }
  });

  it('chips name the choice they belong to', () => {
    renderRouter(APP_DIR, { initialUrl: '/deneme/yeni' });
    expect(screen.getByLabelText('Deneme türü: Branş')).toBeTruthy();
    expect(screen.getByLabelText('Sınav: AYT Sayısal')).toBeTruthy();
    expect(screen.getByLabelText('Deneme tarihi: Bugün')).toBeTruthy();
  });

  it('edit: the saved values are filled in; date, type and counts change, the analysis stays', () => {
    memory.exams = [TYT_E1];
    memory.marks = { e1: [{ sectionId: 'matematik', topicId: 'tyt.matematik.mutlak-deger', wrong: 3, blank: 0 }] };
    renderRouter(APP_DIR, { initialUrl: '/denemeler' });
    fireEvent.press(screen.getByTestId('exam-item-0'));
    fireEvent.press(screen.getByTestId('exam-edit'));
    expect(screen.getByTestId('exam-correct-turkce').props.value).toBe('30');
    expect(screen.getByTestId('exam-wrong-matematik').props.value).toBe('6');
    expect(screen.getByTestId('exam-total-net').props.children).toBe('57,5');
    fireEvent.changeText(screen.getByTestId('exam-wrong-turkce'), '0');
    fireEvent.press(screen.getByTestId('exam-prev-day'));
    fireEvent.press(screen.getByTestId('exam-save'));

    expect(memory.exams).toHaveLength(1);
    expect(memory.exams[0]).toMatchObject({ id: 'e1', takenOn: '2026-09-30', totalNet: 30 + 28.5, analysisDoneAt: 5 });
    expect(memory.marks.e1).toHaveLength(1);
    // Back on the detail screen with the new total.
    expect(screen.getByTestId('exam-detail-total').props.children).toBe('58,5');
  });

  it('edit: lowering the wrong count below the tagged topics drops them and asks for the analysis again', () => {
    memory.exams = [TYT_E1];
    memory.marks = { e1: [{ sectionId: 'matematik', topicId: 'tyt.matematik.mutlak-deger', wrong: 3, blank: 0 }] };
    renderRouter(APP_DIR, { initialUrl: '/deneme/e1' });
    fireEvent.press(screen.getByTestId('exam-edit'));
    fireEvent.changeText(screen.getByTestId('exam-wrong-matematik'), '1');
    fireEvent.press(screen.getByTestId('exam-save'));
    expect(memory.marks.e1).toEqual([]);
    expect(memory.exams[0].analysisDoneAt).toBeNull();
  });

  it('"o denemeden beri": time on the topic from the day of the last exam that missed it', () => {
    const studiedOn = (id: string, iso: string, minutes: number, topicId: string): CompletedSession => ({
      id,
      subjectId: 'matematik',
      topicId,
      startedAt: Date.parse(iso),
      endedAt: Date.parse(iso) + minutes * 60_000,
      pauses: [],
      durationMs: minutes * 60_000,
      source: 'timer',
    });
    memory.exams = [{ ...TYT_E1, id: 'e2', takenOn: '2026-10-04', createdAt: 2 }, TYT_E1];
    memory.marks = {
      e1: [{ sectionId: 'matematik', topicId: 'tyt.matematik.mutlak-deger', wrong: 3, blank: 0 }],
      e2: [{ sectionId: 'matematik', topicId: 'tyt.matematik.mutlak-deger', wrong: 1, blank: 0 }],
    };
    memory.sessions = [
      // 3 Oct: before the last exam that missed it (4 Oct), so not counted.
      studiedOn('s1', '2026-10-03T15:00:00Z', 50, 'tyt.matematik.mutlak-deger'),
      // 4 Oct 01:00 Istanbul (3 Oct 22:00 UTC): the exam day, counted.
      studiedOn('s2', '2026-10-03T22:00:00Z', 20, 'tyt.matematik.mutlak-deger'),
      studiedOn('s3', '2026-10-05T15:00:00Z', 65, 'tyt.matematik.mutlak-deger'),
      studiedOn('s4', '2026-10-05T17:00:00Z', 30, 'tyt.matematik.olasilik'),
    ];
    renderRouter(APP_DIR, { initialUrl: '/denemeler' });
    expect(screen.getByText('4 Y')).toBeTruthy();
    expect(screen.getByTestId('missed-since-tyt.matematik.mutlak-deger').props.children).toBe(
      '4 Ekim 2026 denemesinden beri 1 sa 25 dk çalıştın.',
    );
  });

  it('a single exam is one point with a hint', () => {
    memory.exams = [TYT_E1];
    renderRouter(APP_DIR, { initialUrl: '/denemeler' });
    expect(screen.getByTestId('exams-chart-caption').props.children).toBe(
      'Son deneme: 57,5 net. Bir deneme daha ekleyince eğilim görünür.',
    );
  });

  it('two exams show the change from the previous one', () => {
    memory.exams = [{ ...TYT_E1, id: 'e2', takenOn: '2026-10-04', totalNet: 62 }, TYT_E1];
    renderRouter(APP_DIR, { initialUrl: '/denemeler' });
    expect(screen.getByTestId('exams-chart-caption').props.children).toBe('Son deneme: 62 net · öncekinden +4,5');
    expect(screen.getByLabelText(/^Grafik\. 01\.10: 57,5, 04\.10: 62/)).toBeTruthy();
  });

  it('most-missed topic: one tap marks it for review, "Çalış" starts the timer on it', () => {
    memory.exams = [TYT_E1];
    memory.marks = { e1: [{ sectionId: 'matematik', topicId: 'tyt.matematik.mutlak-deger', wrong: 3, blank: 0 }] };
    renderRouter(APP_DIR, { initialUrl: '/denemeler' });
    expect(screen.getByTestId('missed-window').props.children).toBe('Konu işaretlediğin son 5 denemeye göre.');
    expect(screen.getByTestId('missed-since-tyt.matematik.mutlak-deger').props.children).toBe(
      '1 Ekim 2026 denemesinden beri bu konuda süre yok.',
    );
    fireEvent.press(screen.getByLabelText('Mutlak Değer: tekrar lazım'));
    expect(memory.topicStatuses['tyt.matematik.mutlak-deger']).toBe('review');
    expect(screen.getByTestId('missed-review-tyt.matematik.mutlak-deger').props.accessibilityState).toMatchObject({
      selected: true,
    });
    fireEvent.press(screen.getByLabelText('Mutlak Değer konusunda sayacı başlat'));
    expect(memory.active).toMatchObject({ subjectId: 'matematik', topicId: 'tyt.matematik.mutlak-deger' });
    expect(screen.getByTestId('timer-subject')).toBeTruthy();
  });

  it('analysis steppers say which topic they change', () => {
    memory.exams = [{ ...TYT_E1, analysisDoneAt: null }];
    renderRouter(APP_DIR, { initialUrl: '/analiz/e1' });
    fireEvent.press(screen.getByTestId('analysis-section-matematik'));
    fireEvent.press(screen.getByLabelText('Mutlak Değer'));
    fireEvent.press(screen.getByLabelText('Matematik: ayrıntıyı göster'));
    expect(screen.getByLabelText('Matematik: ayrıntıyı gizle')).toBeTruthy();
    expect(screen.getByLabelText('Mutlak Değer, Yanlış, artır')).toBeTruthy();
    expect(screen.getByLabelText('Mutlak Değer, Boş, azalt')).toBeTruthy();
  });

  it('LGS: own paper and wrong / 3, no YKS sections', () => {
    memory.profile = { ...ADULT_SAYISAL, examType: 'LGS', yksArea: null };
    renderRouter(APP_DIR, { initialUrl: '/deneme/yeni' });
    expect(screen.queryAllByTestId(/^exam-kind-/).map((el) => el.props.testID)).toEqual(['exam-kind-LGS']);
    expect(screen.getByTestId('exam-net-rule').props.children).toBe('Net = Doğru − Yanlış ÷ 3');
    fireEvent.changeText(screen.getByTestId('exam-correct-turkce'), '15');
    fireEvent.changeText(screen.getByTestId('exam-wrong-turkce'), '3');
    expect(screen.getByTestId('exam-net-turkce').props.children).toBe('14');
    expect(screen.queryByTestId('exam-correct-tarih')).toBeNull();
  });

  it('LGS form: the 0,01 rounding difference is explained under the total (V-06)', () => {
    memory.profile = { ...ADULT_SAYISAL, examType: 'LGS', yksArea: null };
    renderRouter(APP_DIR, { initialUrl: '/deneme/yeni' });
    // 9,67 + 4,33 + 6,67 + 5,67 + 9,67 + 10,33 = 46,34 on the rows; the total is 46,33.
    const fill = (id: string, correct: number, wrong: number) => {
      fireEvent.changeText(screen.getByTestId(`exam-correct-${id}`), String(correct));
      fireEvent.changeText(screen.getByTestId(`exam-wrong-${id}`), String(wrong));
    };
    fill('turkce', 10, 1);
    expect(screen.queryByTestId('exam-rounding')).toBeNull();
    fill('inkilap', 5, 2);
    fill('din', 7, 1);
    fill('yabanci_dil', 6, 1);
    fill('matematik', 10, 1);
    fill('fen', 11, 2);
    const rows = ['turkce', 'inkilap', 'din', 'yabanci_dil', 'matematik', 'fen'].map(
      (id) => screen.getByTestId(`exam-net-${id}`).props.children as string,
    );
    expect(rows).toEqual(['9,67', '4,33', '6,67', '5,67', '9,67', '10,33']);
    expect(screen.getByTestId('exam-total-net').props.children).toBe('46,33');
    expect(screen.getByTestId('exam-rounding').props.children).toBe(
      'Toplam net, yuvarlanmamış ders netlerinden hesaplanır; bu yüzden ders netlerinin toplamıyla arasında küçük bir fark olabilir.',
    );
    // Not while a row has an error (the total shows "–").
    fireEvent.changeText(screen.getByTestId('exam-wrong-fen'), '20');
    expect(screen.queryByTestId('exam-rounding')).toBeNull();
  });

  it('YKS form: quarters always add up, no rounding note', () => {
    renderRouter(APP_DIR, { initialUrl: '/deneme/yeni' });
    fireEvent.changeText(screen.getByTestId('exam-correct-turkce'), '30');
    fireEvent.changeText(screen.getByTestId('exam-wrong-turkce'), '5');
    expect(screen.queryByTestId('exam-rounding')).toBeNull();
  });

  it('"Diğer" exam type: no form, no add button', () => {
    memory.profile = { ...ADULT_SAYISAL, examType: 'DIGER', yksArea: null };
    renderRouter(APP_DIR, { initialUrl: '/denemeler' });
    expect(screen.getByTestId('exams-no-form')).toBeTruthy();
    expect(screen.queryByTestId('exams-add')).toBeNull();
  });
});

describe('goal, streak and "dünkü sen"', () => {
  const at = (iso: string) => Date.parse(iso);
  const session = (id: string, startIso: string, endIso: string, source: 'timer' | 'manual' = 'timer') => ({
    id,
    subjectId: 'fizik',
    topicId: null,
    startedAt: at(startIso),
    endedAt: at(endIso),
    pauses: [],
    durationMs: at(endIso) - at(startIso),
    source,
  });

  beforeEach(() => {
    memory.profile = ADULT_SAYISAL;
    jest.useFakeTimers();
    jest.setSystemTime(at('2026-10-07T09:00:00Z')); // Wednesday 12:00 Istanbul
    memory.sessions = [
      session('lw', '2026-09-30T07:00:00Z', '2026-09-30T07:30:00Z'), // last Wednesday
      session('mon', '2026-10-05T07:00:00Z', '2026-10-05T08:00:00Z'),
      session('tue', '2026-10-06T07:00:00Z', '2026-10-06T08:00:00Z'),
      session('tue-late', '2026-10-06T12:00:00Z', '2026-10-06T13:00:00Z'), // after "same time"
      session('wed', '2026-10-07T07:00:00Z', '2026-10-07T08:00:00Z', 'manual'),
    ];
  });

  it('home shows goal progress, streak and comparisons with own past', () => {
    memory.dailyGoal = 60;
    renderRouter(APP_DIR, { initialUrl: '/' });
    expect(screen.getByTestId('goal-progress').props.children).toBe('Bugünkü hedefini tutturdun.');
    expect(screen.getByTestId('streak').props.accessibilityLabel).toMatch(/^Seri: 3 gün\./);
    expect(screen.getByTestId('compare-yesterday').props.children).toBe('1 sa');
    expect(screen.getByTestId('compare-last-week').props.children).toBe('30 dk');
    expect(screen.getByTestId('compare-line')).toHaveTextContent(
      'Dün bu saate kadar 1 sa · Geçen hafta bu zamana kadar 30 dk',
    );
    expect(screen.getByTestId('today-parts').props.children).toBe('1 sa elle eklendi');
  });

  it("today's questions and manual time share one line under the total, with no loose separator", () => {
    memory.sessions = memory.sessions.map((s) => (s.id === 'wed' ? { ...s, questions: 73 } : s));
    const both = renderRouter(APP_DIR, { initialUrl: '/' });
    expect(screen.getByTestId('today-total').props.children).toBe('1 sa');
    expect(screen.getByTestId('today-parts').props.children).toBe('73 soru\u00a0· 1 sa elle eklendi');
    both.unmount();

    memory.sessions = memory.sessions.map((s) => (s.id === 'wed' ? { ...s, source: 'timer' } : s));
    const questions = renderRouter(APP_DIR, { initialUrl: '/' });
    expect(screen.getByTestId('today-parts').props.children).toBe('73 soru');
    questions.unmount();

    memory.sessions = [];
    renderRouter(APP_DIR, { initialUrl: '/' });
    expect(screen.queryByTestId('today-parts')).toBeNull();
  });

  /** The colour of the goal ring's first arc (the ring is hidden from screen readers). */
  const ringColour = () =>
    StyleSheet.flatten(screen.getByTestId('goal-ring-progress-right', { includeHiddenElements: true }).props.style)
      .borderBottomColor;

  it('the Bugün card: the ring and the goal line open the goal sheet; no "Değiştir" button', () => {
    memory.dailyGoal = 240;
    renderRouter(APP_DIR, { initialUrl: '/' });
    // The soft tint has its 1 pt edge in light mode too, so the card stands off the page.
    expect(StyleSheet.flatten(screen.getByTestId('today-card').props.style)).toMatchObject({
      backgroundColor: LIGHT.accentSoft,
      borderWidth: 1,
      borderColor: LIGHT.heroBorder,
    });
    expect(screen.getByTestId('today-total').props.children).toBe('1 sa');
    expect(screen.getByTestId('goal-progress').props.children).toBe('Hedef 4 sa · %25');
    expect(screen.queryByText('Değiştir')).toBeNull();
    expect(ringColour()).toBe(LIGHT.accent);
    // The track is the soft brand blue (`barSoft`), visible on the card also at 0 %.
    const track = screen
      .getByTestId('goal-ring-progress', { includeHiddenElements: true })
      .findAll((n) => typeof n.type === 'string' && StyleSheet.flatten(n.props.style)?.borderColor === LIGHT.barSoft);
    expect(track).toHaveLength(1);
    // The goal line is the control for screen readers: its words, then what a tap does.
    const line = screen.getByTestId('goal-edit');
    expect(line.props.accessibilityRole).toBe('button');
    expect(line.props.accessibilityLabel).toBe('Hedef 4 sa · %25');
    expect(line.props.accessibilityHint).toBe('Günlük hedefi değiştir');
    // A 13 pt line: its touch area reaches 44 pt above and below it.
    const slop = line.props.hitSlop as { top: number; bottom: number };
    expect(16 + slop.top + slop.bottom).toBeGreaterThanOrEqual(44);
    fireEvent.press(line);
    expect(screen.getByTestId('goal-sheet')).toBeTruthy();
    fireEvent.press(screen.getByTestId('goal-sheet-done'));
    expect(screen.queryByTestId('goal-sheet')).toBeNull();
    // A tap on the ring does the same; it is announced with the share reached.
    const ring = screen.getByTestId('goal-ring');
    expect(ring.props.accessibilityRole).toBe('button');
    expect(ring.props.accessibilityLabel).toBe('Günlük hedef');
    expect(ring.props.accessibilityValue).toEqual({ text: '%25' });
    expect(ring.props.accessibilityHint).toBe('Günlük hedefi değiştir');
    fireEvent.press(ring);
    expect(screen.getByTestId('goal-sheet')).toBeTruthy();
    fireEvent.press(screen.getByTestId('goal-preset-60'));
    fireEvent.press(screen.getByTestId('goal-sheet-done'));
    // Reached: the ring turns to the success colour.
    expect(screen.getByTestId('goal-progress').props.children).toBe('Bugünkü hedefini tutturdun.');
    expect(ringColour()).toBe(LIGHT.success);
  });

  it('the streak is a compact badge that says and opens the rest-day rule, without flame or loss language', () => {
    memory.dailyGoal = 60;
    renderRouter(APP_DIR, { initialUrl: '/' });
    const badge = screen.getByTestId('streak');
    expect(badge.props.accessibilityRole).toBe('link');
    expect(badge.props.accessibilityLabel).toBe('Seri: 3 gün. Haftada 1 dinlenme günü hakkın var.');
    expect(badge).toHaveTextContent('3 gün', { exact: true });
    // 18 pt text (15 pt font) in 4 pt padding: the touch area reaches 44 pt.
    expect(18 + 2 * 4 + badge.props.hitSlop.top + badge.props.hitSlop.bottom).toBeGreaterThanOrEqual(44);
    expect(screen.queryByText(/bozul|kaybet|kaçır/i)).toBeNull();
  });

  it('the first days show no comparison; later only the past that holds study time', () => {
    memory.sessions = [];
    const first = renderRouter(APP_DIR, { initialUrl: '/' });
    expect(screen.getByTestId('today-total').props.children).toBe('0 dk');
    expect(screen.queryByTestId('compare-line')).toBeNull();
    expect(screen.queryByText('Kendinle kıyas')).toBeNull();
    first.unmount();

    memory.sessions = [session('lw', '2026-09-30T07:00:00Z', '2026-09-30T07:30:00Z')]; // last Wednesday only
    renderRouter(APP_DIR, { initialUrl: '/' });
    expect(screen.getByTestId('compare-line')).toHaveTextContent('Geçen hafta bu zamana kadar 30 dk');
    expect(screen.queryByTestId('compare-yesterday')).toBeNull();
  });

  it('without a goal, the home card sets one in place (presets, 15 min steps, off)', () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    expect(screen.queryByTestId('streak')).toBeNull();
    fireEvent.press(screen.getByTestId('goal-set'));
    fireEvent.press(screen.getByTestId('goal-preset-180'));
    expect(memory.dailyGoal).toBe(180);
    fireEvent.press(screen.getByTestId('goal-sheet-plus'));
    expect(memory.dailyGoal).toBe(195);
    fireEvent.press(screen.getByTestId('goal-sheet-done'));
    expect(screen.queryByTestId('goal-sheet')).toBeNull();
    // Still on the timer screen, now with progress. No day met 3 sa 15 dk yet: no streak badge
    // (never a "0 gün").
    expect(screen.getByTestId('timer-start')).toBeTruthy();
    expect(screen.getByTestId('goal-progress').props.children).toBe('Hedef 3 sa 15 dk · %30');
    expect(screen.queryByTestId('streak')).toBeNull();
    fireEvent.press(screen.getByTestId('goal-edit'));
    fireEvent.press(screen.getByTestId('goal-sheet-off'));
    expect(memory.dailyGoal).toBeNull();
    fireEvent.press(screen.getByTestId('goal-sheet-done'));
    expect(screen.getByTestId('goal-set')).toBeTruthy();
  });

  it('settings still turn the goal on, change and off', () => {
    renderRouter(APP_DIR, { initialUrl: '/ayarlar' });
    fireEvent.press(screen.getByTestId('settings-goal-on'));
    expect(memory.dailyGoal).toBe(120);
    fireEvent.press(screen.getByTestId('settings-goal-plus'));
    expect(memory.dailyGoal).toBe(135);
    fireEvent.press(screen.getByTestId('settings-goal-off'));
    expect(memory.dailyGoal).toBeNull();
  });

  it('weekly summary: total, longest session, previous week', () => {
    memory.dailyGoal = 60;
    renderRouter(APP_DIR, { initialUrl: '/haftalik' });
    expect(screen.getByTestId('weekly-total').props.children).toBe('4 sa');
    expect(screen.getByText('Önceki hafta: 30 dk')).toBeTruthy();
    expect(screen.getByText('Hedefi tutturduğun gün: 3/7')).toBeTruthy();
    expect(screen.getByText('Elle eklenen: 1 sa')).toBeTruthy();
    fireEvent.press(screen.getByTestId('weekly-prev'));
    expect(screen.getByTestId('weekly-total').props.children).toBe('30 dk');
  });
});

describe('pomodoro mode', () => {
  beforeEach(() => {
    memory.profile = ADULT_SAYISAL;
  });

  /** Jumps the clock and lets the 1 s render interval fire once. */
  function jump(ms: number) {
    act(() => {
      jest.setSystemTime(Date.now() + ms);
      jest.advanceTimersByTime(1000);
    });
  }

  it('counts down the work block, switches to a break, and the break is not study time', () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByTestId('mode-pomodoro'));
    expect(memory.timerMode).toBe('pomodoro');
    expect(screen.getByText(/25 dk çalışma · 5 dk mola/)).toBeTruthy();
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    expect(memory.active?.pomodoro?.config.workMin).toBe(25);
    expect(screen.getByTestId('pomodoro-phase').props.children).toBe('Çalışma 1/4');
    const vibrate = jest.spyOn(Vibration, 'vibrate').mockImplementation(() => {});

    // Work block ends while the screen is open (tick by tick): one vibration.
    jump(25 * 60_000 - 2000);
    expect(screen.getByTestId('pomodoro-phase').props.children).toBe('Çalışma 1/4');
    act(() => jest.advanceTimersByTime(1000));
    expect(screen.getByTestId('pomodoro-phase').props.children).toBe('Kısa mola');
    expect(vibrate).toHaveBeenCalledTimes(1);

    // "Molayı geç" changes the phase without vibrating.
    jump(2 * 60_000);
    fireEvent.press(screen.getByTestId('pomodoro-skip'));
    expect(screen.getByTestId('pomodoro-phase').props.children).toBe('Çalışma 2/4');
    act(() => jest.advanceTimersByTime(1000));
    expect(vibrate).toHaveBeenCalledTimes(1);

    jump(60_000);
    fireEvent.press(screen.getByRole('button', { name: 'Bitir' }));

    const saved = memory.sessions[0];
    // ~25 + ~1 min of work; the ~2 min break is a stored pause of kind "break".
    expect(saved.durationMs).toBeGreaterThanOrEqual(26 * 60_000);
    expect(saved.durationMs).toBeLessThan(27 * 60_000);
    expect(saved.pauses.some((p) => p.kind === 'break')).toBe(true);
    vibrate.mockRestore();
  });

  it('no vibration for a phase change that happened while away (time jump)', () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByTestId('mode-pomodoro'));
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    const vibrate = jest.spyOn(Vibration, 'vibrate').mockImplementation(() => {});
    jump(27 * 60_000);
    expect(screen.getByTestId('pomodoro-phase').props.children).toBe('Kısa mola');
    expect(vibrate).not.toHaveBeenCalled();
    vibrate.mockRestore();
  });

  it('the pause button says "Duraklat" ("Mola" is the phase); the clock is read as the time left', () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByTestId('mode-pomodoro'));
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    jump(47_000);
    expect(screen.getByTestId('timer-clock').props.children).toBe('24:12');
    expect(screen.getByTestId('timer-clock').props.accessibilityLabel).toBe('24 dakika 12 saniye kaldı');
    expect(screen.queryByRole('button', { name: 'Mola' })).toBeNull();
    fireEvent.press(screen.getByRole('button', { name: 'Duraklat' }));
    expect(screen.getByTestId('timer-status').props.children).toBe('Duraklatıldı');
    fireEvent.press(screen.getByRole('button', { name: 'Devam' }));
    fireEvent.press(screen.getByRole('button', { name: 'Bitir' }));
    // The stopwatch keeps "Mola" and its digits (E2E reads them).
    fireEvent.press(screen.getByTestId('mode-stopwatch'));
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    expect(screen.getByRole('button', { name: 'Mola' })).toBeTruthy();
    expect(screen.getByTestId('timer-clock').props.accessibilityLabel).toBeUndefined();
  });

  it('settings change the pomodoro lengths within limits', () => {
    renderRouter(APP_DIR, { initialUrl: '/ayarlar' });
    // A preset is in use (the default 25/5): the single lengths are closed under "Ayrıntı".
    expect(screen.queryByTestId('settings-pomodoro-workMin-plus')).toBeNull();
    const details = screen.getByTestId('settings-pomodoro-details');
    expect(details.props.accessibilityState).toEqual({ expanded: false });
    fireEvent.press(details);
    expect(screen.getByTestId('settings-pomodoro-details').props.accessibilityState).toEqual({ expanded: true });
    fireEvent.press(screen.getByTestId('settings-pomodoro-workMin-plus'));
    expect(memory.pomodoroConfig.workMin).toBe(30);
    fireEvent.press(screen.getByTestId('settings-pomodoro-longEvery-minus'));
    expect(memory.pomodoroConfig.longEvery).toBe(3);
  });

  it('a pomodoro preset sets all four lengths; changing one leaves no preset selected', () => {
    renderRouter(APP_DIR, { initialUrl: '/ayarlar' });
    const selected = (id: string) => screen.getByTestId(`settings-pomodoro-preset-${id}`).props.accessibilityState?.selected;
    expect(selected('25-5')).toBe(true);
    expect(screen.getByTestId('settings-pomodoro-preset-50-10').props.accessibilityLabel).toBe('50 dakika çalışma, 10 dakika mola');
    fireEvent.press(screen.getByTestId('settings-pomodoro-preset-50-10'));
    expect(memory.pomodoroConfig).toEqual({ workMin: 50, shortBreakMin: 10, longBreakMin: 30, longEvery: 4 });
    expect([selected('25-5'), selected('50-10'), selected('90-15')]).toEqual([false, true, false]);
    fireEvent.press(screen.getByTestId('settings-pomodoro-preset-90-15'));
    expect(memory.pomodoroConfig).toEqual({ workMin: 90, shortBreakMin: 15, longBreakMin: 30, longEvery: 2 });
    fireEvent.press(screen.getByTestId('settings-pomodoro-details'));
    fireEvent.press(screen.getByTestId('settings-pomodoro-workMin-minus'));
    expect(memory.pomodoroConfig.workMin).toBe(85);
    expect([selected('25-5'), selected('50-10'), selected('90-15')]).toEqual([false, false, false]);
    fireEvent.press(screen.getByTestId('settings-pomodoro-preset-25-5'));
    expect(memory.pomodoroConfig).toEqual({ workMin: 25, shortBreakMin: 5, longBreakMin: 15, longEvery: 4 });
  });
});

describe('exam countdown', () => {
  beforeEach(() => {
    memory.profile = ADULT_SAYISAL;
    jest.useFakeTimers();
    jest.setSystemTime(Date.parse('2026-10-04T09:00:00Z'));
  });

  it('home shows the days left to the official YKS date, without "tahmini"', () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    // One muted line; read out as a sentence.
    expect(screen.getByTestId('countdown').props.children).toBe('YKS · 258 gün');
    expect(screen.getByTestId('countdown').props.accessibilityLabel).toBe('YKS’ye 258 gün');
    expect(screen.queryByTestId('countdown-info')).toBeNull();
    act(() => router.push('/ayarlar'));
    expect(screen.queryByText('tahmini')).toBeNull();
    expect(screen.getByTestId('settings-exam-date-info').props.children).toBe(
      'Bu tarih resmî sınav takviminden; değişirse buradan düzeltebilirsin.',
    );
  });

  it('home shows the days left to an estimated date (KPSS 2028) with "tahmini" and its link', () => {
    memory.profile = { ...ADULT_SAYISAL, examType: 'KPSS', yksArea: null };
    renderRouter(APP_DIR, { initialUrl: '/' });
    expect(screen.getByTestId('countdown').props.children).toBe('KPSS · 700 gün · tahmini');
    expect(screen.getByTestId('countdown').props.accessibilityLabel).toMatch(/ 700 gün, tahmini tarih$/);
    expect(screen.getByTestId('countdown-info')).toBeTruthy();
  });

  it('after the 2027 exam a date of their own goes back to the estimate', () => {
    jest.setSystemTime(Date.parse('2027-06-21T09:00:00Z'));
    memory.examDates.YKS = '2028-06-24';
    renderRouter(APP_DIR, { initialUrl: '/ayarlar' });
    expect(screen.getByTestId('settings-exam-date-reset')).toHaveTextContent('Tahmini tarihe dön');
    fireEvent.press(screen.getByTestId('settings-exam-date-reset'));
    expect(screen.getByTestId('settings-exam-date').props.children).toBe('17 Haziran 2028');
    expect(screen.getByText('tahmini')).toBeTruthy();
    expect(screen.getByTestId('settings-exam-date-info').props.children).toBe(
      'Bu tarih önceki yılların düzenine göre bir tahmindir; kesin tarih açıklanınca buradan düzeltebilirsin.',
    );
  });

  it('the student can set another date and go back to the official one', () => {
    renderRouter(APP_DIR, { initialUrl: '/ayarlar' });
    const invalid = 'Bugün ya da sonrası için GG.AA.YYYY biçiminde bir tarih gir.';
    const input = () => screen.getByTestId('settings-exam-date-input');
    expect(screen.getByTestId('settings-exam-date').props.children).toBe('19 Haziran 2027');
    // Saved as it is typed, no Kaydet button; an error only once the entry is finished.
    expect(screen.queryByTestId('settings-exam-date-save')).toBeNull();
    fireEvent.changeText(input(), '01.01.2020');
    expect(screen.getByText(invalid)).toBeTruthy();
    expect(memory.examDates.YKS).toBeUndefined();
    fireEvent.changeText(input(), '26.06');
    expect(screen.queryByText(invalid)).toBeNull();
    fireEvent(input(), 'blur');
    expect(screen.getByText(invalid)).toBeTruthy();
    fireEvent.changeText(input(), '26.06.202');
    expect(screen.queryByText(invalid)).toBeNull();
    expect(memory.examDates.YKS).toBeUndefined();
    fireEvent.changeText(input(), '26.06.2027');
    expect(memory.examDates.YKS).toBe('2027-06-26');
    expect(input().props.value).toBe('');
    expect(screen.getByTestId('settings-exam-date').props.children).toBe('26 Haziran 2027');
    expect(screen.getByText('senin girdiğin tarih')).toBeTruthy();
    // The tag says it is the student's date; the line about the built-in date is gone.
    expect(screen.queryByTestId('settings-exam-date-info')).toBeNull();
    expect(screen.getByTestId('settings-exam-date-reset')).toHaveTextContent('Resmî tarihe dön');
    fireEvent.press(screen.getByTestId('settings-exam-date-reset'));
    expect(memory.examDates.YKS).toBeUndefined();
    expect(screen.getByTestId('settings-exam-date').props.children).toBe('19 Haziran 2027');
    expect(screen.getByTestId('settings-exam-date-info').props.children).toBe(
      'Bu tarih resmî sınav takviminden; değişirse buradan düzeltebilirsin.',
    );
  });

  it('KPSS: the date line names the session the default date is for', () => {
    memory.profile = { ...ADULT_SAYISAL, examType: 'KPSS', yksArea: null };
    renderRouter(APP_DIR, { initialUrl: '/ayarlar' });
    expect(screen.getByTestId('settings-exam-date-info').props.children).toMatch(/^Bu tarih, bir sonraki KPSS Lisans \(B grubu\)/);
  });

  it('"Diğer" without a date says what one gives; its own date is removed, not reset to an estimate', () => {
    memory.profile = { ...ADULT_SAYISAL, examType: 'DIGER', yksArea: null };
    renderRouter(APP_DIR, { initialUrl: '/ayarlar' });
    expect(screen.getByTestId('settings-exam-date').props.children).toBe('Tarih yok');
    expect(screen.getByTestId('settings-exam-date-info').props.children).toBe(
      'Sınav tarihini girersen Sayaç ekranında geri sayım görünür.',
    );
    fireEvent.changeText(screen.getByTestId('settings-exam-date-input'), '01.07.2027');
    expect(memory.examDates.DIGER).toBe('2027-07-01');
    // There is no estimate to go back to.
    expect(screen.getByTestId('settings-exam-date-reset')).toHaveTextContent('Tarihi kaldır');
  });

  it('a custom date is shown on the home screen without "tahmini"', () => {
    memory.examDates.YKS = '2027-06-26';
    renderRouter(APP_DIR, { initialUrl: '/' });
    expect(screen.getByTestId('countdown').props.children).toBe('YKS · 265 gün');
    expect(screen.getByTestId('countdown').props.accessibilityLabel).toBe('YKS’ye 265 gün');
    expect(screen.queryByTestId('countdown-info')).toBeNull();
  });
});

describe('K-17: age declaration after deleting all data', () => {
  it('the under-15 record survives "delete all" and blocks a 15+ declaration', () => {
    const year = new Date().getUTCFullYear();
    renderRouter(APP_DIR, { initialUrl: '/' });
    onboardTo('LGS', year - 12);
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    expect(memory.youngestBirthYear).toBe(year - 12);
    act(() => router.push('/ayarlar'));
    fireEvent.press(screen.getByRole('button', { name: 'Tüm verileri sil' }));
    pressAlert('Evet, hepsini sil');
    expect(memory.profile).toBeNull();
    expect(memory.youngestBirthYear).toBe(year - 12);

    onboardTo('LGS', year - 20);
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    expect(memory.profile).toBeNull();
    expect(screen.getByTestId('onboarding-age-blocked')).toBeTruthy();

    // Same side of the threshold (still under 15) is accepted.
    fireEvent.press(screen.getByText(String(year - 13)));
    expect(screen.queryByTestId('onboarding-age-blocked')).toBeNull();
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    expect(memory.profile?.soloOnly).toBe(true);
  });

  it('birth years are part of the page; older ones one tap away; nothing pre-selected (K-15)', () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    const year = new Date().getUTCFullYear();
    onboardTo('KPSS', null);
    expect(screen.getByTestId(`birth-year-${year - 8}`)).toBeTruthy();
    expect(screen.getByTestId(`birth-year-${year - 30}`)).toBeTruthy();
    expect(screen.queryByTestId(`birth-year-${year - 31}`)).toBeNull();
    for (const age of [8, 14, 15, 18, 30]) {
      expect(screen.getByTestId(`birth-year-${year - age}`).props.accessibilityState).toMatchObject({ selected: false });
    }
    fireEvent.press(screen.getByTestId('birth-year-more'));
    expect(screen.queryByTestId('birth-year-more')).toBeNull();
    fireEvent.press(screen.getByTestId(`birth-year-${year - 45}`));
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    expect(memory.profile).toMatchObject({ birthYear: year - 45, examType: 'KPSS' });
  });

  it('2000 → nothing kept; delete; 2012 → kept; delete; 2000 → refused', () => {
    const year = new Date().getUTCFullYear();
    const deleteAll = () => {
      act(() => router.push('/ayarlar'));
      fireEvent.press(screen.getByRole('button', { name: 'Tüm verileri sil' }));
      pressAlert('Evet, hepsini sil');
    };
    const declare = (birthYear: number) => {
      onboardTo('KPSS', birthYear);
      fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    };
    renderRouter(APP_DIR, { initialUrl: '/' });
    declare(year - 26);
    expect(memory.profile?.soloOnly).toBe(false);
    expect(memory.youngestBirthYear).toBeNull();
    deleteAll();
    declare(year - 14);
    expect(memory.profile?.soloOnly).toBe(true);
    expect(memory.youngestBirthYear).toBe(year - 14);
    deleteAll();
    declare(year - 26);
    expect(memory.profile).toBeNull();
    expect(screen.getByTestId('onboarding-age-blocked').props.children).toBe(
      'Bu doğum yılı bu cihazda kaydedilemiyor. Seçimini kontrol edip yeniden dene.',
    );
  });

  it('an expired record is dropped at start', () => {
    memory.youngestBirthYear = new Date().getUTCFullYear() - 30; // certainly 15+ by now
    renderRouter(APP_DIR, { initialUrl: '/' });
    expect(memory.youngestBirthYear).toBeNull();
  });

  it('an adult profile keeps no record; settings show neither birth year nor age group', () => {
    memory.profile = ADULT_SAYISAL;
    renderRouter(APP_DIR, { initialUrl: '/ayarlar' });
    expect(memory.youngestBirthYear).toBeNull();
    expect(screen.queryByText('2000')).toBeNull();
    expect(screen.queryByText('Doğum yılı')).toBeNull();
    expect(screen.queryByText(/15 ve üstü|15 altı/)).toBeNull();
  });
});

describe('other screens render', () => {
  beforeEach(() => {
    memory.profile = {
      birthYear: 2008,
      examType: 'YKS',
      yksArea: 'esit_agirlik',
      soloOnly: false,
      createdAt: 0,
    };
  });

  it('exams', () => {
    memory.exams = [
      {
        id: 'e1',
        kind: 'TYT',
        scope: 'genel',
        bransSectionId: null,
        takenOn: '2026-10-01',
        totalNet: 30,
        createdAt: 1,
        analysisDoneAt: 1,
        scores: [{ sectionId: 'turkce', questions: 40, correct: 30, wrong: 0 }],
      },
    ];
    renderRouter(APP_DIR, { initialUrl: '/denemeler' });
    expect(screen.getByRole('button', { name: 'Deneme ekle' })).toBeTruthy();
    expect(screen.getByText('TYT genel deneme netleri')).toBeTruthy();
  });

  it('history', () => {
    renderRouter(APP_DIR, { initialUrl: '/gecmis' });
    expect(screen.getByText('Son 7 gün')).toBeTruthy();
  });

  it('new exam form computes the net live', () => {
    renderRouter(APP_DIR, { initialUrl: '/deneme/yeni' });
    // Each box names its section for screen readers (18 boxes on a TYT paper).
    fireEvent.changeText(screen.getByLabelText('Türkçe, Doğru'), '30');
    fireEvent.changeText(screen.getByLabelText('Türkçe, Yanlış'), '5');
    expect(screen.getAllByText('28,75').length).toBeGreaterThan(0);
  });

  it('settings: delete all data returns to onboarding', () => {
    renderRouter(APP_DIR, { initialUrl: '/ayarlar' });
  fireEvent.press(screen.getByRole('button', { name: 'Tüm verileri sil' }));
  pressAlert('Evet, hepsini sil');
    expect(memory.profile).toBeNull();
    expect(screen.getByText('Hazırlandığın sınav')).toBeTruthy();
  });

  it('settings: a delete that fails says so, keeps the profile and shows what is left; a retry works', () => {
    memory.sessions = [
      {
        id: 'a',
        subjectId: 'fizik',
        topicId: 'tyt.fizik.basinc',
        startedAt: Date.parse('2026-10-01T07:00:00Z'),
        endedAt: Date.parse('2026-10-01T07:45:00Z'),
        pauses: [],
        durationMs: 45 * 60_000,
        source: 'timer',
      },
    ];
    renderRouter(APP_DIR, { initialUrl: '/konular' });
    fireEvent.press(screen.getByTestId('topics-subject-fizik'));
    act(() => router.push('/ayarlar'));
    // The topics screen stays mounted under the settings.
    const topicTime = () => screen.queryByText('45 dk', { includeHiddenElements: true });
    expect(topicTime()).not.toBeNull();
    // The rows are deleted, then the settings are not.
    const wipe = jest
      .spyOn(jest.requireMock<typeof import('../storage/kv')>('../storage/kv'), 'wipeKeyValueStore')
      .mockImplementationOnce(() => {
        throw new Error('disk full');
      });
    try {
      fireEvent.press(screen.getByTestId('settings-delete-all'));
      pressAlert('Evet, hepsini sil');
      expect(lastAlert()).toMatchObject({
        title: 'Tüm verileri sil',
        message: 'Silme tamamlanamadı. Uygulamayı kapatıp aç, sonra yeniden dene.',
      });
      expect(memory.profile).not.toBeNull();
      expect(screen.getByTestId('settings-screen')).toBeTruthy();
      expect(screen.queryByTestId('topics-screen', { includeHiddenElements: true })).not.toBeNull();
      expect(topicTime()).toBeNull();

      fireEvent.press(screen.getByTestId('settings-delete-all'));
      pressAlert('Evet, hepsini sil');
      expect(memory.profile).toBeNull();
      expect(screen.getByText('Hazırlandığın sınav')).toBeTruthy();
    } finally {
      wipe.mockRestore();
    }
  });

  it('"Önce yedek al" in the delete dialog shares the backup and deletes nothing; deleting stays a choice of its own', async () => {
    memory.sessions = [
      {
        id: 'a',
        subjectId: 'fizik',
        topicId: null,
        startedAt: Date.parse('2026-10-01T07:00:00Z'),
        endedAt: Date.parse('2026-10-01T08:00:00Z'),
        pauses: [],
        durationMs: 3_600_000,
        source: 'timer',
      },
    ];
    renderRouter(APP_DIR, { initialUrl: '/ayarlar' });
    fireEvent.press(screen.getByRole('button', { name: 'Tüm verileri sil' }));
    const backupFirst = alertButton('Önce yedek al');
    await act(async () => {
      backupFirst();
    });
    expect(memory.shared).toHaveLength(1);
    expect(memory.shared[0].name).toMatch(/^etut-yedek-\d{4}-\d{2}-\d{2}\.json$/);
    expect(JSON.parse(memory.shared[0].content)).toMatchObject({ format: 'etut-yedek', sessions: [{ id: 'a' }] });
    expect(memory.lastBackupAt).not.toBeNull();
    // The share sheet does not tell whether the file was saved: the question comes back and says so.
    expect(systemAlert).toHaveBeenCalledTimes(2);
    expect(lastAlert().message).toMatch(
      /\n\nYedek dosyası hazırlandı\. Silmeden önce dosyayı bir yere kaydettiğinden emin ol; Etüt bunu kontrol edemez\.$/,
    );
    // Nothing deleted, the question still open.
    expect(memory.profile).not.toBeNull();
    expect(memory.sessions).toHaveLength(1);
    pressAlert('Evet, hepsini sil');
    expect(memory.profile).toBeNull();
  });
});

describe('subjects and papers follow the exam and YKS area', () => {
  const ids = (prefix: string) =>
    screen
      .queryAllByTestId(new RegExp(`^${prefix}`))
      .map((el) => String(el.props.testID).slice(prefix.length));

  it('Sayısal: no literature or foreign language on the timer, only TYT and AYT Sayısal papers', () => {
    memory.profile = ADULT_SAYISAL;
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByTestId('subjects-all'));
    const subjects = ids('subject-');
    expect(subjects).toEqual(expect.arrayContaining(['matematik', 'fizik', 'turkce', 'tarih']));
    expect(subjects).not.toContain('edebiyat');
    expect(subjects).not.toContain('yabanci_dil');
    act(() => router.push('/deneme/yeni'));
    expect(ids('exam-kind-')).toEqual(['TYT', 'AYT_SAY']);
  });

  it('settings change the area (not the birth year); the lists follow', () => {
    memory.profile = ADULT_SAYISAL;
    renderRouter(APP_DIR, { initialUrl: '/ayarlar' });
    fireEvent.press(screen.getByTestId('settings-yks-area-esit_agirlik'));
    fireEvent.press(screen.getByTestId('settings-exam-save'));
    expect(memory.profile).toEqual({ ...ADULT_SAYISAL, yksArea: 'esit_agirlik' });
    expect(screen.getByTestId('settings-exam-saved')).toBeTruthy();
    act(() => router.push('/'));
    // EA: the AYT subjects of the area first, TYT Fizik stays (behind "Tüm dersler"), no foreign language.
    expect(ids('subject-').slice(0, 5)).toEqual(['matematik', 'geometri', 'edebiyat', 'tarih', 'cografya']);
    fireEvent.press(screen.getByTestId('subjects-all'));
    expect(ids('subject-')).toContain('fizik');
    expect(ids('subject-')).not.toContain('yabanci_dil');
    act(() => router.push('/deneme/yeni'));
    expect(ids('exam-kind-')).toEqual(['TYT', 'AYT_EA']);
  });

  it('"Ders seç": six chips (the recent subjects, in list order) and "Tüm dersler" for the rest', () => {
    memory.profile = ADULT_SAYISAL;
    const studied = (id: string, subjectId: string, endedAt: number): CompletedSession => ({
      id,
      subjectId,
      topicId: null,
      startedAt: endedAt - 30 * 60_000,
      endedAt,
      pauses: [],
      durationMs: 30 * 60_000,
      source: 'timer',
    });
    const now = Date.now();
    memory.sessions = [studied('a', 'tarih', now - 2 * 86_400_000), studied('b', 'din', now - 86_400_000)];
    renderRouter(APP_DIR, { initialUrl: '/' });
    // Matematik (selected: first of the list), Tarih and Din (studied lately), topped up in list order.
    expect(ids('subject-')).toEqual(['matematik', 'geometri', 'fizik', 'kimya', 'tarih', 'din']);
    const more = screen.getByTestId('subjects-all');
    expect(more.props.accessibilityLabel).toBe('Tüm dersler');
    expect(more.props.accessibilityHint).toBe('5 ders daha gösterir');
    fireEvent.press(more);
    expect(ids('subject-')).toHaveLength(11);
    expect(screen.queryByTestId('subjects-all')).toBeNull();
    // The selected chip is filled with its subject colour (the name stays on it).
    fireEvent.press(screen.getByTestId('subject-felsefe'));
    const chip = screen.getByTestId('subject-felsefe');
    expect(chip.props.accessibilityState).toMatchObject({ selected: true });
    expect(StyleSheet.flatten(chip.props.style).backgroundColor).toBe(subjectColor('felsefe', LIGHT));
    expect(chip).toHaveTextContent('Felsefe');
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    expect(memory.active?.subjectId).toBe('felsefe');
  });

  it('a short list (LGS, 7 subjects) is shown whole, without "Tüm dersler"', () => {
    memory.profile = { ...ADULT_SAYISAL, examType: 'LGS', yksArea: null };
    renderRouter(APP_DIR, { initialUrl: '/' });
    expect(ids('subject-')).toHaveLength(7);
    expect(screen.queryByTestId('subjects-all')).toBeNull();
  });

  it('switching to a non-YKS exam drops the area', () => {
    memory.profile = ADULT_SAYISAL;
    renderRouter(APP_DIR, { initialUrl: '/ayarlar' });
    fireEvent.press(screen.getByTestId('settings-exam-type-KPSS'));
    fireEvent.press(screen.getByTestId('settings-exam-save'));
    expect(memory.profile).toMatchObject({ examType: 'KPSS', yksArea: null, birthYear: 2000, soloOnly: false });
  });

  it('charts keep a paper that already has exams after the area changed', () => {
    memory.profile = { ...ADULT_SAYISAL, yksArea: 'sozel' };
    memory.exams = [
      {
        id: 'old',
        kind: 'AYT_SAY',
        scope: 'genel',
        bransSectionId: null,
        takenOn: '2026-09-01',
        totalNet: 40,
        createdAt: 1,
        analysisDoneAt: 1,
        scores: [{ sectionId: 'matematik', questions: 40, correct: 40, wrong: 0 }],
      },
    ];
    renderRouter(APP_DIR, { initialUrl: '/denemeler' });
    expect(ids('exams-chart-kind-')).toEqual(['TYT', 'AYT_SOZ', 'AYT_SAY']);
  });
});

describe('first-use tips', () => {
  it('shown once after onboarding, three steps, then remembered', () => {
    memory.tipsSeen = false;
    memory.profile = ADULT_SAYISAL;
    renderRouter(APP_DIR, { initialUrl: '/' });
    expect(screen.getByTestId('tips-card')).toBeTruthy();
    fireEvent.press(screen.getByTestId('tips-next'));
    fireEvent.press(screen.getByTestId('tips-next'));
    expect(screen.queryByTestId('tips-skip')).toBeNull();
    fireEvent.press(screen.getByTestId('tips-done'));
    expect(memory.tipsSeen).toBe(true);
    expect(screen.queryByTestId('tips-card')).toBeNull();
  });

  it('not shown again', () => {
    memory.profile = ADULT_SAYISAL;
    renderRouter(APP_DIR, { initialUrl: '/' });
    expect(screen.queryByTestId('tips-card')).toBeNull();
  });
});

describe('accessibility text sizes (iOS Larger Text)', () => {
  // The same module instance the app uses; the jest preset reports fontScale 2 by default.
  const RN = jest.requireActual<typeof import('react-native')>('react-native');
  let dimensions: jest.SpyInstance | null = null;
  /** 1 = the default text size; iOS AX1…AX5 are about 1.8, 2.1, 2.6, 3.1 and 3.6. */
  function textSize(fontScale: number) {
    dimensions = jest.spyOn(RN.Dimensions, 'get').mockReturnValue({ width: 393, height: 852, scale: 3, fontScale });
  }
  afterEach(() => {
    dimensions?.mockRestore();
    dimensions = null;
  });

  type Node = ReturnType<typeof screen.getByTestId>;
  /** `flexDirection` of the laid-out views around a control, nearest first. */
  function directions(node: Node): string[] {
    const found: string[] = [];
    for (let n = node.parent; n !== null; n = n.parent) {
      const direction = typeof n.type === 'string' ? RN.StyleSheet.flatten(n.props.style)?.flexDirection : undefined;
      if (direction !== undefined) found.push(direction);
    }
    return found;
  }
  const contains = (node: Node, testID: string) => node.findAll((n) => n.props.testID === testID).length > 0;

  /**
   * A form sheet's content has no height of its own (react-native-screens leaves out `bottom: 0`)
   * and the library sizes the scroll view it finds to the sheet. As the sheet's root it fills the
   * sheet; nested in a padded `flex: 1` view it was set to the screen's frame (IOS-02: an empty
   * half-height sheet, text without margins).
   */
  function expectSheetRoot(testID: string) {
    const root = screen.getByTestId(testID);
    expect(root.type).toBe('RCTScrollView');
    const style = RN.StyleSheet.flatten(root.props.style) ?? {};
    expect(style.flex).toBeUndefined();
    expect(style.padding).toBeUndefined();
    expect(RN.StyleSheet.flatten(root.props.contentContainerStyle)).toMatchObject({ padding: 24 });
    // No laid-out view of the app between the sheet's route and its scroll view.
    let n = root.parent;
    while (n !== null && typeof n.type !== 'string') n = n.parent;
    expect(n === null || !RN.StyleSheet.flatten(n.props.style)?.padding).toBe(true);
  }

  it.each([1, 3])('text size %d: the daily goal sheet is one scroll view with the presets, the fine tune and Tamam (IOS-02)', (fontScale) => {
    textSize(fontScale);
    memory.profile = ADULT_SAYISAL;
    memory.dailyGoal = 120;
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByTestId('goal-edit'));
    expectSheetRoot('goal-sheet');
    const sheet = screen.getByTestId('goal-sheet');
    for (const id of ['goal-preset-60', 'goal-preset-360', 'goal-sheet-minus', 'goal-sheet-off', 'goal-sheet-done']) {
      expect(contains(sheet, id)).toBe(true);
    }
    fireEvent.press(screen.getByTestId('goal-preset-180'));
    expect(memory.dailyGoal).toBe(180);
    fireEvent.press(screen.getByTestId('goal-sheet-done'));
    expect(screen.queryByTestId('goal-sheet')).toBeNull();
  });

  it.each([
    [1, 'row'],
    [3, 'column'],
  ])('text size %d: a "Yakında" feature puts its symbol beside / above its text: %s', (fontScale, direction) => {
    textSize(fontScale);
    // The preview has no tab while the module is off (0.5.0): rendered on its own.
    render(<GroupsTeaser profile={ADULT_SAYISAL} />);
    for (const key of ['invite', 'live', 'weekly', 'cheers']) {
      const feature = screen.getByTestId(`groups-teaser-${key}`);
      expect(RN.StyleSheet.flatten(feature.props.style).flexDirection ?? 'column').toBe(direction);
    }
    // Above its symbol the text has the card's whole width: no `flex: 1` column beside it.
    const body = screen.getByText(/İstediğinde görünmez çalışırsın\./);
    let column = body.parent;
    while (column !== null && typeof column.type !== 'string') column = column.parent;
    expect(RN.StyleSheet.flatten(column?.props.style)?.flex).toBe(fontScale === 1 ? 1 : undefined);
  });

  it('first-use tips: the sheet is one scroll view with the step and Geç / İleri, stacked at large text (IOS-02)', () => {
    textSize(3);
    memory.tipsSeen = false;
    memory.profile = ADULT_SAYISAL;
    const scrollTo = jest.mocked(ScrollView.prototype.scrollTo);
    renderRouter(APP_DIR, { initialUrl: '/' });
    expectSheetRoot('tips-card');
    const card = screen.getByTestId('tips-card');
    for (const id of ['tips-step-title', 'tips-skip', 'tips-next']) expect(contains(card, id)).toBe(true);
    expect(directions(screen.getByTestId('tips-skip'))[0]).toBe('column');
    // Each step starts from the top of the sheet.
    scrollTo.mockClear();
    fireEvent.press(screen.getByTestId('tips-next'));
    expect(screen.getByTestId('tips-step-title').props.children).toBe('Uygulamadan çıkarsan');
    expect(scrollTo).toHaveBeenCalledWith({ y: 0, animated: false });
    // Swiping the sheet down is one more way out (the route goes; no button pressed).
    act(() => router.back());
    expect(screen.queryByTestId('tips-card')).toBeNull();
    expect(memory.tipsSeen).toBe(true);
  });

  it('"Tüm verileri sil" is the system alert: "Önce yedek al", Vazgeç, then the destructive delete', () => {
    memory.profile = ADULT_SAYISAL;
    renderRouter(APP_DIR, { initialUrl: '/ayarlar' });
    fireEvent.press(screen.getByTestId('settings-delete-all'));
    // The system alert scales with the text size by itself; its delete button is marked destructive.
    const { title, message, buttons } = lastAlert();
    expect(title).toBe('Tüm verileri sil');
    expect(message).toMatch(/^Çalışma kayıtların.*geri alınamaz\.\n\n15 yaş altı beyanı/);
    expect(buttons.map((b) => [b.text, b.style])).toEqual([
      ['Önce yedek al', undefined],
      ['Vazgeç', 'cancel'],
      ['Evet, hepsini sil', 'destructive'],
    ]);
    expect(memory.profile).not.toBeNull();
  });

  it.each([1, 3])('text size %d: the ‹ › week buttons stay on either side of the week, which wraps between them', (fontScale) => {
    textSize(fontScale);
    memory.profile = ADULT_SAYISAL;
    renderRouter(APP_DIR, { initialUrl: '/haftalik' });
    const prev = screen.getByTestId('weekly-prev');
    const next = screen.getByTestId('weekly-next');
    // Icon buttons do not clip at any size, so the row never stacks; the week's name takes the rest.
    expect(directions(prev)[0]).toBe('row');
    expect(directions(next)[0]).toBe('row');
    let row = next.parent;
    while (row !== null && typeof row.type !== 'string') row = row.parent;
    expect(row !== null && contains(row, 'weekly-prev')).toBe(true);
    const label = row?.findAll((n) => typeof n.type === 'string' && RN.StyleSheet.flatten(n.props.style)?.flex === 1) ?? [];
    expect(label).toHaveLength(1);
    // Named for screen readers by what they do (the arrows are only drawn).
    expect(prev.props.accessibilityLabel).toBe('Önceki hafta');
    expect(next.props.accessibilityLabel).toBe('Sonraki hafta');
  });

  /** Flattened style of the nearest laid-out row or column around a node. */
  function lineOf(node: Node) {
    for (let n = node.parent; n !== null; n = n.parent) {
      const style = typeof n.type === 'string' ? RN.StyleSheet.flatten(n.props.style) : undefined;
      if (style?.flexDirection !== undefined) return style;
    }
    return undefined;
  }

  it.each([1, 3])('text size %d: exam analysis hint and "Son işareti geri al" are side by side / stacked', (fontScale) => {
    textSize(fontScale);
    memory.profile = ADULT_SAYISAL;
    memory.exams = [
      {
        id: 'e1',
        kind: 'TYT',
        scope: 'genel',
        bransSectionId: null,
        takenOn: '2026-10-01',
        totalNet: 28.5,
        createdAt: 1,
        analysisDoneAt: null,
        scores: [{ sectionId: 'matematik', questions: 40, correct: 30, wrong: 6 }],
      },
    ];
    renderRouter(APP_DIR, { initialUrl: '/denemeler' });
    act(() => router.push('/analiz/e1'));
    fireEvent.press(screen.getByTestId('analysis-add-tyt.matematik.mutlak-deger'));
    let line = screen.getByTestId('analysis-undo-matematik').parent;
    while (line !== null && !contains(line, 'analysis-add-topic-matematik')) line = line.parent;
    while (line !== null && typeof line.type !== 'string') line = line.parent;
    const hint = RN.StyleSheet.flatten(screen.getByTestId('analysis-add-topic-matematik').props.style);
    const style = RN.StyleSheet.flatten(line?.props.style);
    expect(style.flexDirection ?? 'column').toBe(fontScale === 1 ? 'row' : 'column');
    // Side by side the line keeps the button's height without it, so the chips stay put.
    expect(style.minHeight).toBe(fontScale === 1 ? 44 : undefined);
    expect(hint.flex).toBe(fontScale === 1 ? 1 : undefined);
  });

  it('text size 1.3: "Dinlen" is never squeezed, − value + go to the next line; other steppers are as before', () => {
    textSize(1.3);
    memory.profile = ADULT_SAYISAL;
    renderRouter(APP_DIR, { initialUrl: '/plan' });
    const lines = (id: string) => {
      const found = [];
      for (let n = screen.getByTestId(id).parent; n !== null; n = n.parent) {
        const s = typeof n.type === 'string' ? RN.StyleSheet.flatten(n.props.style) : undefined;
        if (s?.flexDirection === 'row') found.push(s);
      }
      return found;
    };
    const [slot, line] = lines('plan-availability-0-rest');
    expect(slot).toMatchObject({ flexGrow: 1, flexShrink: 0 });
    expect(slot.flex).toBeUndefined();
    expect(line.flexWrap).toBe('wrap');
    act(() => router.push('/karne/matematik'));
    expect(lines('report-target-plus')[1].flexWrap).toBeUndefined();
  });

  it.each([1, 2])(
    'text size %d: label and value rows wrap at word boundaries instead of squeezing a word (IOS-04)',
    (fontScale) => {
      textSize(fontScale);
      memory.profile = ADULT_SAYISAL;
      // (The timer's countdown is one muted line of its own on 0.4.2: nothing beside it to squeeze it.)
      renderRouter(APP_DIR, { initialUrl: '/ayarlar' });
      const exam = screen.getByTestId('settings-exam-current');
      expect(lineOf(exam)).toMatchObject({ flexDirection: 'row', flexWrap: 'wrap' });
      expect(RN.StyleSheet.flatten(screen.getByText('Sınav').props.style).flex).toBeUndefined();
    },
  );

  it.each([
    [1, false],
    [2, true],
  ])('text size %d: a weekly subject row puts its share under the name: %s ("Mat/ema/tik", IOS-04)', (fontScale, under) => {
    jest.useFakeTimers();
    jest.setSystemTime(Date.parse('2026-10-07T09:00:00Z')); // Wednesday 12:00 Istanbul
    textSize(fontScale);
    memory.profile = ADULT_SAYISAL;
    memory.sessions = [
      {
        id: 'w1',
        subjectId: 'matematik',
        topicId: null,
        startedAt: Date.parse('2026-10-07T07:00:00Z'),
        endedAt: Date.parse('2026-10-07T07:30:00Z'),
        pauses: [],
        durationMs: 30 * 60_000,
        source: 'timer',
      },
    ];
    renderRouter(APP_DIR, { initialUrl: '/haftalik' });
    const row = screen.getByTestId('weekly-subject-matematik');
    const name = row.findAll((n) => typeof n.type === 'string' && n.props.children === 'Matematik')[0];
    // The laid-out view the name sits in (its column, inside the row).
    let column: Node | null = name.parent;
    while (column !== null && typeof column.type !== 'string') column = column.parent;
    expect(column).not.toBeNull();
    const inColumn = (column as Node).findAll((n) => typeof n.type === 'string' && n.props.children === '%100');
    expect(inColumn.length > 0).toBe(under);
    expect(row.findAll((n) => typeof n.type === 'string' && n.props.children === '%100')).toHaveLength(1);
  });

  it.each([
    [1, 'row'],
    [2, 'column'],
  ])('text size %d: Mola and Bitir, then the saved time and the goal ring, sit in a %s', (fontScale, direction) => {
    textSize(fontScale);
    jest.useFakeTimers();
    jest.setSystemTime(Date.parse('2026-10-07T09:00:00Z'));
    memory.profile = ADULT_SAYISAL;
    memory.dailyGoal = 60;
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    expect(directions(screen.getByTestId('timer-finish'))[0]).toBe(direction);
    act(() => {
      jest.setSystemTime(Date.now() + 2 * 60_000);
      jest.advanceTimersByTime(1000);
    });
    fireEvent.press(screen.getByRole('button', { name: 'Bitir' }));
    expect(directions(screen.getByTestId('goal-ring'))[0]).toBe(direction);
    // "Geri al" is at the end of the subject's line; at the large size on a line of its own, last.
    expect(directions(screen.getByTestId('finish-undo'))[0]).toBe('row');
    const summary = screen.getByTestId('finish-summary');
    const ids = summary
      .findAll((n) => typeof n.type === 'string' && typeof n.props.testID === 'string')
      .map((n) => n.props.testID as string);
    expect(ids.indexOf('finish-undo') < ids.indexOf('finish-questions-input')).toBe(fontScale === 1);
    // At any size VoiceOver reads the saved time as one element.
    expect(screen.getByTestId('timer-saved').props.accessibilityLabel).toBe('Kaydedildi: 2 dk');
    if (fontScale === 1) {
      // Its place stays when it goes, so the detail beside it does not wrap anew and move what is below.
      fireEvent(screen.getByTestId('finish-undo-slot'), 'layout', { nativeEvent: { layout: { width: 74, height: 36 } } });
      act(() => jest.advanceTimersByTime(UNDO_FINISH_MS + 1000));
      expect(screen.queryByTestId('finish-undo')).toBeNull();
      expect(StyleSheet.flatten(screen.getByTestId('finish-undo-slot').props.style)).toEqual({ width: 74 });
    }
  });

  it.each([
    [1, 'row'],
    [2, 'column'],
  ])('text size %d: a stepper keeps − value + in one row, with its label in a %s around it', (fontScale, direction) => {
    textSize(fontScale);
    memory.profile = ADULT_SAYISAL;
    memory.dailyGoal = 120;
    renderRouter(APP_DIR, { initialUrl: '/ayarlar' });
    // At large text the label gets its own line above − value +.
    expect(directions(screen.getByTestId('settings-goal-minus')).slice(0, 2)).toEqual(['row', direction]);
  });
});

describe('Örnek verilerle gez (demo mode)', () => {
  const year = new Date().getUTCFullYear();

  it('from onboarding: the profile is saved, Denemeler, Haftalık and Karne are full, the band shows; Çık empties them', async () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    onboardTo('YKS', year - 18, 'sayisal');
    // Same size and weight as Başla.
    expect(screen.getByTestId('onboarding-demo').props.style).toEqual(screen.getByTestId('onboarding-start').props.style);
    await act(async () => fireEvent.press(screen.getByTestId('onboarding-demo')));
    expect(memory.profile).toMatchObject({ examType: 'YKS', yksArea: 'sayisal', birthYear: year - 18 });
    expect(memory.sessions.length).toBeGreaterThan(0);

    act(() => router.push('/denemeler'));
    expect(screen.getAllByTestId('demo-banner').length).toBeGreaterThan(0);
    expect(screen.getByTestId('exam-item-0')).toBeTruthy();
    expect(screen.queryByTestId('exams-empty')).toBeNull();
    act(() => router.push('/haftalik'));
    expect(screen.queryByTestId('weekly-empty')).toBeNull();
    act(() => router.push('/karne/matematik'));
    expect(screen.getByTestId('report-total').props.children).not.toBe('0 dk');

    act(() => router.push('/denemeler'));
    fireEvent.press(screen.getAllByTestId('demo-exit')[0]);
    expect(screen.queryByTestId('demo-banner')).toBeNull();
    expect(screen.getByTestId('exams-empty')).toBeTruthy();
    expect(memory.sessions).toEqual([]);
    // The profile stays: only the example data went.
    expect(memory.profile).toMatchObject({ examType: 'YKS', birthYear: year - 18 });
  });

  it('settings: in and out; the band only in demo mode', async () => {
    memory.profile = ADULT_SAYISAL;
    renderRouter(APP_DIR, { initialUrl: '/ayarlar' });
    expect(screen.queryByTestId('demo-banner')).toBeNull();
    expect(screen.queryByTestId('settings-demo-exit')).toBeNull();
    await act(async () => fireEvent.press(screen.getByTestId('settings-demo-enter')));
    // It opens the timer on the example data.
    expect(screen.getByTestId('timer-start')).toBeTruthy();
    act(() => router.push('/ayarlar'));
    expect(screen.getAllByTestId('demo-banner').length).toBeGreaterThan(0);
    fireEvent.press(screen.getByTestId('settings-demo-exit'));
    expect(screen.queryByTestId('demo-banner')).toBeNull();
    expect(screen.getByTestId('settings-demo-enter')).toBeTruthy();
    expect(memory.sessions).toEqual([]);
  });

  it('system surfaces show the example data in demo mode and the real data again after leaving', async () => {
    memory.profile = ADULT_SAYISAL;
    memory.dailyGoal = 60;
    renderRouter(APP_DIR, { initialUrl: '/ayarlar' });
    await act(async () => fireEvent.press(screen.getByTestId('settings-demo-enter')));
    // The widget: the example goal (150 dk) and the example plan's next block.
    const demoWidget = memory.widget[0].props;
    expect(demoWidget.goalLine).not.toBeNull();
    expect(demoWidget.goalLine).not.toMatch(/1 sa|60 dk/);
    expect(demoWidget.nextBlockLine).not.toBeNull();
    // A block started from the example plan shows as a Live Activity (review notes, steps 3–4).
    await act(async () => fireEvent.press(screen.getByTestId('plan-block-start-0')));
    expect(memory.active).not.toBeNull();
    expect(memory.liveActivities).toHaveLength(1);
    expect(memory.liveActivityRecord?.sessionId).toBe(memory.active?.id);

    await act(async () => fireEvent.press(screen.getAllByTestId('demo-exit')[0]));
    expect(screen.queryByTestId('demo-banner')).toBeNull();
    expect(memory.active).toBeNull();
    // No session in the real data: the Live Activity ends; the widget shows the real day again.
    expect(memory.liveActivities).toEqual([]);
    expect(memory.liveActivityRecord).toBeNull();
    expect(memory.widget[0].props).not.toEqual(demoWidget);
    expect(memory.widget[0].props.total).toBe('0 dk');
    expect(memory.widget[0].props.goalLine).toMatch(/1 sa|60 dk/);
  });

  it('a running timer of their own: "Örnek verilerle gez" is refused with a short note', async () => {
    memory.profile = ADULT_SAYISAL;
    const { startSession } = jest.requireActual('../domain/timer');
    memory.active = startSession('own', 'fizik', Date.now() - 60_000);
    renderRouter(APP_DIR, { initialUrl: '/ayarlar' });
    await act(async () => fireEvent.press(screen.getByTestId('settings-demo-enter')));
    expect(screen.getByTestId('settings-demo-timer-running').props.children).toBe(
      'Sayaç çalışırken örnek verilere geçilemez. Önce oturumunu bitir.',
    );
    expect(screen.queryByTestId('demo-banner')).toBeNull();
    expect(memory.active?.id).toBe('own');
  });

  it('settings: a failed switch says so; the message goes when a retry works', async () => {
    memory.profile = ADULT_SAYISAL;
    mockDemo.fails = true;
    renderRouter(APP_DIR, { initialUrl: '/ayarlar' });
    expect(screen.queryByTestId('settings-demo-failed')).toBeNull();
    await act(async () => fireEvent.press(screen.getByTestId('settings-demo-enter')));
    expect(screen.getByTestId('settings-demo-failed').props.children).toBe(
      'Örnek veriler açılamadı. Kendi kayıtların değişmedi; yeniden dene.',
    );
    expect(screen.queryByTestId('demo-banner')).toBeNull();
    // A retry refused for another reason shows that reason only.
    const { startSession } = jest.requireActual('../domain/timer');
    memory.active = startSession('own', 'fizik', Date.now() - 60_000);
    await act(async () => fireEvent.press(screen.getByTestId('settings-demo-enter')));
    expect(screen.queryByTestId('settings-demo-failed')).toBeNull();
    expect(screen.getByTestId('settings-demo-timer-running')).toBeTruthy();
    memory.active = null;
    mockDemo.fails = false;
    await act(async () => fireEvent.press(screen.getByTestId('settings-demo-enter')));
    expect(screen.getByTestId('timer-start')).toBeTruthy();
    act(() => router.push('/ayarlar'));
    fireEvent.press(screen.getByTestId('settings-demo-exit'));
    expect(screen.queryByTestId('settings-demo-failed')).toBeNull();
    expect(screen.queryByTestId('settings-demo-timer-running')).toBeNull();
  });

  it('from onboarding: a failed switch is told in an alert; the profile and answers are saved and the app opens', async () => {
    mockDemo.fails = true;
    renderRouter(APP_DIR, { initialUrl: '/' });
    onboardTo('YKS', year - 18, 'sayisal');
    await act(async () => fireEvent.press(screen.getByTestId('onboarding-demo')));
    expect(systemAlert).toHaveBeenCalledTimes(1);
    expect(lastAlert()).toMatchObject({
      title: 'Örnek veriler',
      message: 'Örnek veriler açılamadı. Kendi kayıtların değişmedi; yeniden dene.',
      buttons: [{ text: 'Tamam' }],
    });
    expect(memory.profile).toMatchObject({ examType: 'YKS', yksArea: 'sayisal', birthYear: year - 18 });
    expect(screen.queryByTestId('onboarding-screen')).toBeNull();
    expect(screen.getByTestId('timer-start')).toBeTruthy();
    expect(screen.queryByTestId('demo-banner')).toBeNull();
  });

  it('backup is off in demo mode; "delete all" leaves demo mode and keeps the profile', async () => {
    memory.profile = ADULT_SAYISAL;
    renderRouter(APP_DIR, { initialUrl: '/ayarlar' });
    await act(async () => fireEvent.press(screen.getByTestId('settings-demo-enter')));
    act(() => router.push('/yedek'));
    expect(screen.getByTestId('backup-demo-disabled').props.children).toBe('Örnek modda yedek alınmaz.');
    for (const id of ['backup-export', 'backup-import', 'csv-sessions', 'csv-exams']) {
      expect(screen.getByTestId(id).props.accessibilityState.disabled).toBe(true);
    }
    fireEvent.press(screen.getByTestId('backup-export'));
    expect(memory.shared).toEqual([]);

    await act(async () => router.push('/ayarlar'));
    expect(screen.queryByRole('button', { name: 'Tüm verileri sil' })).toBeNull();
    fireEvent.press(screen.getByRole('button', { name: 'Örnek verileri sil ve örnek moddan çık' }));
    // It says what happens in demo mode: the example data goes, the student's own stays.
    expect(lastAlert().title).toBe('Örnek verileri sil ve örnek moddan çık');
    expect(lastAlert().message).toBe(
      'Örnek veriler bu cihazdan silinir ve kendi kayıtlarına dönersin. Kendi kayıtların silinmez.',
    );
    expect(lastAlert().message).not.toMatch(/profilin|geri alınamaz/);
    // "Önce yedek al" is refused too: the example data must not leave as a real-looking backup.
    await act(async () => pressAlert('Önce yedek al'));
    expect(memory.shared).toEqual([]);
    expect(lastAlert().message).toMatch(/Örnek modda yedek alınmaz\.$/);
    pressAlert('Evet, örnek verileri sil');
    expect(screen.queryByTestId('demo-banner')).toBeNull();
    expect(memory.profile).toEqual(ADULT_SAYISAL);
    expect(screen.getByTestId('settings-demo-enter')).toBeTruthy();
    // Out of demo mode the row is the real one again.
    expect(screen.getByRole('button', { name: 'Tüm verileri sil' })).toBeTruthy();
  });

  it('the exam and area are not changed in demo mode: the choices are off, with a short note', async () => {
    memory.profile = ADULT_SAYISAL;
    renderRouter(APP_DIR, { initialUrl: '/ayarlar' });
    await act(async () => fireEvent.press(screen.getByTestId('settings-demo-enter')));
    act(() => router.push('/ayarlar'));
    expect(screen.getByTestId('settings-exam-demo-locked').props.children).toBe(
      'Örnek modda sınav ve alan değiştirilmez; önce örnek moddan çık.',
    );
    for (const id of ['settings-exam-type-LGS', 'settings-yks-area-sozel', 'settings-exam-save']) {
      expect(screen.getByTestId(id).props.accessibilityState.disabled).toBe(true);
    }
    fireEvent.press(screen.getByTestId('settings-exam-type-LGS'));
    fireEvent.press(screen.getByTestId('settings-exam-save'));
    expect(memory.profile).toEqual(ADULT_SAYISAL);
    expect(screen.queryByTestId('settings-exam-saved')).toBeNull();

    fireEvent.press(screen.getByTestId('settings-demo-exit'));
    expect(screen.queryByTestId('settings-exam-demo-locked')).toBeNull();
    expect(screen.getByTestId('settings-exam-type-LGS').props.accessibilityState.disabled).toBeFalsy();
  });
});

describe('empty states', () => {
  beforeEach(() => {
    memory.profile = ADULT_SAYISAL;
  });

  it.each([
    ['/gecmis', 'history-empty'],
    ['/denemeler', 'exams-empty'],
    ['/haftalik', 'weekly-empty'],
    ['/konular', 'topics-empty'],
  ])('%s explains what will appear', (url, id) => {
    renderRouter(APP_DIR, { initialUrl: url });
    expect(screen.getByTestId(id)).toBeTruthy();
  });

  it('the empty exam list has its own add button (the top one is out of sight down there)', () => {
    renderRouter(APP_DIR, { initialUrl: '/denemeler' });
    expect(screen.getByRole('button', { name: 'İlk denemeni ekle' })).toBeTruthy();
    fireEvent.press(screen.getByTestId('exams-empty-action'));
    expect(screen.getByTestId('exam-kind-TYT')).toBeTruthy();
  });

  it('no exam form ("Diğer"): the empty card offers no add button', () => {
    memory.profile = { ...ADULT_SAYISAL, examType: 'DIGER', yksArea: null };
    renderRouter(APP_DIR, { initialUrl: '/denemeler' });
    expect(screen.getByTestId('exams-empty')).toBeTruthy();
    expect(screen.queryByTestId('exams-empty-action')).toBeNull();
  });

  it('before the first exam Denemeler shows no charts, target form or list title', () => {
    renderRouter(APP_DIR, { initialUrl: '/denemeler' });
    expect(screen.getByTestId('exams-add')).toBeTruthy();
    expect(screen.queryByTestId('trend-target-input')).toBeNull();
    expect(screen.queryByText('Tüm denemeler')).toBeNull();
    expect(screen.queryByText('En çok yanlış yaptığın 5 konu')).toBeNull();
  });

  it('an empty week leads to the timer; a past week does not', () => {
    renderRouter(APP_DIR, { initialUrl: '/haftalik' });
    fireEvent.press(screen.getByTestId('weekly-prev'));
    expect(screen.getByTestId('weekly-empty')).toBeTruthy();
    expect(screen.queryByTestId('weekly-empty-action')).toBeNull();
    fireEvent.press(screen.getByTestId('weekly-next'));
    fireEvent.press(screen.getByTestId('weekly-empty-action'));
    expect(screen.getByTestId('timer-start')).toBeTruthy();
  });
});

describe('share card', () => {
  it('daily and weekly card with study numbers only, shared as an image', async () => {
    memory.profile = ADULT_SAYISAL;
    const now = Date.now();
    memory.sessions = [
      {
        id: 's1',
        subjectId: 'fizik',
        topicId: null,
        startedAt: now - 2 * 3_600_000,
        endedAt: now - 3_600_000,
        pauses: [],
        durationMs: 3_600_000,
        source: 'timer',
      },
    ];
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByTestId('open-share'));
    expect(screen.getByText('Bugünkü çalışmam')).toBeTruthy();
    // No birth year, exam type or area on the card.
    expect(screen.queryByText(/2000|Sayısal|YKS/)).toBeNull();
    fireEvent.press(screen.getByTestId('share-period-week'));
    expect(screen.getByText('Bu haftaki çalışmam')).toBeTruthy();
    fireEvent.press(screen.getByTestId('share-theme-dark'));
    await act(async () => {
      fireEvent.press(screen.getByTestId('share-card-share'));
    });
    expect(memory.sharedImages).toEqual([{ uri: '/tmp/etut-card.png', name: expect.stringMatching(/^etut-calisma-\d{4}-\d{2}-\d{2}\.png$/) }]);
  });

  it('0 dk: Paylaş is off and says why; the card holds no call to action; the file is named by the Istanbul day', async () => {
    memory.profile = ADULT_SAYISAL;
    jest.useFakeTimers();
    jest.setSystemTime(Date.parse('2026-10-07T21:30:00Z')); // 8 Oct 00:30 Istanbul
    // Studied on Wednesday 7 October (Istanbul), nothing yet on Thursday.
    memory.sessions = [
      {
        id: 's1',
        subjectId: 'fizik',
        topicId: null,
        startedAt: Date.parse('2026-10-07T18:00:00Z'),
        endedAt: Date.parse('2026-10-07T18:30:00Z'),
        pauses: [],
        durationMs: 30 * 60_000,
        source: 'timer',
      },
    ];
    renderRouter(APP_DIR, { initialUrl: '/paylas' });
    const button = () => screen.getByTestId('share-card-share');
    expect(button().props.accessibilityState).toMatchObject({ disabled: true });
    expect(screen.getByTestId('share-nothing').props.children).toBe(
      'Paylaşmak için bu dönemde en az 1 dakika çalışmış olmalısın.',
    );
    expect(button().props.accessibilityHint).toBe('Paylaşmak için bu dönemde en az 1 dakika çalışmış olmalısın.');
    expect(screen.getByText('Bu dönemde kayıtlı çalışma yok.')).toBeTruthy();
    expect(screen.queryByText(/başlat/i)).toBeNull();
    await act(async () => {
      fireEvent.press(button());
    });
    expect(memory.sharedImages).toEqual([]);

    // This week has the 30 minutes: the button is on and the image is named by today (Istanbul).
    fireEvent.press(screen.getByTestId('share-period-week'));
    expect(screen.queryByTestId('share-nothing')).toBeNull();
    expect(button().props.accessibilityState).toMatchObject({ disabled: false });
    await act(async () => {
      fireEvent.press(button());
    });
    expect(memory.sharedImages).toEqual([{ uri: '/tmp/etut-card.png', name: 'etut-calisma-2026-10-08.png' }]);
  });

  it('"Kartı paylaş" on Haftalık özet opens the weekly card, not an empty "Bugün"', () => {
    memory.profile = ADULT_SAYISAL;
    jest.setSystemTime(Date.parse('2026-10-07T21:30:00Z')); // Thursday 8 Oct 00:30 Istanbul
    // Studied on Wednesday, nothing yet today.
    memory.sessions = [
      {
        id: 's1',
        subjectId: 'fizik',
        topicId: null,
        startedAt: Date.parse('2026-10-07T18:00:00Z'),
        endedAt: Date.parse('2026-10-07T18:30:00Z'),
        pauses: [],
        durationMs: 30 * 60_000,
        source: 'timer',
      },
    ];
    renderRouter(APP_DIR, { initialUrl: '/haftalik' });
    fireEvent.press(screen.getByTestId('weekly-share'));
    expect(screen.getByText('Bu haftaki çalışmam')).toBeTruthy();
    expect(screen.getByTestId('share-period-week').props.accessibilityState).toMatchObject({ selected: true });
    expect(screen.getByTestId('share-card-share').props.accessibilityState).toMatchObject({ disabled: false });
    expect(screen.queryByTestId('share-nothing')).toBeNull();
  });

  it('under 15 (solo) the card is not offered and its screen does not open (ADR-001)', () => {
    memory.profile = { birthYear: new Date().getUTCFullYear() - 12, examType: 'LGS', yksArea: null, soloOnly: true, createdAt: 0 };
    renderRouter(APP_DIR, { initialUrl: '/' });
    expect(screen.queryByTestId('open-share')).toBeNull();
    renderRouter(APP_DIR, { initialUrl: '/paylas' });
    expect(screen.queryByTestId('share-screen')).toBeNull();
    expect(screen.getByTestId('timer-screen')).toBeTruthy();
  });
});

describe('"Geçen haftan" on the timer screen', () => {
  const studied = (id: string, subjectId: string, startIso: string, minutes: number): CompletedSession => ({
    id,
    subjectId,
    topicId: null,
    startedAt: Date.parse(startIso),
    endedAt: Date.parse(startIso) + minutes * 60_000,
    pauses: [],
    durationMs: minutes * 60_000,
    source: 'timer',
  });
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(Date.parse('2026-10-05T07:00:00Z')); // Monday 10:00 Istanbul
    memory.profile = ADULT_SAYISAL;
    memory.dailyGoal = 60;
    memory.sessions = [
      studied('before', 'fizik', '2026-09-22T07:00:00Z', 180),
      studied('w1', 'matematik', '2026-09-29T07:00:00Z', 90),
      studied('w2', 'fizik', '2026-10-04T07:00:00Z', 30),
      studied('today', 'kimya', '2026-10-05T05:00:00Z', 20),
    ];
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('on Monday, below Başla: total, difference, goal days, top subject', () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    const card = within(screen.getByTestId('last-week-card'));
    expect(card.getByText('Geçen haftan')).toBeTruthy();
    expect(card.getByTestId('last-week-total').props.children).toBe('2 sa');
    expect(card.getByTestId('last-week-change').props.children).toBe('Önceki haftadan 1 sa az');
    expect(card.getByTestId('last-week-goal-days').props.children).toBe('Hedefi tutturduğun gün: 1/7');
    expect(card.getByTestId('last-week-subject').props.children).toBe('En çok çalıştığın ders: Matematik');
    const tree = JSON.stringify(screen.toJSON());
    expect(tree.indexOf('"last-week-card"')).toBeGreaterThan(tree.indexOf('"timer-start"'));
  });

  it('a goal that was met on no day: no goal line', () => {
    memory.dailyGoal = 600;
    renderRouter(APP_DIR, { initialUrl: '/' });
    expect(screen.getByTestId('last-week-total')).toBeTruthy();
    expect(screen.queryByTestId('last-week-goal-days')).toBeNull();
  });

  it('no goal and an empty week before: neither line; not on Wednesday', () => {
    memory.dailyGoal = null;
    memory.sessions = memory.sessions.filter((s) => s.id !== 'before');
    const { unmount } = renderRouter(APP_DIR, { initialUrl: '/' });
    expect(screen.getByTestId('last-week-card')).toBeTruthy();
    expect(screen.queryByTestId('last-week-change')).toBeNull();
    expect(screen.queryByTestId('last-week-goal-days')).toBeNull();
    unmount();
    jest.setSystemTime(Date.parse('2026-10-07T07:00:00Z'));
    renderRouter(APP_DIR, { initialUrl: '/' });
    expect(screen.getByTestId('timer-start')).toBeTruthy();
    expect(screen.queryByTestId('last-week-card')).toBeNull();
  });

  it('"Kapat" hides it for that week, also after a restart; the next week has its own', () => {
    const { unmount } = renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByTestId('last-week-close'));
    expect(screen.queryByTestId('last-week-card')).toBeNull();
    expect(mockClosedWeek.value).toBe('2026-09-28');
    unmount();
    const again = renderRouter(APP_DIR, { initialUrl: '/' });
    expect(screen.queryByTestId('last-week-card')).toBeNull();
    again.unmount();
    jest.setSystemTime(Date.parse('2026-10-12T07:00:00Z'));
    renderRouter(APP_DIR, { initialUrl: '/' });
    expect(screen.getByTestId('last-week-total').props.children).toBe('20 dk');
  });

  it('not while a session runs', () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByTestId('timer-start'));
    expect(screen.getByTestId('timer-card')).toBeTruthy();
    expect(screen.queryByTestId('last-week-card')).toBeNull();
  });

  it('under 15 (solo): the card without the share button', () => {
    memory.profile = { birthYear: 2014, examType: 'LGS', yksArea: null, soloOnly: true, createdAt: 0 };
    renderRouter(APP_DIR, { initialUrl: '/' });
    expect(screen.getByTestId('last-week-card')).toBeTruthy();
    expect(screen.getByTestId('last-week-close')).toBeTruthy();
    expect(screen.queryByTestId('last-week-share')).toBeNull();
  });

  it('not with example data (demo mode), though that has a last week too', async () => {
    renderRouter(APP_DIR, { initialUrl: '/ayarlar' });
    await act(async () => fireEvent.press(screen.getByTestId('settings-demo-enter')));
    act(() => router.push('/'));
    expect(screen.getAllByTestId('demo-banner').length).toBeGreaterThan(0);
    const lastWeekFrom = Date.parse('2026-09-27T21:00:00Z');
    expect(
      memory.sessions.some((s) => s.startedAt >= lastWeekFrom && s.startedAt < lastWeekFrom + 7 * 86_400_000),
    ).toBe(true);
    expect(screen.getByTestId('timer-start')).toBeTruthy();
    expect(screen.queryByTestId('last-week-card')).toBeNull();
  });

  it('"Kartı paylaş" opens the card of last week: its total and dates, no streak', () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByTestId('last-week-share'));
    expect(screen.getByTestId('share-period-lastweek').props.accessibilityState).toMatchObject({ selected: true });
    const label = () => screen.getByTestId('share-card-preview').props.accessibilityLabel as string;
    expect(label()).toContain('Geçen haftaki çalışmam, 28 Eylül 2026 – 4 Ekim 2026, Toplam çalışma, 2 sa,');
    expect(label()).not.toContain('Seri');
    expect(screen.getByTestId('share-card-share').props.accessibilityState).toMatchObject({ disabled: false });
    // This week's card is untouched by the longer read.
    fireEvent.press(screen.getByTestId('share-period-week'));
    expect(label()).toContain('Bu haftaki çalışmam, 5 Ekim 2026 – 11 Ekim 2026, Toplam çalışma, 20 dk,');
  });
});

describe('backup and restore', () => {
  const session = (id: string): CompletedSession => ({
    id,
    subjectId: 'kimya',
    topicId: null,
    startedAt: Date.parse('2026-10-01T07:00:00Z'),
    endedAt: Date.parse('2026-10-01T08:00:00Z'),
    pauses: [],
    durationMs: 3_600_000,
    source: 'timer',
  });

  it('exports every record to a versioned JSON file', async () => {
    memory.profile = ADULT_SAYISAL;
    memory.sessions = [session('a')];
    renderRouter(APP_DIR, { initialUrl: '/yedek' });
    await act(async () => {
      fireEvent.press(screen.getByTestId('backup-export'));
    });
    expect(memory.shared).toHaveLength(1);
    expect(memory.shared[0].name).toMatch(/^etut-yedek-\d{4}-\d{2}-\d{2}\.json$/);
    const file = JSON.parse(memory.shared[0].content);
    expect(file).toMatchObject({ format: 'etut-yedek', schemaVersion: 3, sessions: [{ id: 'a' }] });
    expect(screen.getByTestId('backup-message')).toBeTruthy();
  });

  it('merge import twice adds the missing records once (idempotent)', async () => {
    memory.profile = ADULT_SAYISAL;
    memory.sessions = [session('a')];
    renderRouter(APP_DIR, { initialUrl: '/yedek' });
    await act(async () => {
      fireEvent.press(screen.getByTestId('backup-export'));
    });
    const exported = JSON.parse(memory.shared[0].content);
    memory.pickText = JSON.stringify({ ...exported, sessions: [...exported.sessions, session('b')] });
    for (let i = 0; i < 2; i++) {
      await act(async () => {
        fireEvent.press(screen.getByTestId('backup-import'));
      });
      expect(screen.getByTestId('backup-preview-counts').props.children).toBe(
        'Yedekte 2 çalışma kaydı, 0 deneme ve 0 konu işareti var.',
      );
      fireEvent.press(screen.getByTestId('backup-confirm'));
    }
    expect(memory.sessions.map((s) => s.id).sort()).toEqual(['a', 'b']);
    expect(screen.getByTestId('backup-message').props.children).toBe(
      'Yüklendi. Şu an 2 çalışma kaydı, 0 deneme ve 0 konu işareti var.',
    );
  });

  it('a session recorded with the clock reset to 2001 does not cost the backup: left out and told', async () => {
    const old = { ...session('old'), startedAt: Date.UTC(2001, 0, 1), endedAt: Date.UTC(2001, 0, 1, 1) };
    memory.profile = ADULT_SAYISAL;
    memory.sessions = [session('a'), old];
    renderRouter(APP_DIR, { initialUrl: '/yedek' });
    await act(async () => {
      fireEvent.press(screen.getByTestId('backup-export'));
    });
    expect(screen.getByTestId('backup-message').props.children).toContain('1 çalışma kaydı geri yüklemede alınmayacak');
    memory.pickText = memory.shared[0].content;
    await act(async () => {
      fireEvent.press(screen.getByTestId('backup-import'));
    });
    expect(screen.getByTestId('backup-preview-counts').props.children).toBe(
      'Yedekte 1 çalışma kaydı, 0 deneme ve 0 konu işareti var.',
    );
    expect(screen.getByTestId('backup-preview-skipped')).toBeTruthy();
    fireEvent.press(screen.getByTestId('backup-mode-replace'));
    fireEvent.press(screen.getByTestId('backup-confirm'));
    fireEvent.press(screen.getByTestId('backup-replace-yes'));
    expect(memory.sessions.map((s) => s.id)).toEqual(['a']);
  });

  it('K-17: an older age in the backup is ignored, a younger one wins and turns groups off', async () => {
    const year = new Date().getUTCFullYear();
    const file = (birthYear: number) =>
      JSON.stringify({
        format: 'etut-yedek',
        schemaVersion: 1,
        exportedAt: Date.parse('2026-10-02T00:00:00Z'),
        appVersion: '0.2.0',
        profile: { birthYear, examType: 'YKS', yksArea: 'sozel' },
        sessions: [],
        exams: [],
        topicProgress: [],
        settings: {},
      });
    memory.profile = { ...ADULT_SAYISAL, birthYear: year - 20 };
    renderRouter(APP_DIR, { initialUrl: '/yedek' });

    memory.pickText = file(year - 40);
    await act(async () => {
      fireEvent.press(screen.getByTestId('backup-import'));
    });
    fireEvent.press(screen.getByTestId('backup-mode-replace'));
    fireEvent.press(screen.getByTestId('backup-confirm'));
    fireEvent.press(screen.getByTestId('backup-replace-yes'));
    expect(memory.profile).toMatchObject({ birthYear: year - 20, soloOnly: false, yksArea: 'sozel' });

    memory.pickText = file(year - 12);
    await act(async () => {
      fireEvent.press(screen.getByTestId('backup-import'));
    });
    fireEvent.press(screen.getByTestId('backup-confirm'));
    expect(memory.profile).toMatchObject({ birthYear: year - 12, soloOnly: true });
    expect(memory.youngestBirthYear).toBe(year - 12);
  });

  it('replace takes the exam and area; settings then show them with nothing unsaved', async () => {
    memory.profile = ADULT_SAYISAL;
    memory.pickText = JSON.stringify({
      format: 'etut-yedek',
      schemaVersion: 1,
      exportedAt: Date.parse('2026-10-02T00:00:00Z'),
      profile: { birthYear: 2000, examType: 'YKS', yksArea: 'sozel' },
      sessions: [session('x')],
      exams: [],
      topicProgress: [],
    });
    renderRouter(APP_DIR, { initialUrl: '/ayarlar' });
    fireEvent.press(screen.getByTestId('settings-open-backup'));
    await act(async () => {
      fireEvent.press(screen.getByTestId('backup-import'));
    });
    fireEvent.press(screen.getByTestId('backup-mode-replace'));
    fireEvent.press(screen.getByTestId('backup-confirm'));
    fireEvent.press(screen.getByTestId('backup-replace-yes'));
    expect(memory.sessions.map((s) => s.id)).toEqual(['x']);
    act(() => router.back());
    expect(screen.getByTestId('settings-exam-current').props.children).toEqual(['YKS', ' · Sözel']);
    const save = screen.getByTestId('settings-exam-save');
    expect(save.props.accessibilityState?.disabled ?? save.props['aria-disabled']).toBeTruthy();
  });

  it('a file that is not an Etüt backup is refused and nothing changes', async () => {
    memory.profile = ADULT_SAYISAL;
    memory.sessions = [session('a')];
    memory.pickText = '{"hello": "world"}';
    renderRouter(APP_DIR, { initialUrl: '/yedek' });
    await act(async () => {
      fireEvent.press(screen.getByTestId('backup-import'));
    });
    expect(screen.getByTestId('backup-error').props.children).toBe('Bu dosya bir Etüt yedeği değil.');
    expect(screen.queryByTestId('backup-preview')).toBeNull();
    expect(memory.sessions).toHaveLength(1);
  });

  it('CSV export of sessions', async () => {
    memory.profile = ADULT_SAYISAL;
    memory.sessions = [session('a')];
    renderRouter(APP_DIR, { initialUrl: '/yedek' });
    await act(async () => {
      fireEvent.press(screen.getByTestId('csv-sessions'));
    });
    expect(memory.shared[0].name).toMatch(/^etut-calisma-.*\.csv$/);
    expect(memory.shared[0].content).toContain(
      '2026-10-01;2026-10-01 10:00;2026-10-01 11:00;Kimya;;sayaç;60;3600',
    );
  });
});

describe('about and legal texts', () => {
  it('settings → about shows the version, the placeholder controller and the legal texts', () => {
    memory.profile = ADULT_SAYISAL;
    renderRouter(APP_DIR, { initialUrl: '/ayarlar' });
    fireEvent.press(screen.getByTestId('settings-open-about'));
    expect(screen.getByTestId('about-controller').props.children).toBe('[DOLDURULACAK]');
    expect(screen.getByText('Aydınlatma metni')).toBeTruthy();
    expect(screen.queryByText(/Kısaca bilgilerin/)).toBeNull();
    fireEvent.press(screen.getByTestId('about-doc-gizlilik'));
    expect(screen.getByTestId('legal-gizlilik')).toBeTruthy();
  });

  it('the short notice is reachable from onboarding before anything is saved', () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    // On every step; on the first one right above İleri.
    let buttons = screen.getAllByRole('button').map((b) => b.props.testID);
    expect(buttons.indexOf('onboarding-privacy')).toBe(buttons.indexOf('onboarding-next') - 1);
    onboardTo('KPSS', null);
    // On the last step right above Başla.
    buttons = screen.getAllByRole('button').map((b) => b.props.testID);
    expect(buttons.indexOf('onboarding-privacy')).toBe(buttons.indexOf('onboarding-start') - 1);
    fireEvent.press(screen.getByTestId('onboarding-privacy'));
    expect(screen.getByTestId('legal-aydinlatma')).toBeTruthy();
    expect(screen.getAllByText('Aydınlatma metni').length).toBeGreaterThan(0);
    expect(screen.getByText('Son güncelleme: 3 Kasım 2026')).toBeTruthy();
    expect(memory.profile).toBeNull();
  });

  it('licenses list npm packages and native libraries; a row shows its license text', () => {
    memory.profile = ADULT_SAYISAL;
    renderRouter(APP_DIR, { initialUrl: '/lisanslar' });
    expect(screen.getByTestId('license-react-native')).toBeTruthy();
    expect(screen.getByTestId('license-folly (RCT-Folly)')).toBeTruthy();
    expect(screen.queryByTestId('license-text-react-native')).toBeNull();
    fireEvent.press(screen.getByTestId('license-react-native'));
    expect(screen.getByTestId('license-text-react-native')).toHaveTextContent(/Permission is hereby granted/);
    fireEvent.press(screen.getByTestId('license-SQLite'));
    expect(screen.getByTestId('license-text-SQLite')).toHaveTextContent(/disclaims copyright/);
    expect(screen.queryByTestId('license-text-react-native')).toBeNull();
  });
});

describe('system surfaces: Live Activity, widget, reminders', () => {
  beforeEach(() => {
    memory.profile = ADULT_SAYISAL;
    memory.answerPermission = true;
  });

  /** Lets the async sync jobs (promise chains) finish. */
  async function settle() {
    await act(async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });
  }

  it('the Live Activity starts with the timer, follows pause/resume and ends with "Bitir"', async () => {
    memory.dailyGoal = 120;
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByText('Fizik'));
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    await settle();
    expect(memory.liveActivities).toHaveLength(1);
    expect(memory.liveActivities[0]).toMatchObject({
      title: 'Fizik',
      status: 'Çalışıyorsun',
      countsDown: false,
      pausedAt: null,
      from: memory.active?.startedAt,
    });
    expect(memory.liveActivityRecord?.sessionId).toBe(memory.active?.id);
    // The goal ring counts with the clock towards the 2 h goal; nothing saved today yet.
    const started = memory.active?.startedAt ?? 0;
    expect(memory.liveActivities[0]).toMatchObject({
      icon: 'stopwatch.fill',
      goalRatio: 0,
      goalFrom: started,
      goalTo: started + 2 * 3_600_000,
    });

    fireEvent.press(screen.getByRole('button', { name: 'Mola' }));
    await settle();
    expect(memory.liveActivities).toHaveLength(1);
    expect(memory.liveActivities[0]).toMatchObject({ status: 'Moladasın', icon: 'pause.fill' });
    expect(memory.liveActivities[0].pausedAt).not.toBeNull();

    fireEvent.press(screen.getByRole('button', { name: 'Devam' }));
    await settle();
    expect(memory.liveActivities[0]).toMatchObject({ status: 'Çalışıyorsun', pausedAt: null });

    fireEvent.press(screen.getByRole('button', { name: 'Bitir' }));
    await settle();
    expect(memory.liveActivities).toHaveLength(0);
    expect(memory.liveActivityRecord).toBeNull();
  });

  it('pomodoro: the Live Activity counts down and knows the next phase', async () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByTestId('mode-pomodoro'));
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    await settle();
    const props = memory.liveActivities[0];
    expect(props).toMatchObject({ status: 'Çalışma 1/4', countsDown: true, showProgress: true });
    expect(props.nextStatus).toMatch(/^Kısa mola · bitiş \d\d:\d\d$/);
    expect(props.to - props.from).toBe(25 * 60_000);
    expect(props.nextFrom).toBe(props.to);
    // The system switches to the next phase when the work block ends.
    expect(memory.liveActivityStaleAt).toBe(props.to);
  });

  /** Moves the clock on and lets the app's timers run for a minute (the phase-end check included). */
  function jumpAndRun(ms: number) {
    act(() => {
      jest.setSystemTime(Date.now() + ms);
      jest.advanceTimersByTime(60_000);
    });
  }

  const futurePomodoroReminders = () =>
    memory.planned.filter((n) => n.kind === 'pomodoro' && n.at > Date.now());

  it('pomodoro, app left open: each phase change updates the Live Activity and moves the reminders on', async () => {
    memory.permission = 'granted';
    memory.remindersConfirmed = true;
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByTestId('mode-pomodoro'));
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    await settle();
    const startedAt = memory.active!.startedAt;

    // 31 min: second work block. Nothing in the stored session changed, the phase end did.
    jumpAndRun(31 * 60_000);
    await settle();
    expect(memory.liveActivities).toHaveLength(1);
    const props = memory.liveActivities[0];
    expect(props.status).toBe('Çalışma 2/4');
    expect(props.to).toBe(startedAt + 55 * 60_000);
    expect(memory.liveActivityStaleAt).toBe(props.to);
    expect(screen.getByTestId('pomodoro-phase').props.children).toBe('Çalışma 2/4');

    // Long after the first plan (140 min): the phase-end reminders still lie ahead.
    jumpAndRun(108 * 60_000);
    await settle();
    expect(futurePomodoroReminders()).toHaveLength(POMODORO_CHANGES_AHEAD);
    expect(memory.widget[0].at).toBeGreaterThanOrEqual(startedAt + 140 * 60_000);
  });

  /** Sends an AppState change to the listeners registered since `from` (the mock never calls them). */
  function emitAppState(status: AppStateStatus, from: number) {
    Object.defineProperty(AppState, 'currentState', { value: status, configurable: true, writable: true });
    const calls = (AppState.addEventListener as jest.Mock).mock.calls.slice(from);
    act(() => {
      for (const [type, listener] of calls) if (type === 'change') listener(status);
    });
  }

  describe('going to the background', () => {
    const original = AppState.currentState;
    afterEach(() => {
      Object.defineProperty(AppState, 'currentState', { value: original, configurable: true, writable: true });
    });

    it('syncs once more: the Live Activity is updated, the reminders start from now', async () => {
      memory.permission = 'granted';
      memory.remindersConfirmed = true;
      const from = (AppState.addEventListener as jest.Mock).mock.calls.length;
      renderRouter(APP_DIR, { initialUrl: '/' });
      fireEvent.press(screen.getByTestId('mode-pomodoro'));
      fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
      await settle();
      const startedAt = memory.active!.startedAt;

      // The break began a moment ago; no app timer has run since (e.g. the phone was just locked).
      act(() => jest.setSystemTime(startedAt + 26 * 60_000));
      expect(memory.liveActivities[0].status).toBe('Çalışma 1/4');
      emitAppState('background', from);
      await settle();
      expect(memory.active?.backgroundedAt).not.toBeNull();
      expect(memory.liveActivities[0].status).toBe('Kısa mola');
      expect(memory.liveActivityStaleAt).toBe(startedAt + 30 * 60_000 + 10_000);
      // Away during a break costs nothing until it ends; then the next block is shown frozen.
      expect(memory.liveActivities[0]).toMatchObject({
        awayAt: startedAt + 30 * 60_000,
        awayStatus: 'Uygulamadan çıktın · mola sayılıyor',
        awayFrom: startedAt + 30 * 60_000,
        awayTo: startedAt + 55 * 60_000,
      });
      const reminders = futurePomodoroReminders();
      expect(reminders).toHaveLength(POMODORO_CHANGES_AHEAD);
      expect(reminders[0]).toMatchObject({ at: startedAt + 30 * 60_000, ended: 'short_break' });
    });

    it('rule "Sor": the last update says where the clock freezes; back late, it follows the break', async () => {
      const from = (AppState.addEventListener as jest.Mock).mock.calls.length;
      renderRouter(APP_DIR, { initialUrl: '/' });
      fireEvent.press(screen.getByText('Fizik'));
      fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
      await settle();
      const startedAt = memory.active!.startedAt;
      expect(memory.liveActivities[0].awayAt).toBeNull();

      act(() => jest.setSystemTime(startedAt + 60_000));
      emitAppState('background', from);
      await settle();
      const leftAt = memory.active!.backgroundedAt!;
      // The clock still runs (the tolerance) but the status is honest at once; the system may
      // switch to the frozen away presentation at the stale date.
      expect(memory.liveActivities[0]).toMatchObject({
        status: 'Uygulamadan çıktın · 10 sn sonra mola sayılır',
        pausedAt: null,
        from: startedAt,
        awayAt: leftAt,
        awayStatus: 'Uygulamadan çıktın · mola sayılıyor',
        awayHint: 'Dönünce “Çalışıyordum” dersen süre eklenir.',
        awayFrom: startedAt,
      });
      expect(memory.liveActivityStaleAt).toBe(leftAt + 10_000);
      // The widget stops counting at once.
      expect(memory.widget[0].props).toMatchObject({ countingFrom: null, runningNote: null, total: '1 dk' });

      // Back after 30 s: the time away is a break, the clock starts 30 s later.
      act(() => jest.setSystemTime(leftAt + 30_000));
      emitAppState('active', from);
      await settle();
      expect(memory.liveActivities[0]).toMatchObject({ status: 'Çalışıyorsun', awayAt: null, from: startedAt + 30_000 });
      expect(memory.liveActivityStaleAt).toBeNull();
      expect(memory.widget[0].props.runningNote).toBe('Sayaç açık');
      fireEvent.press(screen.getByTestId('away-credit'));
      await settle();
      expect(memory.liveActivities[0]).toMatchObject({ awayAt: null, from: startedAt });
    });

    it('"Çalışmaya devam say": frozen only after its 3 hours, the widget goes on; a manual break: nothing freezes', async () => {
      memory.awayRule = 'count';
      const counted = 3 * 3_600_000; // AWAY_COUNT_MAX_MS
      const from = (AppState.addEventListener as jest.Mock).mock.calls.length;
      renderRouter(APP_DIR, { initialUrl: '/' });
      fireEvent.press(screen.getByText('Fizik'));
      fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
      await settle();
      act(() => jest.setSystemTime(Date.now() + 60_000));
      emitAppState('background', from);
      await settle();
      const leftAt = memory.active!.backgroundedAt!;
      expect(memory.liveActivities[0]).toMatchObject({
        status: 'Çalışıyorsun',
        pausedAt: null,
        awayAt: leftAt + counted,
        awayStatus: 'Uygulamadan çıktın · mola sayılıyor',
      });
      expect(memory.liveActivityStaleAt).toBe(leftAt + counted + 10_000);
      expect(memory.widget[0].props.runningNote).toBe('Sayaç açık');
      expect(memory.widget[0].props.countingFrom).not.toBeNull();

      // "Sor", but paused by hand before leaving: the pause already stops the clock.
      memory.awayRule = 'ask';
      emitAppState('active', from);
      await settle();
      fireEvent.press(screen.getByRole('button', { name: 'Mola' }));
      await settle();
      emitAppState('background', from);
      await settle();
      expect(memory.liveActivities[0]).toMatchObject({ status: 'Moladasın', awayAt: null });
      expect(memory.liveActivityStaleAt).toBeNull();
    });

    it('a Live Activity 6 hours old still gets the away update there; its refresh waits for the foreground', async () => {
      const from = (AppState.addEventListener as jest.Mock).mock.calls.length;
      renderRouter(APP_DIR, { initialUrl: '/' });
      fireEvent.press(screen.getByText('Fizik'));
      fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
      await settle();
      const record = memory.liveActivityRecord!;
      act(() => jest.setSystemTime(record.startedAt + 6.5 * 3_600_000));
      emitAppState('background', from);
      await settle();
      const leftAt = memory.active!.backgroundedAt!;
      // Not ended (a start is refused in the background): the running one says the app was left.
      expect(memory.liveActivities).toHaveLength(1);
      expect(memory.liveActivities[0]).toMatchObject({
        status: 'Uygulamadan çıktın · 10 sn sonra mola sayılır',
        awayAt: leftAt,
      });
      expect(memory.liveActivityStaleAt).toBe(leftAt + 10_000);
      expect(memory.liveActivityRecord).toEqual(record);
      // Back in the app: now it is replaced (a new 8-hour window).
      emitAppState('active', from);
      await settle();
      expect(memory.liveActivities).toHaveLength(1);
      expect(memory.liveActivityRecord!.startedAt).toBeGreaterThan(record.startedAt);
    });

    it('never starts a Live Activity there; it starts once the app is back', async () => {
      const from = (AppState.addEventListener as jest.Mock).mock.calls.length;
      renderRouter(APP_DIR, { initialUrl: '/' });
      fireEvent.press(screen.getByText('Fizik'));
      fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
      await settle();
      // The system had refused it (e.g. Live Activities off): none and no record.
      memory.liveActivities = [];
      memory.liveActivityRecord = null;
      emitAppState('background', from);
      await settle();
      expect(memory.liveActivities).toHaveLength(0);
      emitAppState('active', from);
      await settle();
      expect(memory.liveActivities).toHaveLength(1);
      expect(memory.liveActivityRecord).toMatchObject({ sessionId: memory.active?.id });
    });
  });

  it('a tapped notification opens its screen, also the tap that launched the app', async () => {
    mockTaps.launchUrl = '/denemeler';
    try {
      renderRouter(APP_DIR, { initialUrl: '/' });
      await settle();
      expect(screen.getByTestId('exams-screen')).toBeTruthy();
    } finally {
      mockTaps.launchUrl = null;
    }
    act(() => router.navigate('/'));
    expect(screen.getByTestId('timer-screen')).toBeTruthy();
    act(() => mockTaps.listener!('/denemeler'));
    await settle();
    expect(screen.getByTestId('exams-screen')).toBeTruthy();
  });

  it('the widget shows today, the goal and the streak; "delete all" leaves nothing personal', async () => {
    memory.dailyGoal = 60;
    const now = Date.now();
    memory.sessions = [
      {
        id: 'w',
        subjectId: 'fizik',
        topicId: null,
        startedAt: now - 2 * 3_600_000,
        endedAt: now - 2 * 3_600_000 + 30 * 60_000,
        pauses: [],
        durationMs: 30 * 60_000,
        source: 'timer',
      },
    ];
    renderRouter(APP_DIR, { initialUrl: '/ayarlar' });
    await settle();
    expect(memory.widget[0].props).toMatchObject({ title: 'Bugün', countingFrom: null, goalLine: 'Hedef 1 sa' });
    expect(memory.widget[0].props.streakLine).toMatch(/^Seri: \d+ gün$/);
    fireEvent.press(screen.getByRole('button', { name: 'Tüm verileri sil' }));
    pressAlert('Evet, hepsini sil');
    await settle();
    expect(memory.widget).toHaveLength(1);
    expect(memory.widget[0].props).toMatchObject({ total: '0 dk', goalLine: null, streakLine: null });
  });

  it('turning a reminder on asks through the explanation screen, whose only button opens the prompt', async () => {
    renderRouter(APP_DIR, { initialUrl: '/ayarlar' });
    await settle();
    expect(screen.getByTestId('settings-reminders-summary').props.children).toBe(
      'Bildirim izni verilmedi; hatırlatıcılar gelmez.',
    );
    fireEvent.press(screen.getByTestId('settings-reminders'));
    await settle();
    expect(screen.getByTestId('reminders-permission-missing')).toBeTruthy();
    // Neutral wording: asking is not granting.
    expect(screen.getByRole('button', { name: 'Bildirim izni iste' })).toBeTruthy();
    expect(screen.getByTestId('reminder-daily-toggle').props.value).toBe(false);
    fireEvent(screen.getByTestId('reminder-daily-toggle'), 'valueChange', true);
    await settle();
    // The explanation lists what will be on: only the requested daily reminder, the others stay off.
    expect(screen.getByTestId('notification-permission-item-daily').props.children).toBe(
      '• Günlük çalışma hatırlatıcısı (20:00)',
    );
    expect(screen.queryByTestId('notification-permission-item-longSession')).toBeNull();
    expect(screen.queryByTestId('notification-permission-item-pomodoro')).toBeNull();
    expect(screen.getByTestId('notification-permission-others-off')).toBeTruthy();
    expect(memory.permissionRequests).toBe(0);
    // Apple HIG: one "Continue"-like button, no second way out of the explanation.
    expect(screen.queryByTestId('notification-permission-later')).toBeNull();
    expect(screen.queryByText('Şimdi değil')).toBeNull();

    // "Devam et" shows the system prompt (granted here) and turns the reminder on.
    fireEvent.press(screen.getByTestId('notification-permission-allow'));
    await settle();
    expect(memory.permissionRequests).toBe(1);
    expect(screen.getByTestId('reminder-daily-toggle').props.value).toBe(true);
    expect(screen.getByTestId('reminder-daily-time').props.children).toBe('20:00');
    fireEvent.press(screen.getByTestId('reminder-daily-hour-plus'));
    fireEvent.press(screen.getByTestId('reminder-daily-minute-minus'));
    expect(screen.getByTestId('reminder-daily-time').props.children).toBe('20:45');
    await settle();
    expect(memory.planned.some((n) => n.kind === 'daily')).toBe(true);
    expect(screen.getByTestId('reminder-long-toggle').props.value).toBe(false);
    expect(screen.getByTestId('reminder-pomodoro-toggle').props.value).toBe(false);
  });

  it('a refused permission keeps the app working and the reminders silent', async () => {
    memory.grantOnRequest = false;
    renderRouter(APP_DIR, { initialUrl: '/hatirlaticilar' });
    await settle();
    fireEvent.press(screen.getByTestId('reminders-permission'));
    await settle();
    // Asking for the permission alone turns no reminder on.
    expect(screen.queryByTestId('notification-permission-item-longSession')).toBeNull();
    expect(screen.getByTestId('notification-permission-none-on')).toBeTruthy();
    fireEvent.press(screen.getByTestId('notification-permission-allow'));
    await settle();
    expect(screen.getByTestId('notification-permission-denied')).toBeTruthy();
    fireEvent.press(screen.getByTestId('notification-permission-close'));
    await settle();
    expect(screen.getByTestId('reminders-permission-denied')).toBeTruthy();
    expect(memory.planned).toEqual([]);
  });

  it('with permission: a running pomodoro schedules its phase ends, a pause cancels them', async () => {
    memory.permission = 'granted';
    memory.remindersConfirmed = true;
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByTestId('mode-pomodoro'));
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    await settle();
    const kinds = memory.planned.map((n) => n.kind);
    expect(kinds).toContain('pomodoro');
    expect(kinds).toContain('long_session');
    fireEvent.press(screen.getByRole('button', { name: 'Duraklat' }));
    await settle();
    expect(memory.planned.filter((n) => n.kind === 'pomodoro' || n.kind === 'long_session')).toEqual([]);
  });

  it('permission granted without asking (Android 12 and older, or after "delete all"): nothing until the student confirms', async () => {
    memory.permission = 'granted';
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByTestId('mode-pomodoro'));
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    await settle();
    // Running pomodoro, permission granted, defaults on paper: still nothing scheduled.
    expect(memory.planned).toEqual([]);

    act(() => router.push('/hatirlaticilar'));
    await settle();
    // Shown as they are: off. Turning one on explains first, even with the permission granted.
    expect(screen.getByTestId('reminder-long-toggle').props.value).toBe(false);
    fireEvent(screen.getByTestId('reminder-long-toggle'), 'valueChange', true);
    await settle();
    expect(screen.getByTestId('notification-permission-item-longSession')).toBeTruthy();
    fireEvent.press(screen.getByTestId('notification-permission-allow'));
    await settle();
    expect(memory.remindersConfirmed).toBe(true);
    expect(screen.getByTestId('reminder-long-toggle').props.value).toBe(true);
    // Only that one: the pomodoro reminder stays off until it is turned on by itself.
    expect(screen.getByTestId('reminder-pomodoro-toggle').props.value).toBe(false);
    const kinds = memory.planned.map((n) => n.kind);
    expect(kinds).toContain('long_session');
    expect(kinds).not.toContain('pomodoro');
  });

  it('"delete all" forgets the confirmation: the permission stays, the reminders do not', async () => {
    memory.permission = 'granted';
    memory.remindersConfirmed = true;
    memory.reminderPrefs = { daily: { enabled: true, hour: 20, minute: 0 } };
    renderRouter(APP_DIR, { initialUrl: '/ayarlar' });
    await settle();
    expect(memory.planned.some((n) => n.kind === 'daily')).toBe(true);
    fireEvent.press(screen.getByRole('button', { name: 'Tüm verileri sil' }));
    pressAlert('Evet, hepsini sil');
    await settle();
    expect(memory.remindersConfirmed).toBe(false);
    expect(memory.planned).toEqual([]);
  });

  it('a Live Activity the student removed stays away for the rest of the session', async () => {
    const from = (AppState.addEventListener as jest.Mock).mock.calls.length;
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByText('Fizik'));
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    await settle();
    expect(memory.liveActivities).toHaveLength(1);
    // Removed from the Lock Screen an hour in; the app comes back.
    memory.liveActivities = [];
    act(() => jest.setSystemTime(Date.now() + 3_600_000));
    emitAppState('active', from);
    await settle();
    expect(memory.liveActivities).toHaveLength(0);
    expect(memory.liveActivityRecord).toMatchObject({ sessionId: memory.active?.id, dismissed: true });
    // Past the 8-hour limit it would look like the system's end: still not brought back.
    act(() => jest.setSystemTime(Date.now() + 9 * 3_600_000));
    emitAppState('active', from);
    await settle();
    expect(memory.liveActivities).toHaveLength(0);
  });
});

describe('timer and data safety', () => {
  const MIN = 60_000;
  const HOUR = 3_600_000;
  const original = AppState.currentState;
  beforeEach(() => {
    memory.profile = ADULT_SAYISAL;
  });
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
  /** Leaves the app at `leaveAt` and comes back at `backAt`. */
  function away(from: number, leaveAt: number, backAt: number) {
    act(() => jest.setSystemTime(leaveAt));
    emitAppState('background', from);
    act(() => jest.setSystemTime(backAt));
    emitAppState('active', from);
  }
  async function settle() {
    await act(async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });
  }
  const start = () => fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
  const finish = () => fireEvent.press(screen.getByTestId('timer-finish'));

  it('keeps the screen on while the timer runs on the timer screen, unless turned off', () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    expect(mockKeepAwake.size).toBe(0);
    start();
    expect(mockKeepAwake.size).toBe(1);
    fireEvent.press(screen.getByRole('button', { name: 'Mola' }));
    expect(mockKeepAwake.size).toBe(0);
    fireEvent.press(screen.getByRole('button', { name: 'Devam' }));
    expect(mockKeepAwake.size).toBe(1);
    // On another tab the phone may lock as usual.
    act(() => router.push('/ayarlar'));
    expect(mockKeepAwake.size).toBe(0);
    fireEvent.press(screen.getByTestId('settings-keep-awake-off'));
    expect(memory.keepAwakeSetting).toBe(false);
    act(() => router.push('/'));
    expect(mockKeepAwake.size).toBe(0);
    finish();
    expect(mockKeepAwake.size).toBe(0);
  });

  it('"Çalışmaya devam say": time away counts as study and nothing is asked', () => {
    const from = listenersFrom();
    renderRouter(APP_DIR, { initialUrl: '/ayarlar' });
    expect(screen.getByTestId('settings-away-ask').props.accessibilityState.selected).toBe(true);
    fireEvent.press(screen.getByTestId('settings-away-count'));
    expect(memory.awayRule).toBe('count');
    expect(screen.getByTestId('settings-away-info').props.children).toContain('çalışma sayılır');
    act(() => router.push('/'));
    start();
    const startedAt = memory.active!.startedAt;
    away(from, startedAt + MIN, startedAt + 31 * MIN);
    expect(screen.queryByTestId('away-title')).toBeNull();
    expect(memory.active?.pauses).toEqual([]);
    finish();
    expect(memory.sessions[0].durationMs).toBeGreaterThanOrEqual(31 * MIN);
  });

  it('"Bitir" with an unanswered absence asks first; "Çalışıyordum" saves it as study', () => {
    const from = listenersFrom();
    renderRouter(APP_DIR, { initialUrl: '/' });
    start();
    const startedAt = memory.active!.startedAt;
    away(from, startedAt + MIN, startedAt + 61 * MIN);
    expect(screen.getByTestId('away-title')).toBeTruthy();
    finish();
    // Nothing saved yet: the question is on screen.
    expect(memory.active).not.toBeNull();
    expect(screen.getByTestId('finish-check-title').props.children).toBe(
      'Bitirmeden önce: 1 sa uygulamanın dışındaydın.',
    );
    fireEvent.press(screen.getByTestId('finish-away-credit'));
    expect(memory.active).toBeNull();
    expect(memory.sessions[0].durationMs).toBe(61 * MIN);
    expect(screen.getByTestId('timer-saved').props.accessibilityLabel).toBe('Kaydedildi: 1 sa 1 dk');
  });

  it('… "Molaydı" saves it without the time away; "Vazgeç" keeps the timer running', () => {
    const from = listenersFrom();
    renderRouter(APP_DIR, { initialUrl: '/' });
    start();
    const startedAt = memory.active!.startedAt;
    away(from, startedAt + 5 * MIN, startedAt + 65 * MIN);
    finish();
    fireEvent.press(screen.getByTestId('finish-check-cancel'));
    expect(screen.queryByTestId('finish-check')).toBeNull();
    expect(memory.active).not.toBeNull();
    finish();
    fireEvent.press(screen.getByTestId('finish-away-break'));
    expect(memory.active).toBeNull();
    expect(memory.sessions[0].durationMs).toBe(5 * MIN);
  });

  it('while "Bitir" asks about the absence the card above is hidden; answered on the card, it is not asked again', () => {
    const from = listenersFrom();
    renderRouter(APP_DIR, { initialUrl: '/' });
    start();
    const startedAt = memory.active!.startedAt;
    away(from, startedAt + MIN, startedAt + 31 * MIN);
    finish();
    expect(screen.getByTestId('finish-check')).toBeTruthy();
    // One question on screen, not the same one twice.
    expect(screen.queryByTestId('away-title')).toBeNull();
    fireEvent.press(screen.getByTestId('finish-check-cancel'));
    expect(screen.getByTestId('away-title')).toBeTruthy();
    fireEvent.press(screen.getByTestId('away-dismiss'));
    expect(screen.queryByTestId('finish-check')).toBeNull();
    away(from, startedAt + 32 * MIN, startedAt + 62 * MIN);
    expect(screen.getByTestId('away-title')).toBeTruthy();
    expect(screen.queryByTestId('finish-check')).toBeNull();
    expect(memory.active).not.toBeNull();
  });

  it('a double tap on Bitir opens the absence question and does not answer it', () => {
    mockSettling.on = true;
    const from = listenersFrom();
    renderRouter(APP_DIR, { initialUrl: '/' });
    start();
    const startedAt = memory.active!.startedAt;
    away(from, startedAt + MIN, startedAt + 31 * MIN);
    act(() => jest.advanceTimersByTime(400));
    finish();
    // The second tap lands on whichever answer moved under the finger.
    for (const id of ['finish-away-credit', 'finish-away-break', 'finish-check-cancel']) {
      fireEvent.press(screen.getByTestId(id));
      expect(screen.getByTestId('finish-check')).toBeTruthy();
    }
    expect(memory.active?.pendingAway).toBeTruthy();
    expect(memory.sessions).toHaveLength(0);
    act(() => jest.advanceTimersByTime(400));
    fireEvent.press(screen.getByTestId('finish-away-credit'));
    expect(memory.active).toBeNull();
    expect(memory.sessions).toHaveLength(1);
  });

  it.each(['away-credit', 'away-dismiss'])('a double tap on %s of the away card does not press Mola or Bitir', (answer) => {
    mockSettling.on = true;
    const from = listenersFrom();
    renderRouter(APP_DIR, { initialUrl: '/' });
    start();
    const startedAt = memory.active!.startedAt;
    away(from, startedAt + MIN, startedAt + 31 * MIN);
    act(() => jest.advanceTimersByTime(400));
    fireEvent.press(screen.getByTestId(answer));
    expect(screen.queryByTestId('away-title')).toBeNull();
    // The card is gone: the second tap lands on what moved up into its place.
    fireEvent.press(screen.getByTestId('timer-pause'));
    expect(screen.queryByTestId('timer-resume')).toBeNull();
    finish();
    expect(memory.sessions).toHaveLength(0);
    act(() => jest.advanceTimersByTime(400));
    finish();
    expect(memory.sessions).toHaveLength(1);
  });

  it('a double tap on the absence answer does not answer the 10-hour question that follows', () => {
    mockSettling.on = true;
    const from = listenersFrom();
    renderRouter(APP_DIR, { initialUrl: '/' });
    start();
    const startedAt = memory.active!.startedAt;
    away(from, startedAt + 11 * HOUR, startedAt + 11 * HOUR + 30 * MIN);
    act(() => jest.advanceTimersByTime(400));
    finish();
    act(() => jest.advanceTimersByTime(400));
    fireEvent.press(screen.getByTestId('finish-away-credit'));
    for (const id of ['finish-long-all', 'finish-long-cap']) {
      fireEvent.press(screen.getByTestId(id));
      expect(memory.sessions).toHaveLength(0);
    }
    act(() => jest.advanceTimersByTime(400));
    fireEvent.press(screen.getByTestId('finish-long-all'));
    expect(memory.sessions).toHaveLength(1);
  });

  it('an absence that starts while the 10-hour question is open is asked about first', () => {
    const from = listenersFrom();
    renderRouter(APP_DIR, { initialUrl: '/' });
    start();
    const startedAt = memory.active!.startedAt;
    act(() => jest.setSystemTime(startedAt + 11 * HOUR));
    finish();
    expect(screen.getByTestId('finish-check-title').props.children).toBe('Bu oturum 11 sa sürmüş görünüyor.');
    away(from, startedAt + 11 * HOUR, startedAt + 11 * HOUR + 30 * MIN);
    expect(screen.getByTestId('finish-check-title').props.children).toBe(
      'Bitirmeden önce: 30 dk uygulamanın dışındaydın.',
    );
    fireEvent.press(screen.getByTestId('finish-away-break'));
    // Then the 10-hour question again, for what is left.
    expect(screen.getByTestId('finish-check-title').props.children).toBe('Bu oturum 11 sa sürmüş görünüyor.');
    fireEvent.press(screen.getByTestId('finish-long-all'));
    expect(memory.sessions[0].durationMs).toBe(11 * HOUR);
  });

  it('a second absence before answering joins the first: one card, one answer for both', () => {
    const from = listenersFrom();
    renderRouter(APP_DIR, { initialUrl: '/' });
    start();
    const startedAt = memory.active!.startedAt;
    away(from, startedAt + MIN, startedAt + 31 * MIN);
    away(from, startedAt + 32 * MIN, startedAt + 62 * MIN);
    expect(screen.getByTestId('away-title').props.children).toBe('1 sa uygulamanın dışındaydın.');
    fireEvent.press(screen.getByTestId('away-credit'));
    finish();
    expect(memory.sessions[0].durationMs).toBe(62 * MIN);
  });

  it('pomodoro: back seconds after a break nothing is asked; a card names the study time it would add', () => {
    const from = listenersFrom();
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByTestId('mode-pomodoro'));
    start();
    const startedAt = memory.active!.startedAt;
    // Left in the short break (25:00–30:00), back 4 s after it ended (the "Mola bitti" tap).
    away(from, startedAt + 26 * MIN, startedAt + 30 * MIN + 4_000);
    expect(screen.queryByTestId('away-title')).toBeNull();
    // Two hours away from a work block: 30 min of it were pomodoro breaks anyway.
    away(from, startedAt + 40 * MIN, startedAt + 160 * MIN);
    expect(screen.getByTestId('away-title').props.children).toBe('2 sa uygulamanın dışındaydın.');
    expect(screen.getByText('Çalışma bloklarına denk gelen 1 sa 30 dk mola sayıldı.')).toBeTruthy();
    finish();
    expect(screen.getByText('Çalışma bloklarına denk gelen 1 sa 30 dk çalışma mıydı?')).toBeTruthy();
    const before = jest.requireActual('../domain/timer').elapsedMs(memory.active!, startedAt + 160 * MIN);
    fireEvent.press(screen.getByTestId('finish-away-credit'));
    expect(memory.sessions[0].durationMs - before).toBe(90 * MIN);
  });

  it('a timer session can be deleted in Geçmiş after a second confirmation', () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    start();
    const startedAt = memory.active!.startedAt;
    act(() => jest.setSystemTime(startedAt + 11 * HOUR));
    finish();
    fireEvent.press(screen.getByTestId('finish-long-all'));
    const id = memory.sessions[0].id;
    const day = jest.requireActual('../domain/istanbul-day').istanbulDayKey(startedAt);
    act(() => router.push('/gecmis'));
    // Folded away until asked for.
    expect(screen.queryByTestId(`history-delete-${id}`)).toBeNull();
    fireEvent.press(screen.getByTestId(`history-sessions-${day}`));
    fireEvent.press(screen.getByTestId(`history-delete-${id}`));
    expect(screen.getByText(/Bu sayaç kaydı silinsin mi\?/)).toBeTruthy();
    fireEvent.press(screen.getByTestId(`history-delete-no-${id}`));
    expect(memory.sessions).toHaveLength(1);
    fireEvent.press(screen.getByTestId(`history-delete-${id}`));
    fireEvent.press(screen.getByTestId(`history-delete-yes-${id}`));
    expect(memory.sessions).toHaveLength(0);
    expect(screen.getByTestId('history-empty')).toBeTruthy();
  });

  it('a session over 10 hours asks; "İlk 10 saati kaydet" keeps 10 hours', () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    start();
    const startedAt = memory.active!.startedAt;
    act(() => jest.setSystemTime(startedAt + 11 * HOUR));
    finish();
    expect(screen.getByTestId('finish-check-title').props.children).toBe('Bu oturum 11 sa sürmüş görünüyor.');
    expect(memory.active).not.toBeNull();
    fireEvent.press(screen.getByTestId('finish-long-cap'));
    expect(memory.sessions[0]).toMatchObject({ durationMs: 10 * HOUR, endedAt: startedAt + 10 * HOUR });
  });

  it('… or all of it when the student says so', () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    start();
    const startedAt = memory.active!.startedAt;
    act(() => jest.setSystemTime(startedAt + 11 * HOUR));
    finish();
    fireEvent.press(screen.getByTestId('finish-long-all'));
    expect(memory.sessions[0].durationMs).toBe(11 * HOUR);
  });

  it('a clock set back before the start does not lose the session', () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    start();
    const startedAt = memory.active!.startedAt;
    // 20 minutes of study (heartbeats run), then the network sets the clock 2 hours back.
    act(() => {
      jest.setSystemTime(startedAt + 20 * MIN);
      jest.advanceTimersByTime(5_000);
    });
    act(() => {
      jest.setSystemTime(startedAt - 2 * HOUR);
      jest.advanceTimersByTime(5_000);
    });
    finish();
    expect(memory.sessions).toHaveLength(1);
    expect(memory.sessions[0].durationMs).toBeGreaterThanOrEqual(20 * MIN);
    expect(memory.sessions[0].durationMs).toBeLessThan(21 * MIN);
  });

  const sessionAt = (id: string): CompletedSession => ({
    id,
    subjectId: 'kimya',
    topicId: null,
    startedAt: Date.parse('2026-10-01T07:00:00Z'),
    endedAt: Date.parse('2026-10-01T08:00:00Z'),
    pauses: [],
    durationMs: HOUR,
    source: 'timer',
  });
  const backupText = (extra: Record<string, unknown>) =>
    JSON.stringify({
      format: 'etut-yedek',
      schemaVersion: 1,
      exportedAt: Date.parse('2026-10-02T00:00:00Z'),
      profile: { birthYear: 2000, examType: 'YKS', yksArea: 'sozel' },
      sessions: [sessionAt('x')],
      exams: [],
      topicProgress: [],
      ...extra,
    });

  it('"Değiştir" asks a second time, keeps a copy, and "Geri al" brings the old data back', async () => {
    memory.sessions = [sessionAt('a')];
    memory.topicStatuses = { 'tyt.fizik.basinc': 'done' };
    memory.pickText = backupText({});
    renderRouter(APP_DIR, { initialUrl: '/yedek' });
    await act(async () => {
      fireEvent.press(screen.getByTestId('backup-import'));
    });
    fireEvent.press(screen.getByTestId('backup-mode-replace'));
    fireEvent.press(screen.getByTestId('backup-confirm'));
    // Second question, with what will go; nothing has changed yet.
    expect(screen.getByTestId('backup-replace-sure').props.children).toContain(
      'Bu telefondaki 1 çalışma kaydı, 0 deneme ve 1 konu işareti silinip',
    );
    expect(memory.sessions.map((s) => s.id)).toEqual(['a']);
    fireEvent.press(screen.getByTestId('backup-replace-no'));
    expect(screen.queryByTestId('backup-replace-sure')).toBeNull();
    fireEvent.press(screen.getByTestId('backup-confirm'));
    fireEvent.press(screen.getByTestId('backup-replace-yes'));
    expect(memory.sessions.map((s) => s.id)).toEqual(['x']);
    expect(memory.topicStatuses).toEqual({});
    expect(memory.profile?.yksArea).toBe('sozel');
    expect(memory.replaceUndo).not.toBeNull();

    // "Geri al" replaces too: it asks first, and nothing changes until "Evet".
    fireEvent.press(screen.getByTestId('backup-undo'));
    expect(screen.getByTestId('backup-undo-sure').props.children).toContain(
      'Şu an bu telefondaki 1 çalışma kaydı, 0 deneme ve 0 konu işareti silinip',
    );
    expect(memory.sessions.map((s) => s.id)).toEqual(['x']);
    fireEvent.press(screen.getByTestId('backup-undo-yes'));
    expect(memory.sessions.map((s) => s.id)).toEqual(['a']);
    expect(memory.topicStatuses).toEqual({ 'tyt.fizik.basinc': 'done' });
    expect(memory.profile?.yksArea).toBe('sayisal');
    expect(screen.getByTestId('backup-message').props.children).toBe(
      'Geri alındı. Şu an 1 çalışma kaydı, 0 deneme ve 1 konu işareti var.',
    );
    expect(memory.replaceUndo).toBeNull();
    expect(screen.queryByTestId('backup-undo-card')).toBeNull();
  });

  it('the copy can be deleted, after a second question; one older than a day is neither offered nor kept', async () => {
    const copy = { createdAt: Date.now() - HOUR, text: backupText({}) };
    memory.replaceUndo = copy;
    renderRouter(APP_DIR, { initialUrl: '/yedek' });
    expect(screen.getByTestId('backup-undo-card')).toBeTruthy();
    // Deleting can not be taken back: it asks first, and "Geri al" is not offered meanwhile.
    fireEvent.press(screen.getByTestId('backup-undo-discard'));
    expect(screen.getByTestId('backup-undo-discard-sure').props.children).toBe(
      'Emin misin? Kopya silinirse “Değiştir”den önceki veriler bir daha geri getirilemez.',
    );
    expect(screen.queryByTestId('backup-undo')).toBeNull();
    expect(memory.replaceUndo).toEqual(copy);
    fireEvent.press(screen.getByTestId('backup-undo-discard-no'));
    expect(screen.getByTestId('backup-undo')).toBeTruthy();
    expect(memory.replaceUndo).toEqual(copy);
    fireEvent.press(screen.getByTestId('backup-undo-discard'));
    fireEvent.press(screen.getByTestId('backup-undo-discard-yes'));
    expect(memory.replaceUndo).toBeNull();
    expect(screen.queryByTestId('backup-undo-card')).toBeNull();
  });

  it('an expired copy is removed', () => {
    memory.replaceUndo = { createdAt: Date.now() - 25 * HOUR, text: backupText({}) };
    renderRouter(APP_DIR, { initialUrl: '/yedek' });
    expect(screen.queryByTestId('backup-undo-card')).toBeNull();
    expect(memory.replaceUndo).toBeNull();
  });

  it('an expired copy is removed at app start too, without opening the backup screen', () => {
    memory.replaceUndo = { createdAt: Date.now() - 25 * HOUR, text: backupText({}) };
    renderRouter(APP_DIR, { initialUrl: '/' });
    expect(memory.replaceUndo).toBeNull();
  });

  it('a copy that can not be read is kept and the data is left alone', () => {
    memory.sessions = [sessionAt('a')];
    const broken = { createdAt: Date.now() - HOUR, text: '{"format":"etut-yedek"' };
    memory.replaceUndo = broken;
    renderRouter(APP_DIR, { initialUrl: '/yedek' });
    fireEvent.press(screen.getByTestId('backup-undo'));
    fireEvent.press(screen.getByTestId('backup-undo-yes'));
    expect(screen.getByTestId('backup-error').props.children).toBe('Kopya okunamadı, geri alınamadı.');
    expect(memory.replaceUndo).toEqual(broken);
    expect(memory.sessions.map((s) => s.id)).toEqual(['a']);
  });

  const staleExam = {
    id: 'old',
    kind: 'AYT_XYZ',
    scope: 'genel',
    bransSectionId: null,
    takenOn: '2026-09-01',
    createdAt: 1,
    analysisDoneAt: null,
    scores: [{ sectionId: 'matematik', questions: 40, correct: 10, wrong: 0 }],
    marks: [],
  };

  it('"Değiştir" is refused when its copy could not bring everything back; nothing changes', async () => {
    // E.g. after an update changed the exam tables: this exam and target no longer fit them.
    memory.sessions = [sessionAt('a')];
    memory.exams = [{ ...staleExam, totalNet: 10 } as unknown as MockExamWithScores];
    memory.netTargets = { 'TYT:fizik': 8 };
    memory.pickText = backupText({});
    renderRouter(APP_DIR, { initialUrl: '/yedek' });
    await act(async () => {
      fireEvent.press(screen.getByTestId('backup-import'));
    });
    fireEvent.press(screen.getByTestId('backup-mode-replace'));
    fireEvent.press(screen.getByTestId('backup-confirm'));
    fireEvent.press(screen.getByTestId('backup-replace-yes'));
    expect(screen.getByTestId('backup-error').props.children).toBe(
      'Bu telefondaki 1 deneme ve 1 net hedefi uygulamanın şimdiki sınav biçimine (soru sayıları, dersler) uymuyor; “Geri al” bunları geri getiremeyeceği için hiçbir şey değiştirilmedi. İstersen “Birleştir” ile yükleyebilirsin.',
    );
    expect(memory.sessions.map((s) => s.id)).toEqual(['a']);
    expect(memory.exams.map((e) => e.id)).toEqual(['old']);
    expect(memory.netTargets).toEqual({ 'TYT:fizik': 8 });
    expect(memory.replaceUndo).toBeNull();
    // The file is still there to merge instead.
    expect(screen.getByTestId('backup-preview')).toBeTruthy();
  });

  it('"Geri al" with a copy that no longer fits: puts back the rest, says what it could not, keeps the copy', () => {
    memory.sessions = [sessionAt('x')];
    const copy = {
      createdAt: Date.now() - HOUR,
      text: backupText({ sessions: [sessionAt('a')], exams: [staleExam], settings: { netTargets: { 'TYT:fizik': 8 } } }),
    };
    memory.replaceUndo = copy;
    renderRouter(APP_DIR, { initialUrl: '/yedek' });
    fireEvent.press(screen.getByTestId('backup-undo'));
    fireEvent.press(screen.getByTestId('backup-undo-yes'));
    expect(memory.sessions.map((s) => s.id)).toEqual(['a']);
    expect(screen.getByTestId('backup-message').props.children).toBe(
      'Geri alındı. Şu an 1 çalışma kaydı, 0 deneme ve 0 konu işareti var. Kopyadaki 1 deneme ve 1 net hedefi uygulamanın şimdiki sınav biçimine uymadığı için geri getirilemedi; kopya bu telefonda duruyor.',
    );
    expect(memory.replaceUndo).toEqual(copy);
  });

  it('an export says which exams would not load back', async () => {
    memory.profile = ADULT_SAYISAL;
    memory.exams = [{ ...staleExam, totalNet: 10 } as unknown as MockExamWithScores];
    renderRouter(APP_DIR, { initialUrl: '/yedek' });
    await act(async () => {
      fireEvent.press(screen.getByTestId('backup-export'));
    });
    expect(screen.getByTestId('backup-message').props.children).toBe(
      'Yedek dosyası hazırlandı. Uygulamanın şimdiki sınav biçimine (soru sayıları, dersler) uymayan 1 deneme geri yüklemede alınmayacak.',
    );
  });

  it('an old backup with an exam that no longer fits loads the rest and says what was left out', async () => {
    memory.pickText = backupText({
      exams: [
        {
          id: 'old',
          kind: 'AYT_XYZ',
          scope: 'genel',
          bransSectionId: null,
          takenOn: '2026-09-01',
          createdAt: 1,
          analysisDoneAt: null,
          scores: [{ sectionId: 'matematik', questions: 40, correct: 10, wrong: 0 }],
          marks: [],
        },
      ],
      settings: { netTargets: { 'TYT:fizik': 8, 'TYT:matematik': 30 } },
    });
    renderRouter(APP_DIR, { initialUrl: '/yedek' });
    await act(async () => {
      fireEvent.press(screen.getByTestId('backup-import'));
    });
    expect(screen.getByTestId('backup-preview-counts').props.children).toBe(
      'Yedekte 1 çalışma kaydı, 0 deneme ve 0 konu işareti var.',
    );
    expect(screen.getByTestId('backup-preview-skipped-exams').props.children).toBe(
      'Uygulamanın şimdiki sınav biçimine (soru sayıları, dersler) uymayan 1 deneme ve 1 net hedefi yüklenmeyecek; geri kalan her şey yüklenecek.',
    );
    fireEvent.press(screen.getByTestId('backup-confirm'));
    expect(memory.sessions.map((s) => s.id)).toEqual(['x']);
    expect(memory.netTargets).toEqual({ 'TYT:matematik': 30 });
  });

  it('an exam date that has passed is not hidden: the home screen says to enter the new one', () => {
    jest.useFakeTimers();
    jest.setSystemTime(Date.parse('2026-10-07T09:00:00Z'));
    memory.examDates = { YKS: '2026-06-20' };
    renderRouter(APP_DIR, { initialUrl: '/' });
    expect(screen.queryByTestId('countdown')).toBeNull();
    expect(screen.getByTestId('countdown-passed').props.children).toBe(
      'Sınav tarihi geçti. Yeni tarihi Ayarlar’dan gir.',
    );
  });

  it('Live Activity: after a phone restart it comes back once; removed again, it stays away', async () => {
    const from = listenersFrom();
    const { startSession } = jest.requireActual('../domain/timer');
    const now = Date.now();
    memory.active = { ...startSession('after-restart', 'fizik', now - 2 * HOUR), lastSeenAt: now - 1_000 };
    memory.liveActivityRecord = { sessionId: 'after-restart', startedAt: now - 2 * HOUR };
    memory.liveActivities = [];
    renderRouter(APP_DIR, { initialUrl: '/' });
    await settle();
    expect(memory.liveActivities).toHaveLength(1);
    expect(memory.liveActivities[0].awayAt).toBeNull();
    expect(memory.liveActivityRecord).toMatchObject({ sessionId: 'after-restart', retried: true });
    // Now the student removes it with the app alive: respected.
    memory.liveActivities = [];
    act(() => jest.setSystemTime(Date.now() + 1_000));
    emitAppState('active', from);
    await settle();
    expect(memory.liveActivities).toHaveLength(0);
    expect(memory.liveActivityRecord).toMatchObject({ dismissed: true });
  });

  it('marking a topic does not reload the stored sessions for the timer and the system surfaces', () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    act(() => router.push('/konular'));
    fireEvent.press(screen.getByTestId('topics-subject-fizik'));
    const before = memory.sessionLoads;
    fireEvent.press(screen.getByTestId('topic-done-tyt.fizik.basinc'));
    expect(memory.topicStatuses['tyt.fizik.basinc']).toBe('done');
    expect(memory.sessionLoads).toBe(before);
  });

  it('a mock exam, its analysis and a net target read no sessions; the exam reminder still follows them', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(Date.parse('2026-10-07T09:00:00Z')); // 12:00 Istanbul
    memory.permission = 'granted';
    memory.remindersConfirmed = true;
    renderRouter(APP_DIR, { initialUrl: '/' });
    await settle();
    act(() => router.push('/denemeler'));
    const before = memory.sessionLoads;

    fireEvent.press(screen.getByTestId('exams-add'));
    fireEvent.changeText(screen.getByTestId('exam-correct-turkce'), '30');
    fireEvent.changeText(screen.getByTestId('exam-wrong-turkce'), '4');
    fireEvent.press(screen.getByTestId('exam-save'));
    await settle();
    // Saved with its analysis pending: tomorrow evening's reminder is planned.
    expect(memory.planned.filter((n) => n.kind === 'exam_analysis')).toHaveLength(1);

    fireEvent.press(screen.getByTestId('trend-section-turkce'));
    fireEvent.changeText(screen.getByTestId('trend-target-input'), '35');
    fireEvent.press(screen.getByTestId('trend-target-save'));
    expect(screen.getByTestId('trend-target').props.children).toBe('Hedef: 35 net');

    // The card for the exam just saved offers its analysis.
    fireEvent.press(screen.getByTestId('exams-saved-analysis'));
    fireEvent.press(screen.getByTestId('analysis-save'));
    await settle();
    expect(screen.queryByTestId('analysis-reminder')).toBeNull();
    expect(memory.planned.filter((n) => n.kind === 'exam_analysis')).toEqual([]);
    expect(memory.sessionLoads).toBe(before);
  });

  it('a setting reads no sessions; the timer screen and the widget still show the new goal', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(Date.parse('2026-10-07T09:00:00Z'));
    renderRouter(APP_DIR, { initialUrl: '/' });
    await settle();
    const before = memory.sessionLoads;
    fireEvent.press(screen.getByTestId('goal-set'));
    fireEvent.press(screen.getByTestId('goal-preset-180'));
    fireEvent.press(screen.getByTestId('goal-sheet-done'));
    await settle();
    expect(screen.getByTestId('goal-progress').props.children).toBe('Hedef 3 sa · %0');
    expect(memory.widget[0].props.goalLine).toBe('Hedef 3 sa');
    act(() => router.push('/ayarlar'));
    fireEvent.press(screen.getByTestId('settings-keep-awake-off'));
    expect(memory.keepAwakeSetting).toBe(false);
    expect(memory.sessionLoads).toBe(before);
  });

  it('a restore reloads every open screen (each kind of data) and the widget', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(Date.parse('2026-10-07T09:00:00Z')); // 12:00 Istanbul
    const studied = { ...sessionAt('today'), startedAt: Date.parse('2026-10-07T07:00:00Z'), endedAt: Date.parse('2026-10-07T08:00:00Z') };
    memory.pickText = backupText({
      exportedAt: Date.parse('2026-10-07T08:30:00Z'),
      profile: { birthYear: 2000, examType: 'YKS', yksArea: 'sayisal' },
      sessions: [studied],
      exams: [
        {
          id: 'restored',
          kind: 'TYT',
          scope: 'brans',
          bransSectionId: 'turkce',
          takenOn: '2026-10-06',
          createdAt: Date.parse('2026-10-06T12:00:00Z'),
          analysisDoneAt: Date.parse('2026-10-06T12:00:00Z'),
          scores: [{ sectionId: 'turkce', questions: 40, correct: 30, wrong: 4 }],
          marks: [],
        },
      ],
      topicProgress: [{ topicId: 'tyt.fizik.basinc', status: 'done', updatedAt: Date.parse('2026-10-07T08:30:00Z') }],
      settings: { dailyGoalMinutes: 120 },
    });
    renderRouter(APP_DIR, { initialUrl: '/' });
    await settle();
    // Open before the restore, each one reading one kind: sessions and the goal (settings) on the
    // timer, the exam detail (exams), the topic marks (topics).
    expect(screen.getByTestId('today-total').props.children).toBe('0 dk');
    expect(screen.queryByTestId('goal-progress')).toBeNull();
    act(() => router.push('/deneme/restored'));
    expect(screen.getByText('Deneme bulunamadı.')).toBeTruthy();
    act(() => router.push('/konular'));
    fireEvent.press(screen.getByTestId('topics-subject-fizik'));
    expect(screen.getByTestId('topic-done-tyt.fizik.basinc').props.accessibilityState).toMatchObject({ selected: false });

    act(() => router.push('/yedek'));
    await act(async () => {
      fireEvent.press(screen.getByTestId('backup-import'));
    });
    fireEvent.press(screen.getByTestId('backup-mode-replace'));
    fireEvent.press(screen.getByTestId('backup-confirm'));
    fireEvent.press(screen.getByTestId('backup-replace-yes'));
    await settle();
    expect(memory.widget[0].props).toMatchObject({ total: '1 sa', goalLine: 'Hedef 2 sa' });

    act(() => router.back());
    expect(screen.getByTestId('topic-done-tyt.fizik.basinc').props.accessibilityState).toMatchObject({ selected: true });
    act(() => router.back());
    expect(screen.getByTestId('exam-detail-total').props.children).toBe('29');
    act(() => router.back());
    expect(screen.getByTestId('today-total').props.children).toBe('1 sa');
    expect(screen.getByTestId('goal-progress').props.children).toBe('Hedef 2 sa · %50');
  });
});

// Package E: report card, question counts, weekly subject targets, monthly calendar.
const mockSubjectTargets: { value: Record<string, number> } = { value: {} };

jest.mock('../storage/subject-targets', () => ({
  loadSubjectTargets: () => ({ ...mockSubjectTargets.value }),
  storeSubjectTarget: (id: string, minutes: number | null) => {
    const next = { ...mockSubjectTargets.value };
    if (minutes === null) delete next[id];
    else next[id] = minutes;
    mockSubjectTargets.value = next;
  },
  storeSubjectTargets: (t: Record<string, number>) => {
    mockSubjectTargets.value = { ...t };
  },
}));

jest.mock('../storage/report', () => ({
  setSessionQuestions: (id: string, questions: number | null) => {
    memory.sessions = memory.sessions.map((s) => {
      if (s.id !== id) return s;
      const { questions: _old, ...rest } = s;
      return questions === null ? rest : { ...rest, questions };
    });
  },
  subjectAllTime: (subjectId: string) => {
    const own = memory.sessions.filter((s) => s.subjectId === subjectId);
    return {
      ms: own.reduce((sum, s) => sum + s.durationMs, 0),
      questions: own.reduce((sum, s) => sum + (s.questions ?? 0), 0),
    };
  },
}));

describe('ders karnesi, soru sayısı, ders hedefi, aylık görünüm', () => {
  const at = (iso: string) => Date.parse(iso);
  const studied = (
    id: string,
    subjectId: string,
    startIso: string,
    minutes: number,
    extra: Partial<CompletedSession> = {},
  ): CompletedSession => ({
    id,
    subjectId,
    topicId: null,
    startedAt: at(startIso),
    endedAt: at(startIso) + minutes * 60_000,
    pauses: [],
    durationMs: minutes * 60_000,
    source: 'timer',
    ...extra,
  });

  beforeEach(() => {
    memory.profile = ADULT_SAYISAL;
    mockSubjectTargets.value = {};
    // Fake timers also when this block runs on its own (renderRouter installs them otherwise).
    jest.useFakeTimers();
    jest.setSystemTime(at('2026-10-07T09:00:00Z')); // Wednesday 12:00 Istanbul
  });

  it('after Bitir the question count is optional: skipped, it saves nothing; given, it is stored', () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByText('Fizik'));
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    act(() => {
      jest.setSystemTime(Date.now() + 30 * 60_000);
      jest.advanceTimersByTime(1000);
    });
    fireEvent.press(screen.getByRole('button', { name: 'Bitir' }));
    // Saved without waiting for the count; "Geri al" is still there.
    expect(screen.getByTestId('timer-saved').props.accessibilityLabel).toBe('Kaydedildi: 30 dk');
    expect(screen.getByTestId('finish-undo')).toBeTruthy();
    expect(memory.sessions[0].questions).toBeUndefined();

    fireEvent.changeText(screen.getByTestId('finish-questions-input'), '5000');
    fireEvent.press(screen.getByTestId('finish-questions-save'));
    expect(screen.getByTestId('finish-questions-message').props.children).toBe('0 ile 2000 arasında bir tam sayı gir.');
    expect(memory.sessions[0].questions).toBeUndefined();

    expect(screen.queryByTestId('today-questions')).toBeNull();
    fireEvent.changeText(screen.getByTestId('finish-questions-input'), '35');
    fireEvent.press(screen.getByTestId('finish-questions-save'));
    expect(memory.sessions[0].questions).toBe(35);
    expect(screen.getByTestId('finish-questions-message').props.children).toBe('35 soru kaydedildi.');
    expect(screen.getByLabelText('Kaç soru çözdün? (isteğe bağlı)')).toBeTruthy();
    // Today's line counts it next to the time (never as a rate).
    expect(screen.getByTestId('today-total').props.children).toBe('30 dk');
    expect(screen.getByTestId('today-questions').props.children).toBe('35 soru');
  });

  it('the question count is saved as typed, silently; an emptied box or a too large number clears it', () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    act(() => {
      jest.setSystemTime(Date.now() + 30 * 60_000);
      jest.advanceTimersByTime(1000);
    });
    fireEvent.press(screen.getByRole('button', { name: 'Bitir' }));
    const type = (value: string) => fireEvent.changeText(screen.getByTestId('finish-questions-input'), value);
    type('');
    expect(screen.getByTestId('finish-undo')).toBeTruthy();
    type('35');
    expect(memory.sessions[0].questions).toBe(35);
    expect(screen.queryByTestId('finish-questions-message')).toBeNull();
    type('5000');
    expect(memory.sessions[0].questions ?? null).toBeNull();
    expect(screen.getByTestId('finish-questions-message')).toBeTruthy();
    type('50');
    expect(memory.sessions[0].questions).toBe(50);
    type('');
    expect(memory.sessions[0].questions ?? null).toBeNull();
    expect(screen.queryByTestId('finish-questions-message')).toBeNull();
  });

  it('"Elle ekle" takes an optional count; a wrong one stops the entry with a message', () => {
    renderRouter(APP_DIR, { initialUrl: '/elle-ekle' });
    fireEvent.press(screen.getByTestId('manual-subject-kimya'));
    fireEvent.press(screen.getByTestId('manual-prev-day'));
    fireEvent.changeText(screen.getByTestId('manual-start-hour'), '10');
    fireEvent.changeText(screen.getByTestId('manual-duration-minutes'), '45');
    fireEvent.changeText(screen.getByTestId('manual-questions'), '9999');
    fireEvent.press(screen.getByTestId('manual-add'));
    expect(screen.getByTestId('manual-questions-error')).toBeTruthy();
    expect(memory.sessions).toHaveLength(0);
    fireEvent.changeText(screen.getByTestId('manual-questions'), '20');
    fireEvent.press(screen.getByTestId('manual-add'));
    expect(memory.sessions[0]).toMatchObject({ subjectId: 'kimya', source: 'manual', questions: 20 });
    expect(screen.getByText('20 soru')).toBeTruthy();
  });

  it('weekly: questions per day and subject; a subject row opens its report card', () => {
    memory.sessions = [
      studied('a', 'matematik', '2026-10-05T07:00:00Z', 90, { questions: 40 }),
      studied('b', 'matematik', '2026-10-06T07:00:00Z', 60, { questions: 25 }),
      studied('c', 'fizik', '2026-10-06T10:00:00Z', 30),
    ];
    renderRouter(APP_DIR, { initialUrl: '/haftalik' });
    expect(screen.getByTestId('weekly-total').props.children).toBe('3 sa');
    expect(screen.getByTestId('weekly-questions').props.children).toBe('Çözülen soru: 65');
    expect(screen.getByLabelText('Günlere göre çözülen soru. Pzt 40, Sal 25, Çar 0, Per 0, Cum 0, Cmt 0, Paz 0')).toBeTruthy();
    expect(screen.getByText('65 soru')).toBeTruthy();
    // No target yet: the card says where to set one.
    expect(screen.getByText('Bir dersin karnesinden ona haftalık hedef koyabilirsin.')).toBeTruthy();

    fireEvent.press(screen.getByTestId('weekly-subject-matematik'));
    expect(screen.getByTestId('report-screen')).toBeTruthy();
    expect(screen.getByTestId('report-week').props.children).toBe('2 sa 30 dk');
    expect(screen.getByTestId('report-total').props.children).toBe('2 sa 30 dk');
    expect(screen.getByTestId('report-questions').props.children).toBe(
      'Çözülen soru: bugün 0 · bu hafta 65 · toplam 65',
    );
  });

  it('weekly: subject percentages add up to 100 (largest remainder), like the share card', () => {
    memory.sessions = [
      studied('a', 'matematik', '2026-10-05T07:00:00Z', 20),
      studied('b', 'fizik', '2026-10-06T07:00:00Z', 20),
      studied('c', 'kimya', '2026-10-06T10:00:00Z', 20),
    ];
    renderRouter(APP_DIR, { initialUrl: '/haftalik' });
    // Plain rounding would give 33 + 33 + 33 = 99.
    expect(screen.getAllByText('%33')).toHaveLength(2);
    expect(screen.getAllByText('%34')).toHaveLength(1);
  });

  it('report card: weekly target with − / +, shown again in Haftalık; no ranking anywhere', () => {
    memory.sessions = [studied('a', 'matematik', '2026-10-05T07:00:00Z', 90)];
    renderRouter(APP_DIR, { initialUrl: '/karne/matematik' });
    expect(screen.getByLabelText('Matematik haftalık hedefi, azalt').props.accessibilityState?.disabled).toBe(true);
    fireEvent.press(screen.getByTestId('report-target-plus'));
    fireEvent.press(screen.getByTestId('report-target-plus'));
    fireEvent.press(screen.getByTestId('report-target-plus'));
    fireEvent.press(screen.getByTestId('report-target-plus'));
    expect(mockSubjectTargets.value).toEqual({ matematik: 120 });
    expect(screen.getByTestId('report-target-progress').props.children).toBe('1 sa 30 dk / 2 sa · %75');
    expect(screen.getByText('Hedefe 30 dk kaldı.')).toBeTruthy();
    expect(screen.queryByText(/sıra|sıralama/i)).toBeNull();

    act(() => router.push('/haftalik'));
    expect(screen.getByTestId('weekly-target-matematik').props.children).toBe('1 sa 30 dk / 2 sa · %75');
    expect(screen.getByLabelText('Matematik haftalık hedefi')).toBeTruthy();
  });

  it('report card brings time, topics and nets of one subject together', () => {
    memory.sessions = [studied('a', 'matematik', '2026-10-07T07:00:00Z', 45, { topicId: 'tyt.matematik.mutlak-deger' })];
    memory.topicStatuses = { 'tyt.matematik.temel-kavramlar': 'done', 'tyt.matematik.sayi-basamaklari': 'review' };
    memory.exams = [
      {
        id: 'e1',
        kind: 'TYT',
        scope: 'genel',
        bransSectionId: null,
        takenOn: '2026-10-01',
        totalNet: 25.5,
        createdAt: 1,
        analysisDoneAt: 2,
        scores: [{ sectionId: 'matematik', questions: 40, correct: 27, wrong: 6 }],
      },
    ];
    memory.marks = { e1: [{ sectionId: 'matematik', topicId: 'tyt.matematik.mutlak-deger', wrong: 4, blank: 1 }] };
    renderRouter(APP_DIR, { initialUrl: '/karne/matematik' });
    expect(screen.getByTestId('report-today').props.children).toBe('45 dk');
    expect(screen.getByTestId('report-topics-done').props.children).toBe('Bitti: 1');
    expect(screen.getByTestId('report-topics-review').props.children).toBe('Tekrar lazım: 1');
    expect(screen.getByTestId('report-net-TYT-matematik')).toBeTruthy();
    expect(screen.getByText('4 yanlış · 1 boş · çalıştığın: 45 dk')).toBeTruthy();
    expect(screen.getByTestId('report-missed-window').props.children).toBe(
      'Bu dersten konu işaretlediğin son 5 denemeye göre.',
    );
    fireEvent.press(screen.getByTestId('report-untouched-toggle'));
    expect(screen.getByText('Dokunulmamış konuları gizle')).toBeTruthy();

    // Another subject from the chips; its card has no nets yet.
    fireEvent.press(screen.getByTestId('report-subject-kimya'));
    expect(screen.getByTestId('report-today').props.children).toBe('0 dk');
    expect(screen.getByText('Bu ders için henüz deneme neti yok. Deneme ekleyince netlerin burada görünür.')).toBeTruthy();

    fireEvent.press(screen.getByTestId('report-open-topics'));
    expect(screen.getByTestId('topics-screen')).toBeTruthy();
    expect(screen.getByTestId('topics-subject-kimya').props.accessibilityState?.selected).toBe(true);
  });

  it('report card: a subject with no test of its own is not told to add an exam; the target line is explained', () => {
    memory.exams = [
      {
        id: 'e1',
        kind: 'TYT',
        scope: 'genel',
        bransSectionId: null,
        takenOn: '2026-10-01',
        totalNet: 25.5,
        createdAt: 1,
        analysisDoneAt: 2,
        scores: [{ sectionId: 'matematik', questions: 40, correct: 27, wrong: 6 }],
      },
    ];
    memory.netTargets = { 'TYT:matematik': 30 };
    renderRouter(APP_DIR, { initialUrl: '/karne/matematik' });
    expect(screen.queryByText('Kesik çizgi: hedef net.')).toBeNull();
    expect(screen.getByTestId('report-net-TYT-matematik-target').props.children).toBe('Hedef 30');
    expect(screen.getByTestId('report-net-TYT-matematik').props.accessibilityLabel).toContain('hedef 30 net');
    fireEvent.press(screen.getByTestId('report-subject-diger'));
    expect(screen.getByTestId('report-exams-empty').props.children).toBe('Bu dersin deneme formunda ayrı bir testi yok.');
  });

  it('report card for "Diğer": no exam form at all', () => {
    memory.profile = { ...ADULT_SAYISAL, examType: 'DIGER', yksArea: null };
    renderRouter(APP_DIR, { initialUrl: '/karne/genel' });
    expect(screen.getByTestId('report-exams-empty').props.children).toBe(
      'Bu sınav için deneme formu yok; deneme netleri burada görünmez.',
    );
  });

  it('entry points: the Karne shortcut on the timer and the button in Konular', () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    // Existing shortcuts are still there, Karne is added after them.
    expect(screen.getByTestId('open-topics')).toBeTruthy();
    expect(screen.getByTestId('open-weekly')).toBeTruthy();
    fireEvent.press(screen.getByTestId('open-report'));
    expect(screen.getByTestId('report-screen')).toBeTruthy();

    act(() => router.push('/konular'));
    fireEvent.press(screen.getByTestId('topics-subject-fizik'));
    fireEvent.press(screen.getByTestId('topics-open-report'));
    expect(screen.getByTestId('report-subject-fizik').props.accessibilityState?.selected).toBe(true);
  });

  it('monthly calendar: totals, best day, every day labelled; arrows move by month', () => {
    memory.sessions = [
      studied('a', 'matematik', '2026-10-01T07:00:00Z', 120),
      studied('b', 'fizik', '2026-10-03T07:00:00Z', 400),
      studied('c', 'kimya', '2026-09-15T07:00:00Z', 30),
    ];
    renderRouter(APP_DIR, { initialUrl: '/haftalik' });
    expect(screen.getByTestId('monthly-month').props.children).toBe('Ekim 2026');
    expect(screen.getByTestId('monthly-total').props.children).toBe('Toplam: 8 sa 40 dk');
    expect(screen.getByTestId('monthly-best').props.children).toBe('En çok: 3 Ekim 2026 · 6 sa 40 dk');
    // 1–6 Ekim: today (the 7th, nothing yet) is no rest day.
    expect(screen.getByText('Çalıştığın gün: 2/6')).toBeTruthy();
    expect(screen.getByText('Ara verdiğin gün: 4')).toBeTruthy();
    expect(screen.getByLabelText('3 Ekim 2026: 6 sa 40 dk')).toBeTruthy();
    expect(screen.getByLabelText('2 Ekim 2026: çalışma yok')).toBeTruthy();
    expect(screen.getByLabelText('20 Ekim 2026: henüz gelmedi')).toBeTruthy();
    const next = screen.getByTestId('monthly-next');
    expect(next.props.accessibilityState?.disabled ?? next.props['aria-disabled']).toBeTruthy();

    fireEvent.press(screen.getByTestId('monthly-prev'));
    expect(screen.getByTestId('monthly-month').props.children).toBe('Eylül 2026');
    expect(screen.getByTestId('monthly-total').props.children).toBe('Toplam: 30 dk');
    expect(screen.getByText('Çalıştığın gün: 1/30')).toBeTruthy();
    fireEvent.press(screen.getByTestId('monthly-prev'));
    expect(screen.getByTestId('monthly-empty')).toBeTruthy();
  });

  it('a month with only a few seconds of study keeps its total but has no day studied', () => {
    memory.sessions = [studied('a', 'matematik', '2026-10-01T07:00:00Z', 8 / 60)];
    renderRouter(APP_DIR, { initialUrl: '/haftalik' });
    expect(screen.queryByTestId('monthly-empty')).toBeNull();
    expect(screen.getByText('Çalıştığın gün: 0/6')).toBeTruthy();
  });

  it.each([
    [1, true],
    [8 / 60, false],
  ])('backup reminder after 6 days of study and one of %d min: shown = %s', (minutes, shown) => {
    memory.sessions = [1, 2, 3, 4, 5, 6].map((d) => studied(`s${d}`, 'fizik', `2026-10-0${d}T07:00:00Z`, d === 6 ? minutes : 30));
    memory.sessions.push(studied('s0', 'fizik', '2026-09-30T07:00:00Z', 30));
    renderRouter(APP_DIR, { initialUrl: '/' });
    expect(screen.queryByTestId('backup-nudge') !== null).toBe(shown);
  });

  it('history shows the questions of a day', () => {
    memory.sessions = [studied('a', 'matematik', '2026-10-06T07:00:00Z', 60, { questions: 30 })];
    renderRouter(APP_DIR, { initialUrl: '/gecmis' });
    expect(screen.getByTestId('history-questions-2026-10-06').props.children).toBe('30 soru');
  });

  it('widget: the exam countdown line follows the exam date', async () => {
    // A date of the student's own (the widget skips a timeline that looks like the last one sent).
    memory.examDates = { YKS: '2027-06-26' };
    renderRouter(APP_DIR, { initialUrl: '/' });
    await act(async () => {});
    expect(memory.widget[0].props.countdownLine).toBe('YKS’ye 262 gün');
    // The next day's entry says one day less.
    const tomorrow = memory.widget.find((e) => e.at === at('2026-10-07T21:00:00Z'));
    expect(tomorrow?.props.countdownLine).toBe('YKS’ye 261 gün');
  });
});

describe('accessibility names on key screens', () => {
  /** Roles a screen reader user acts on; each one needs a name of its own. */
  const ACTIONABLE = new Set(['button', 'switch', 'link', 'checkbox', 'radio', 'tab', 'togglebutton', 'adjustable', 'menuitem']);
  type Node = ReturnType<typeof screen.getByTestId>;

  const isInput = (node: Node): boolean => String(node.type) === 'TextInput';

  function textOf(node: Node | string): string {
    return typeof node === 'string' ? node : node.children.map(textOf).join('');
  }

  /** What VoiceOver reads as the element's name: its label, or else its text. */
  function nameOf(node: Node): string {
    const label = node.props.accessibilityLabel ?? node.props['aria-label'];
    if (typeof label === 'string') return label.trim();
    return isInput(node) ? '' : textOf(node).replace(/\s+/g, ' ').trim();
  }

  const roleOf = (node: Node): unknown => node.props.accessibilityRole ?? node.props.role;
  const idOf = (node: Node): string => node.props.testID ?? `${String(node.type)} "${textOf(node)}"`;

  /** Buttons, switches, links and text fields of the rendered screen (host elements). */
  function controls(): Node[] {
    return screen.root.findAll(
      (node) => typeof node.type === 'string' && (isInput(node) || ACTIONABLE.has(roleOf(node) as string)),
    );
  }

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(Date.parse('2026-10-07T09:00:00Z')); // Wednesday 12:00 Istanbul
    const now = Date.now();
    memory.profile = ADULT_SAYISAL;
    memory.dailyGoal = 120;
    memory.remindersConfirmed = true;
    memory.reminderPrefs = { daily: { enabled: true, hour: 20, minute: 0 }, longSession: { enabled: true, hours: 3 } };
    memory.topicStatuses = { 'tyt.fizik.basinc': 'done', 'ayt.matematik.turev': 'review' };
    memory.sessions = [
      { id: 's1', subjectId: 'fizik', topicId: null, startedAt: now - 3 * 3_600_000, endedAt: now - 2 * 3_600_000, pauses: [], durationMs: 3_600_000, source: 'timer' },
      { id: 's2', subjectId: 'matematik', topicId: null, startedAt: now - 26 * 3_600_000, endedAt: now - 25 * 3_600_000, pauses: [], durationMs: 3_600_000, source: 'manual' },
    ];
    const scores = (matematikWrong: number) => [
      { sectionId: 'turkce', questions: 40, correct: 30, wrong: 0 },
      { sectionId: 'matematik', questions: 40, correct: 30, wrong: matematikWrong },
    ];
    memory.exams = [
      { id: 'e1', kind: 'TYT', scope: 'genel', bransSectionId: null, takenOn: '2026-10-01', totalNet: 58.5, createdAt: 2, analysisDoneAt: null, scores: scores(6) },
      { id: 'e2', kind: 'TYT', scope: 'genel', bransSectionId: null, takenOn: '2026-09-24', totalNet: 60, createdAt: 1, analysisDoneAt: 1, scores: scores(0) },
    ];
    memory.marks = { e1: [{ sectionId: 'matematik', topicId: 'tyt.matematik.mutlak-deger', wrong: 2, blank: 1 }] };
  });

  it.each([
    '/',
    '/konular',
    '/hatirlaticilar',
    '/denemeler',
    '/ayarlar',
    '/paylas',
    '/yedek',
    '/karne/fizik',
    '/elle-ekle',
    '/deneme/yeni',
    '/deneme/e1',
    '/analiz/e1',
    '/haftalik',
    '/gecmis',
    '/hakkinda',
  ])('%s: every control has a role and a name of its own', (url) => {
    renderRouter(APP_DIR, { initialUrl: url });
    const found = controls();
    expect(found.length).toBeGreaterThan(0);
    // Anything pressable is announced as something (button, switch, link…), not as plain text.
    const pressable = screen.root.findAll(
      (node) => typeof node.type === 'string' && node.props.onClick !== undefined && !ACTIONABLE.has(roleOf(node) as string),
    );
    expect(pressable.map(idOf)).toEqual([]);
    expect(found.filter((node) => nameOf(node) === '').map(idOf)).toEqual([]);
    // The same name twice on one screen ("Bitti", "Saat") leaves a VoiceOver user guessing.
    const names = found.map(nameOf);
    expect(names.filter((name, i) => names.indexOf(name) !== i)).toEqual([]);
  });

  it.each([
    ['an adult', 2000],
    ['a 15–17 student (with the parent part)', 2009],
  ])('the "Yakında" preview for %s: nothing to press, every heading its own', (_who, birthYear) => {
    // The preview has no tab while the module is off (0.5.0): rendered on its own.
    render(<GroupsTeaser profile={{ ...ADULT_SAYISAL, birthYear }} />);
    const teaser = screen.getByTestId('groups-teaser');
    const own = (node: Node) => typeof node.type === 'string' && (isInput(node) || ACTIONABLE.has(roleOf(node) as string));
    expect(teaser.findAll(own).map(idOf)).toEqual([]);
    const headings = teaser.findAll((node) => typeof node.type === 'string' && roleOf(node) === 'header').map(nameOf);
    expect(headings.length).toBeGreaterThanOrEqual(birthYear === 2009 ? 7 : 6);
    expect(headings.filter((name, i) => headings.indexOf(name) !== i)).toEqual([]);
  });

  // States the resting screens above do not show: several entries with their own "Sil" (one being
  // confirmed), and the open topic picker, where TYT and AYT share topic names.
  it.each<[string, () => void]>([
    [
      '/elle-ekle with several entries, one asking "Bu kayıt silinsin mi?"',
      () => {
        const start = Date.now() - 50 * 3_600_000;
        memory.sessions.push({ id: 's3', subjectId: 'fizik', topicId: null, startedAt: start, endedAt: start + 1_800_000, pauses: [], durationMs: 1_800_000, source: 'manual' });
        renderRouter(APP_DIR, { initialUrl: '/elle-ekle' });
        fireEvent.press(screen.getByTestId('manual-delete-s2'));
      },
    ],
    [
      '/ with the topic picker open on Matematik',
      () => {
        renderRouter(APP_DIR, { initialUrl: '/' });
        fireEvent.press(screen.getByTestId('subject-matematik'));
        fireEvent.press(screen.getByTestId('topic-picker-toggle'));
        expect(screen.getByTestId('topic-tyt.matematik.fonksiyonlar').props.accessibilityLabel).toBe('TYT Fonksiyonlar');
      },
    ],
    [
      '/ right after a Bitir that reached the goal, with its topic to mark',
      () => {
        renderRouter(APP_DIR, { initialUrl: '/' });
        fireEvent.press(screen.getByTestId('subject-fizik'));
        fireEvent.press(screen.getByTestId('topic-picker-toggle'));
        fireEvent.press(screen.getByTestId('topic-tyt.fizik.basinc'));
        fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
        act(() => {
          jest.setSystemTime(Date.now() + 61 * 60_000);
          jest.advanceTimersByTime(1000);
        });
        fireEvent.press(screen.getByTestId('timer-finish'));
        // The summary with everything it can hold: the ring, the topic marks, the count, Geri al.
        for (const id of ['finish-goal-reached', 'goal-ring', 'finish-topic-done', 'finish-questions-save', 'finish-undo']) {
          expect(screen.getByTestId(id)).toBeTruthy();
        }
      },
    ],
  ])('%s: every control has a name of its own', (_, open) => {
    open();
    const names = controls().map(nameOf);
    expect(names.length).toBeGreaterThan(0);
    expect(names.filter((name) => name === '')).toEqual([]);
    expect(names.filter((name, i) => names.indexOf(name) !== i)).toEqual([]);
  });

  it('the "Sil" of an entry says which entry it deletes', () => {
    renderRouter(APP_DIR, { initialUrl: '/elle-ekle' });
    expect(screen.getByTestId('manual-delete-s2').props.accessibilityLabel).toBe('Sil: Matematik, 6 Ekim 2026 · 10:00, 1 sa');
    fireEvent.press(screen.getByTestId('manual-delete-s2'));
    expect(screen.getByTestId('manual-delete-yes-s2').props.accessibilityLabel).toBe('Sil: Matematik, 6 Ekim 2026 · 10:00, 1 sa');
  });

  it('more messages that appear after an action are read out, a repeated mistake again', async () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
    announce.mockClear();
    const said = (message: string) => announce.mock.calls.filter(([m]) => m === message).length;
    // Net target ("Hedefi kaydet") on Denemeler.
    renderRouter(APP_DIR, { initialUrl: '/denemeler' });
    fireEvent.press(screen.getByTestId('trend-section-matematik'));
    fireEvent.changeText(screen.getByTestId('trend-target-input'), '45');
    fireEvent.press(screen.getByTestId('trend-target-save'));
    fireEvent.press(screen.getByTestId('trend-target-save'));
    expect(said('0’dan büyük, en fazla 40 olan ve en çok iki ondalıklı bir net gir (ör. 30).')).toBe(2);
    // The note under "Önce yedek al" in the delete dialog.
    act(() => router.push('/ayarlar'));
    fireEvent.press(screen.getByTestId('settings-delete-all'));
    const backupFirst = alertButton('Önce yedek al');
    await act(async () => {
      backupFirst();
    });
    // The fixture's two-section TYT exams do not fit the TYT tables, so the note also says they would
    // be skipped on restore; what is checked here is that it reaches the system alert, which
    // VoiceOver reads by itself.
    expect(lastAlert().message).toMatch(
      /Yedek dosyası hazırlandı\..*Silmeden önce dosyayı bir yere kaydettiğinden emin ol; Etüt bunu kontrol edemez\.$/,
    );
    announce.mockRestore();
  });

  it('a wrong question count after Bitir is read out on each Kaydet', () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
    announce.mockClear();
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByTestId('subject-fizik'));
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    act(() => {
      jest.setSystemTime(Date.now() + 30 * 60_000);
      jest.advanceTimersByTime(1000);
    });
    fireEvent.press(screen.getByRole('button', { name: 'Bitir' }));
    fireEvent.changeText(screen.getByTestId('finish-questions-input'), '5000');
    fireEvent.press(screen.getByTestId('finish-questions-save'));
    fireEvent.press(screen.getByTestId('finish-questions-save'));
    expect(announce.mock.calls.filter(([m]) => m === '0 ile 2000 arasında bir tam sayı gir.')).toHaveLength(2);
    announce.mockRestore();
  });

  it('a Başla refused for the declared age is read out on each tap', () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
    announce.mockClear();
    const year = new Date().getUTCFullYear();
    memory.profile = null;
    memory.youngestBirthYear = year - 12;
    renderRouter(APP_DIR, { initialUrl: '/' });
    onboardTo('KPSS', year - 20);
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    const blocked = screen.getByTestId('onboarding-age-blocked').props.children;
    expect(announce.mock.calls.filter(([m]) => m === blocked)).toHaveLength(2);
    announce.mockRestore();
  });

  it('reminder toggles are switches named by their reminder', () => {
    memory.reminderPrefs = { daily: { enabled: true, hour: 20, minute: 0 }, longSession: { enabled: false, hours: 3 } };
    renderRouter(APP_DIR, { initialUrl: '/hatirlaticilar' });
    // The system switch (VoiceOver: "<name>, anahtar, açık/kapalı"); its state is the switch itself.
    const daily = screen.getByRole('switch', { name: 'Günlük çalışma hatırlatıcısı' });
    expect(daily.props.testID).toBe('reminder-daily-toggle');
    expect(daily.props.value).toBe(true);
    expect(screen.getByRole('switch', { name: 'Uzun oturum uyarısı' }).props.value).toBe(false);
  });

  it('topic marks name their topic, with the paper where TYT and AYT share a name', () => {
    renderRouter(APP_DIR, { initialUrl: '/konular' });
    fireEvent.press(screen.getByTestId('topics-subject-matematik'));
    expect(screen.getByTestId('topic-done-tyt.matematik.fonksiyonlar').props.accessibilityLabel).toBe('TYT Fonksiyonlar: Bitti');
    expect(screen.getByTestId('topic-done-ayt.matematik.fonksiyonlar').props.accessibilityLabel).toBe('AYT Fonksiyonlar: Bitti');
    expect(screen.getByTestId('topic-review-ayt.matematik.turev').props).toMatchObject({
      accessibilityLabel: 'AYT Türev: Tekrar lazım',
      accessibilityState: { selected: true },
    });
  });

  it('a study-time chart reads its values as durations, not as clock times', () => {
    renderRouter(APP_DIR, { initialUrl: '/gecmis' });
    // The bar shows "1:00"; VoiceOver hears "1 sa".
    expect(screen.getByLabelText(/^Grafik\. .*Bugün: 1 sa$/)).toBeTruthy();
  });

  it('a topic name both papers share carries its paper in the timer picker and the most-missed list', () => {
    memory.marks = {
      e1: [
        { sectionId: 'matematik', topicId: 'tyt.matematik.fonksiyonlar', wrong: 3, blank: 0 },
        { sectionId: 'matematik', topicId: 'ayt.matematik.fonksiyonlar', wrong: 2, blank: 0 },
      ],
    };
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByTestId('subject-matematik'));
    fireEvent.press(screen.getByTestId('topic-picker-toggle'));
    expect(screen.getByTestId('topic-tyt.matematik.fonksiyonlar').props.accessibilityLabel).toBe('TYT Fonksiyonlar');
    expect(screen.getByTestId('topic-ayt.matematik.fonksiyonlar').props.accessibilityLabel).toBe('AYT Fonksiyonlar');
    // A name of one paper only stays as it is.
    expect(screen.getByTestId('topic-ayt.matematik.turev').props.accessibilityLabel).toBe('Türev');
    fireEvent.press(screen.getByTestId('topic-ayt.matematik.fonksiyonlar'));
    // The picked topic and its row on the "Bugün tekrar" card.
    expect(screen.getAllByText('AYT Fonksiyonlar')).toHaveLength(2);

    act(() => router.push('/denemeler'));
    expect(screen.getByLabelText('TYT Fonksiyonlar: tekrar lazım')).toBeTruthy();
    expect(screen.getByLabelText('AYT Fonksiyonlar: tekrar lazım')).toBeTruthy();
  });

  it('an exam in the list is one button with a full sentence and a hint', () => {
    renderRouter(APP_DIR, { initialUrl: '/denemeler' });
    expect(screen.getByTestId('exam-item-0').props).toMatchObject({
      accessibilityRole: 'button',
      accessibilityLabel: 'TYT, 58,5 net, 1 Ekim 2026, Genel, analiz bekliyor',
      accessibilityHint: 'Denemenin ayrıntısını açar',
    });
    expect(screen.getByTestId('exam-item-1').props.accessibilityLabel).toBe('TYT, 60 net, 24 Eylül 2026, Genel');
  });

  it('a message that appears after an action is read out (manual entry error and success)', () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
    // React Native's jest setup already mocks it: spyOn returns that mock, with earlier tests' calls.
    announce.mockClear();
    renderRouter(APP_DIR, { initialUrl: '/elle-ekle' });
    fireEvent.press(screen.getByTestId('manual-change-time'));
    fireEvent.press(screen.getByTestId('manual-add'));
    const missing = 'Başlangıç saati ve süre eksik ya da yanlış: ikisini de yaz.';
    expect(announce).toHaveBeenLastCalledWith(missing);
    // The same mistake again is read out again (else the tap would seem to do nothing).
    fireEvent.press(screen.getByTestId('manual-add'));
    expect(announce.mock.calls.filter(([m]) => m === missing)).toHaveLength(2);
    fireEvent.changeText(screen.getByTestId('manual-start-hour'), '7');
    fireEvent.changeText(screen.getByTestId('manual-duration-minutes'), '30');
    fireEvent.press(screen.getByTestId('manual-add'));
    expect(announce).toHaveBeenLastCalledWith('Eklendi: 30 dk (elle)');
    announce.mockRestore();
  });
});

describe('App Store rating dialog (X-7)', () => {
  const exam = (id: string, takenOn: string): MockExamWithScores => ({
    id,
    kind: 'TYT',
    scope: 'genel',
    bransSectionId: null,
    takenOn,
    totalNet: 10,
    createdAt: 1,
    analysisDoneAt: 1,
    scores: [{ sectionId: 'turkce', questions: 40, correct: 10, wrong: 0 }],
  });
  const UNDER_15: Profile = { birthYear: 2013, examType: 'LGS', yksArea: null, soloOnly: true, createdAt: 0 };
  /** 30 min on each of the `days` days before today (12:00 Istanbul on 7 Oct 2026). */
  const pastDays = (days: number): CompletedSession[] =>
    Array.from({ length: days }, (_, i) => {
      const startedAt = Date.parse('2026-10-06T07:00:00Z') - i * 86_400_000;
      return {
        id: `p${i}`,
        subjectId: 'fizik',
        topicId: null,
        startedAt,
        endedAt: startedAt + 30 * 60_000,
        pauses: [],
        durationMs: 30 * 60_000,
        source: 'timer' as const,
      };
    });
  const flush = () => act(async () => {});
  async function saveExam() {
    fireEvent.press(screen.getByTestId('exams-add'));
    fireEvent.changeText(screen.getByTestId('exam-correct-turkce'), '10');
    fireEvent.press(screen.getByTestId('exam-save'));
    await flush();
  }
  /** Starts, studies 31 min and finishes on the timer tab. */
  function studyAndFinish() {
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    act(() => {
      jest.setSystemTime(Date.now() + 31 * 60_000);
      jest.advanceTimersByTime(1000);
    });
    fireEvent.press(screen.getByRole('button', { name: 'Bitir' }));
  }

  const originalAppState = AppState.currentState;
  const setAppState = (status: AppStateStatus) =>
    Object.defineProperty(AppState, 'currentState', { value: status, configurable: true, writable: true });

  beforeEach(() => {
    memory.profile = ADULT_SAYISAL;
    mockReview.askedAt = null;
    mockReview.requests = 0;
    setAppState('active');
    jest.useFakeTimers();
    jest.setSystemTime(Date.parse('2026-10-07T09:00:00Z'));
  });

  afterEach(() => {
    Object.defineProperty(AppState, 'currentState', { value: originalAppState, configurable: true, writable: true });
  });

  it('asks as the 2nd saved exam closes the form, then not again within 120 days', async () => {
    renderRouter(APP_DIR, { initialUrl: '/denemeler' });
    await saveExam();
    expect(memory.exams).toHaveLength(1);
    expect(mockReview.requests).toBe(0);

    memory.exams = [exam('a', '2026-09-24')];
    await saveExam();
    expect(memory.exams).toHaveLength(2);
    expect(mockReview).toMatchObject({ requests: 1, askedAt: Date.now() });

    memory.exams = memory.exams.slice(1);
    jest.setSystemTime(Date.now() + 119 * 86_400_000);
    await saveExam();
    expect(mockReview.requests).toBe(1);
  });

  it('never for an under-15 profile, and never while a session runs', async () => {
    memory.profile = UNDER_15;
    memory.exams = [exam('a', '2026-09-24'), exam('b', '2026-10-01')];
    renderRouter(APP_DIR, { initialUrl: '/denemeler' });
    fireEvent.press(screen.getByTestId('exams-add'));
    fireEvent.changeText(screen.getByTestId('exam-correct-turkce'), '10');
    fireEvent.press(screen.getByTestId('exam-save'));
    await flush();
    expect(memory.exams).toHaveLength(3);
    expect(mockReview.requests).toBe(0);
    screen.unmount();

    memory.profile = ADULT_SAYISAL;
    memory.exams = [exam('a', '2026-09-24'), exam('b', '2026-10-01')];
    renderRouter(APP_DIR, { initialUrl: '/' });
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    act(() => router.push('/deneme/yeni'));
    fireEvent.changeText(screen.getByTestId('exam-correct-turkce'), '10');
    fireEvent.press(screen.getByTestId('exam-save'));
    await flush();
    expect(memory.exams).toHaveLength(3);
    expect(memory.active).not.toBeNull();
    expect(mockReview.requests).toBe(0);
  });

  it('after a session that makes a 3-day goal streak, once "Geri al" is gone', async () => {
    memory.dailyGoal = 30;
    memory.sessions = pastDays(2);
    renderRouter(APP_DIR, { initialUrl: '/' });
    studyAndFinish();
    expect(screen.getByTestId('finish-goal-reached')).toBeTruthy();
    await flush();
    // The dialog never covers "Geri al".
    expect(screen.getByTestId('finish-undo')).toBeTruthy();
    expect(mockReview.requests).toBe(0);
    act(() => jest.advanceTimersByTime(UNDO_FINISH_MS + 1000));
    await flush();
    expect(screen.queryByTestId('finish-undo')).toBeNull();
    expect(mockReview.requests).toBe(1);
  });

  it('not when "Geri al" ends in the background or hours later (the phone was locked after Bitir)', async () => {
    memory.dailyGoal = 30;
    memory.sessions = pastDays(6);
    renderRouter(APP_DIR, { initialUrl: '/' });
    studyAndFinish();
    // Locked right after Bitir: the timer fires in the background.
    setAppState('background');
    act(() => jest.advanceTimersByTime(UNDO_FINISH_MS + 1000));
    await flush();
    expect(screen.queryByTestId('finish-undo')).toBeNull();
    expect(mockReview.requests).toBe(0);
    screen.unmount();

    setAppState('active');
    memory.sessions = pastDays(6);
    renderRouter(APP_DIR, { initialUrl: '/' });
    studyAndFinish();
    // The undo timer was paused while locked and fires when the app is opened 3 hours later.
    act(() => {
      jest.setSystemTime(Date.now() + 3 * 60 * 60_000);
      jest.advanceTimersByTime(UNDO_FINISH_MS + 1000);
    });
    await flush();
    expect(screen.queryByTestId('finish-undo')).toBeNull();
    expect(mockReview.requests).toBe(0);
  });

  it('not for a shorter streak, and not when a new session started within the undo window', async () => {
    memory.dailyGoal = 30;
    memory.sessions = pastDays(1);
    renderRouter(APP_DIR, { initialUrl: '/' });
    studyAndFinish();
    act(() => jest.advanceTimersByTime(UNDO_FINISH_MS + 1000));
    await flush();
    expect(mockReview.requests).toBe(0);
    screen.unmount();

    memory.sessions = pastDays(6);
    renderRouter(APP_DIR, { initialUrl: '/' });
    studyAndFinish();
    fireEvent.press(screen.getByRole('button', { name: 'Başla' }));
    act(() => jest.advanceTimersByTime(UNDO_FINISH_MS + 1000));
    await flush();
    expect(memory.active).not.toBeNull();
    expect(mockReview.requests).toBe(0);
  });
});

describe('Halka screens: settings rows, weekly tiles, onboarding brand', () => {
  const RN = jest.requireActual<typeof import('react-native')>('react-native');
  const studied = (id: string, subjectId: string, startIso: string, minutes: number): CompletedSession => ({
    id,
    subjectId,
    topicId: null,
    startedAt: Date.parse(startIso),
    endedAt: Date.parse(startIso) + minutes * 60_000,
    pauses: [],
    durationMs: minutes * 60_000,
    source: 'timer',
  });

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(Date.parse('2026-10-07T09:00:00Z')); // Wednesday 12:00 Istanbul
  });

  it('settings: section titles stand above their cards; screens open from rows, deleting is a tonal button', () => {
    memory.profile = ADULT_SAYISAL;
    renderRouter(APP_DIR, { initialUrl: '/ayarlar' });
    // Titles are headers outside the cards, written in capitals and read as written.
    for (const title of ['Profil', 'Günlük hedef', 'Pomodoro', 'Sayaç çalışırken', 'Hatırlatıcılar', 'Veriler', 'Yardım']) {
      expect(screen.getByRole('header', { name: title })).toBeTruthy();
    }
    expect(screen.getByText('SAYAÇ ÇALIŞIRKEN')).toBeTruthy();
    // Rows that open a screen are buttons named by their title (with a chevron), not tonal buttons.
    for (const id of ['settings-reminders', 'settings-open-backup', 'settings-open-guide', 'settings-show-tips', 'settings-open-about']) {
      const row = screen.getByTestId(id);
      expect(row.props.accessibilityRole).toBe('button');
      expect(RN.StyleSheet.flatten(row.props.style)?.backgroundColor).toBeUndefined();
    }
    expect(RN.StyleSheet.flatten(screen.getByTestId('settings-delete-all').props.style).backgroundColor).toBe(LIGHT.dangerSoft);
  });

  it('settings: the note on what "Nasıl çalışır" covers sits right under that row, not under "Turu yeniden göster" (V-14)', () => {
    memory.profile = ADULT_SAYISAL;
    renderRouter(APP_DIR, { initialUrl: '/ayarlar' });
    const section = screen.getByTestId('settings-open-guide').parent;
    let host = section;
    while (host !== null && typeof host.type !== 'string') host = host.parent;
    const order = (host?.findAll((n) => typeof n.type === 'string' && (n.props.testID?.startsWith('settings-') || n.props.children === 'Sayaç, net, seri ve yedek kısaca nasıl işliyor.')) ?? [])
      .map((n) => n.props.testID ?? 'note')
      .filter((id, i, all) => all.indexOf(id) === i);
    expect(order).toEqual(['settings-open-guide', 'note', 'settings-show-tips']);
  });

  it('weekly: the four tiles are each read as "name: value"', () => {
    memory.profile = ADULT_SAYISAL;
    memory.sessions = [
      studied('a', 'matematik', '2026-10-05T07:00:00Z', 60),
      studied('b', 'fizik', '2026-10-06T07:00:00Z', 120),
    ];
    renderRouter(APP_DIR, { initialUrl: '/haftalik' });
    expect(screen.getByLabelText('Toplam: 3 sa')).toBeTruthy();
    expect(screen.getByLabelText('Çalıştığın gün: 2/7')).toBeTruthy();
    expect(screen.getByLabelText('Çalıştığın günlerde ortalama: 1 sa 30 dk')).toBeTruthy();
    expect(screen.getByLabelText('En çok: 6 Ekim 2026 · 2 sa')).toBeTruthy();
  });

  it('onboarding: the ring brand band on top, Başla fixed under the scrolling page, nothing pre-selected (K-15)', () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    let page = screen.getByTestId('onboarding-screen');
    expect(within(page).getByTestId('onboarding-brand')).toBeTruthy();
    // The title grows like a header, not without limit: at accessibility sizes it left no question
    // on the first screen (IOS-10).
    expect(within(page).getByRole('header', { name: 'Etüt’e hoş geldin' }).props.maxFontSizeMultiplier).toBe(1.3);
    expect(within(page).queryByTestId('onboarding-next')).toBeNull();
    expect(screen.getAllByRole('button').filter((b) => b.props.accessibilityState?.selected === true)).toEqual([]);
    onboardTo('KPSS', null);
    page = screen.getByTestId('onboarding-screen');
    expect(within(page).queryByTestId('onboarding-start')).toBeNull();
    expect(within(page).queryByTestId('onboarding-demo')).toBeNull();
    expect(screen.getByTestId('onboarding-start').props.accessibilityState.disabled).toBe(true);
    expect(screen.getByTestId('onboarding-demo').props.accessibilityState.disabled).toBe(true);
    expect(screen.getAllByRole('button').filter((b) => b.props.accessibilityState?.selected === true)).toEqual([]);
  });
});

describe('study plan (0.5.0)', () => {
  beforeEach(() => {
    memory.profile = ADULT_SAYISAL;
    jest.useFakeTimers();
    jest.setSystemTime(Date.parse('2026-10-07T09:00:00Z')); // Wednesday, 12:00 Istanbul
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  /** All plain texts under a node. */
  const texts = (testID: string) =>
    screen
      .getByTestId(testID)
      .findAll((n) => typeof n.type === 'string' && typeof n.props.children === 'string')
      .map((n) => n.props.children as string);

  it('day one with no data: "Bugünün planı" lists real subjects and topics, and "Başlat" starts that subject', () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    expect(within(screen.getByTestId('plan-card')).getByText('Bugünün planı')).toBeTruthy();
    const first = texts('plan-block-0');
    // "<Ders> · <dk> dk" and "<Konu> · <neden>": a real topic name from the curriculum, not an id.
    expect(first[0]).toMatch(/^.+ · \d+ dk$/);
    expect(first[1]).toMatch(/^[A-ZÇĞİÖŞÜ].* · .+$/);
    expect(first[1]).not.toMatch(/tyt\.|ayt\./);
    expect(screen.getByTestId('plan-progress').props.children).toMatch(/^0\/\d+ tamam$/);
    fireEvent.press(screen.getByTestId('plan-block-start-0'));
    expect(memory.active).not.toBeNull();
    expect(memory.active?.topicId).toEqual(expect.any(String));
    // While the timer runs the card is out of the way.
    expect(screen.queryByTestId('plan-card')).toBeNull();
  });

  it('home order: Başla, then the reviews due today (3, the rest on request), then the plan', () => {
    const ids = ['dalgalar', 'basinc', 'madde-ve-ozellikleri', 'fizik-bilimine-giris'].map((t) => `tyt.fizik.${t}`);
    memory.topicStatuses = Object.fromEntries(ids.map((id) => [id, 'review' as const]));
    memory.topicTimes = Object.fromEntries(ids.map((id) => [id, Date.parse('2026-10-01T09:00:00Z')]));
    renderRouter(APP_DIR, { initialUrl: '/' });
    const order = screen.getAllByTestId(/^(timer-start|review-queue|plan-card)$/).map((n) => n.props.testID as string);
    expect(order).toEqual(['timer-start', 'review-queue', 'plan-card']);
    // Only what is shown for today is counted; the button gives no count.
    expect(screen.getByText('Bugün tekrar: 3 konu')).toBeTruthy();
    expect(screen.getByText('Daha fazla göster')).toBeTruthy();
    expect(screen.getByTestId('review-queue-tyt.fizik.basinc').props.accessibilityLabel).toMatch(
      /, Fizik · tekrar lazım dedin$/,
    );
    expect(screen.getAllByTestId(/^review-queue-tyt/)).toHaveLength(3);
    fireEvent.press(screen.getByTestId('review-queue-all'));
    expect(screen.getAllByTestId(/^review-queue-tyt/)).toHaveLength(4);
    expect(screen.getByText('Bugün tekrar: 3 konu')).toBeTruthy();
    expect(screen.queryByTestId('review-queue-all')).toBeNull();
    fireEvent.press(screen.getByTestId('review-queue-tyt.fizik.basinc'));
    expect(screen.getByTestId('topic-detail-next-review').props.children).toBe('Bugün');
    act(() => router.back());
    fireEvent.press(screen.getByTestId('timer-start'));
    expect(screen.queryByTestId('review-queue')).toBeNull();
  });

  it('review card with a long queue: each press adds at most 10, the button goes when all are shown', () => {
    const ids = topicGroupsForSubject('YKS', 'sayisal', 'matematik')
      .flatMap((g) => g.topics.map((t) => t.id))
      .filter((id) => id.startsWith('tyt.'))
      .slice(0, 15);
    expect(ids).toHaveLength(15);
    memory.topicStatuses = Object.fromEntries(ids.map((id) => [id, 'review' as const]));
    memory.topicTimes = Object.fromEntries(ids.map((id) => [id, Date.parse('2026-10-01T09:00:00Z')]));
    renderRouter(APP_DIR, { initialUrl: '/' });
    expect(screen.getAllByTestId(/^review-queue-tyt/)).toHaveLength(3);
    fireEvent.press(screen.getByTestId('review-queue-all'));
    expect(screen.getAllByTestId(/^review-queue-tyt/)).toHaveLength(13);
    expect(screen.getByText('Daha fazla göster')).toBeTruthy();
    expect(screen.getByText('Bugün tekrar: 3 konu')).toBeTruthy();
    fireEvent.press(screen.getByTestId('review-queue-all'));
    expect(screen.getAllByTestId(/^review-queue-tyt/)).toHaveLength(15);
    expect(screen.queryByTestId('review-queue-all')).toBeNull();
  });

  describe('review card opened with "Daha fazla göster" goes back to its first topics', () => {
    const rows = () => screen.queryAllByTestId(/^review-queue-(tyt|ayt)/).length;
    beforeEach(() => {
      const ids = topicGroupsForSubject('YKS', 'sayisal', 'matematik')
        .flatMap((g) => g.topics.map((t) => t.id))
        .filter((id) => id.startsWith('tyt.'))
        .slice(0, 15);
      memory.topicStatuses = Object.fromEntries(ids.map((id) => [id, 'review' as const]));
      memory.topicTimes = Object.fromEntries(ids.map((id) => [id, Date.parse('2026-10-01T09:00:00Z')]));
      renderRouter(APP_DIR, { initialUrl: '/' });
      fireEvent.press(screen.getByTestId('review-queue-all'));
      expect(rows()).toBe(13);
    });

    it('on a new day', () => {
      act(() => jest.advanceTimersByTime(61_000));
      expect(rows()).toBe(13); // the same day: stays open
      jest.setSystemTime(Date.now() + 24 * 3_600_000);
      act(() => jest.advanceTimersByTime(61_000));
      expect(rows()).toBe(3);
    });

    it('on entering and on leaving demo mode', async () => {
      act(() => router.push('/ayarlar'));
      await act(async () => fireEvent.press(screen.getByTestId('settings-demo-enter'))); // opens the timer
      expect(screen.getAllByTestId('demo-banner').length).toBeGreaterThan(0);
      expect(rows()).toBeLessThanOrEqual(3);
      act(() => fireEvent.press(screen.getAllByTestId('demo-exit')[0]));
      expect(rows()).toBe(3);
    });
  });

  it.each([1, 3])('review card with %i due topics (up to the limit): all shown, no button', (n) => {
    const ids = ['dalgalar', 'basinc', 'madde-ve-ozellikleri'].slice(0, n).map((t) => `tyt.fizik.${t}`);
    memory.topicStatuses = Object.fromEntries(ids.map((id) => [id, 'review' as const]));
    memory.topicTimes = Object.fromEntries(ids.map((id) => [id, Date.parse('2026-10-01T09:00:00Z')]));
    renderRouter(APP_DIR, { initialUrl: '/' });
    expect(screen.getByText(`Bugün tekrar: ${n} konu`)).toBeTruthy();
    expect(screen.getAllByTestId(/^review-queue-tyt/)).toHaveLength(n);
    expect(screen.queryByTestId('review-queue-all')).toBeNull();
  });

  it('the Plan tab opens on the week: 7 days, the phase and the weekly total', () => {
    renderRouter(APP_DIR, { initialUrl: '/' });
    act(() => router.push('/plan'));
    expect(screen.getByTestId('plan-week')).toBeTruthy();
    const toggle = screen.queryByTestId('plan-past-toggle');
    if (toggle !== null) fireEvent.press(toggle);
    for (let d = 0; d < 7; d++) expect(screen.getByTestId(`plan-day-${d}`)).toBeTruthy();
    expect(screen.getByTestId('plan-phase').props.children).toBe('Öğrenme dönemi');
    // Default availability without a daily goal: 5 × 120 + 2 × 180 dk = 16 sa.
    expect(screen.getByTestId('plan-week-total').props.children).toBe('Haftalık toplam: 16 sa');
    fireEvent.press(screen.getByTestId('plan-refresh'));
    expect(screen.getByTestId('plan-week')).toBeTruthy();
  });

  it('the Plan tab starts on Thursday and reveals the earlier days in order', () => {
    jest.setSystemTime(Date.parse('2026-10-08T09:00:00Z')); // Thursday, 12:00 Istanbul
    renderRouter(APP_DIR, { initialUrl: '/plan' });
    const visibleDays = () => screen.getAllByTestId(/^plan-day-[0-6]$/).map((day) => day.props.testID);
    expect(visibleDays()).toEqual(['plan-day-3', 'plan-day-4', 'plan-day-5', 'plan-day-6']);
    expect(within(screen.getByTestId('plan-day-3')).getByText(/^Bugün · /)).toBeTruthy();

    const toggle = screen.getByTestId('plan-past-toggle');
    expect(within(toggle).getByText('Geçen 3 günü göster')).toBeTruthy();
    fireEvent.press(toggle);
    expect(visibleDays()).toEqual(Array.from({ length: 7 }, (_, day) => `plan-day-${day}`));
    expect(screen.getByText('Geçen günleri gizle')).toBeTruthy();
  });

  it.each([
    ['2026-10-08', 'Sınava 1 gün', true],
    ['2026-10-06', 'Sınav günü bugün', true], // the second day of YKS
    ['2026-10-05', 'Sınav tarihi geçti', false],
  ])('the Plan tab counts an exam on %s from today: %s', (day, text, hasPhase) => {
    memory.examDates = { YKS: day };
    renderRouter(APP_DIR, { initialUrl: '/' });
    act(() => router.push('/plan'));
    expect(screen.getByTestId('plan-days-left').props.children).toBe(text);
    expect(screen.queryByTestId('plan-phase') !== null).toBe(hasPhase);
  });

  it('a stepper changes the availability: stored at once, the weekly total follows', () => {
    renderRouter(APP_DIR, { initialUrl: '/plan' });
    fireEvent.press(screen.getByTestId('plan-availability-0-plus'));
    expect(JSON.parse(mockKvRows.get('etut.studyAvailability.v1') ?? 'null')).toEqual({
      0: 135, 1: 120, 2: 120, 3: 120, 4: 120, 5: 180, 6: 180,
    });
    expect(screen.getByTestId('plan-week-total').props.children).toBe('Haftalık toplam: 16 sa 15 dk');
    fireEvent.press(screen.getByTestId('plan-availability-6-minus'));
    expect(screen.getByTestId('plan-week-total').props.children).toBe('Haftalık toplam: 16 sa');
  });

  it('"Dinlen" makes a day a rest day in one tap; off brings its earlier minutes back', () => {
    renderRouter(APP_DIR, { initialUrl: '/plan' });
    const monday = () => JSON.parse(mockKvRows.get('etut.studyAvailability.v1') ?? '{}')[0];
    const rest = () => screen.getByTestId('plan-availability-0-rest');
    expect(rest().props.accessibilityLabel).toBe('Pzt: dinlen');
    expect(rest().props.accessibilityState).toMatchObject({ checked: false });
    fireEvent.press(screen.getByTestId('plan-availability-0-plus'));
    fireEvent.press(rest());
    expect(monday()).toBe(0);
    expect(rest().props.accessibilityState).toMatchObject({ checked: true });
    expect(screen.getByTestId('plan-week-total').props.children).toBe('Haftalık toplam: 14 sa');
    fireEvent.press(rest());
    expect(monday()).toBe(135);
  });

  it('"Dinlen" off on a day with no earlier value gives the default, never 0', () => {
    memory.dailyGoal = 90; // Sunday is off by default
    renderRouter(APP_DIR, { initialUrl: '/plan' });
    fireEvent.press(screen.getByTestId('plan-availability-6-rest'));
    expect(JSON.parse(mockKvRows.get('etut.studyAvailability.v1') ?? '{}')[6]).toBe(90);
  });

  it('while the availability is edited the page is anchored to it; the week list scrolls as usual', () => {
    renderRouter(APP_DIR, { initialUrl: '/plan' });
    const anchor = () => screen.getByTestId('plan-screen').props.maintainVisibleContentPosition;
    expect(anchor()).toEqual({ minIndexForVisible: 0 });
    fireEvent(screen.getByTestId('plan-availability-area'), 'touchStart');
    expect(anchor()).toEqual({ minIndexForVisible: 2 });
    fireEvent(screen.getByTestId('plan-week'), 'touchStart');
    expect(anchor()).toEqual({ minIndexForVisible: 0 });
  });

  it('a daily goal above 8 hours: the default week is capped at 8 hours and "−" is stored', () => {
    memory.dailyGoal = 600;
    renderRouter(APP_DIR, { initialUrl: '/plan' });
    // Mon–Sat 480 dk, Sunday off: 6 × 8 sa.
    expect(screen.getByTestId('plan-week-total').props.children).toBe('Haftalık toplam: 48 sa');
    fireEvent.press(screen.getByTestId('plan-availability-0-minus'));
    expect(JSON.parse(mockKvRows.get('etut.studyAvailability.v1') ?? 'null')).toEqual({
      0: 465, 1: 480, 2: 480, 3: 480, 4: 480, 5: 480, 6: 0,
    });
    expect(screen.getByTestId('plan-week-total').props.children).toBe('Haftalık toplam: 47 sa 45 dk');
  });
});
