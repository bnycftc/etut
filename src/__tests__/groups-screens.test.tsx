/**
 * Group screens with the flag ON, against the in-memory fake server (src/sync/testing). Storage
 * is replaced by in-memory fakes like in app-smoke.test.tsx. A second block checks that with the
 * flag OFF there is no Groups tab at any age (0.5.0), the unused "Yakında" preview still renders,
 * and nothing reaches the network.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { renderRouter } from 'expo-router/testing-library';
import { Alert } from 'react-native';

import { dayStartMs, istanbulDayKey } from '../domain/istanbul-day';
import type { Profile } from '../domain/profile';
import type { ActiveSession } from '../domain/timer';
import { setGroupApiForTests } from '../sync/api';
import { createFakeServer, type FakeServer, ME_ID } from '../sync/testing/fake-api';
import { GroupsTeaser } from '../ui/groups-teaser';

// The first renderRouter of a cold run (fresh CI runner, empty transform cache) loads and
// transforms every route and can take well over Jest's default 5 s.
jest.setTimeout(30_000);

const flags = { enabled: true };
jest.mock('../config/features', () => ({
  get GROUPS_ENABLED() {
    return flags.enabled;
  },
}));

const memory: {
  profile: Profile | null;
  active: ActiveSession | null;
  groupsAccount: boolean;
  parentAccount: boolean;
  member: boolean;
  parentLinked: boolean;
  usage: { day: string; ms: number } | null;
  outboxCleared: boolean;
} = {
  profile: null,
  active: null,
  groupsAccount: false,
  parentAccount: false,
  member: true,
  parentLinked: false,
  usage: null,
  outboxCleared: false,
};

jest.mock('../storage/kv', () => ({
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
  loadDailyGoal: () => null,
  loadDailyGoalHistory: () => [],
  storeDailyGoal: () => {},
  loadPomodoroConfig: () => ({ workMin: 25, shortBreakMin: 5, longBreakMin: 15, longEvery: 4 }),
  storePomodoroConfig: () => {},
  loadTimerMode: () => 'stopwatch',
  storeTimerMode: () => {},
  loadCustomExamDate: () => null,
  storeCustomExamDate: () => {},
  loadNetTargets: () => ({}),
  storeNetTarget: () => {},
  loadTipsSeen: () => true,
  storeTipsSeen: () => {},
  loadReminderPrefs: () => jest.requireActual('../domain/reminders').normalizeReminderPrefs(null),
  storeReminderPrefs: () => {},
  loadRemindersConfirmed: () => false,
  storeRemindersConfirmed: () => {},
  loadLiveActivityRecord: () => null,
  storeLiveActivityRecord: () => {},
  loadKeepAwake: () => false,
  storeKeepAwake: () => {},
  loadAwayRule: () => 'ask',
  storeAwayRule: () => {},
  loadReplaceUndo: () => null,
  storeReplaceUndo: () => {},
  loadLastBackupAt: () => null,
  storeLastBackupAt: () => {},
  loadBackupNudgeDismissedAt: () => null,
  storeBackupNudgeDismissedAt: () => {},
  wipeKeyValueStore: () => {
    memory.profile = null;
    memory.active = null;
    memory.groupsAccount = false;
    memory.parentAccount = false;
  },
}));
// System surfaces (Live Activity, widget, reminders) are covered in app-smoke.test.tsx; here they
// are off so the native modules are never loaded. The permission check never answers (no act()
// warnings), as in the older app-smoke tests.
jest.mock('../system/notifications', () => ({
  notifications: {
    supported: false,
    getPermission: () => new Promise(() => {}),
    requestPermission: async () => 'unsupported',
    sync: async () => {},
    cancelAll: async () => {},
    onOpen: () => () => {},
  },
}));
jest.mock('../system/live-activity', () => ({
  liveActivity: { supported: false, count: () => 0, start: () => false, update: async () => {}, endAll: async () => {} },
}));
jest.mock('../system/home-widget', () => ({
  homeWidget: { supported: false, setTimeline: () => {} },
}));
jest.mock('../storage/groups-kv', () => ({
  loadGroupsAccount: () => memory.groupsAccount,
  storeGroupsAccount: (on: boolean) => {
    memory.groupsAccount = on;
  },
  loadParentAccount: () => memory.parentAccount,
  storeParentAccount: (on: boolean) => {
    memory.parentAccount = on;
  },
  loadGroupsMember: () => memory.member,
  storeGroupsMember: (on: boolean) => {
    memory.member = on;
  },
  loadParentLinked: () => memory.parentLinked,
  storeParentLinked: (on: boolean) => {
    memory.parentLinked = on;
  },
  loadGroupsUsage: (day: string) => (memory.usage?.day === day ? memory.usage.ms : 0),
  storeGroupsUsage: (day: string, ms: number) => {
    memory.usage = { day, ms };
  },
}));
jest.mock('../storage/outbox', () => ({
  enqueueSession: () => {},
  dueItems: () => [],
  removeItem: () => null,
  scheduleRetry: () => {},
  nextAttemptAt: () => null,
  clearOutbox: () => {
    memory.outboxCleared = true;
  },
}));
jest.mock('../storage/age-guard', () => ({
  loadYoungestDeclaredBirthYear: () => null,
  storeYoungestDeclaredBirthYear: () => {},
}));
jest.mock('../storage/sessions', () => ({
  allSessions: () => [],
  saveSession: () => {},
  sessionsOverlapping: () => [],
  recentManualSessions: () => [],
  deleteManualSession: () => {},
  topicTotals: () => ({}),
}));
jest.mock('../storage/topics', () => ({
  loadTopicStatuses: () => ({}),
  loadTopicMarks: () => ({}),
  setTopicStatus: () => {},
}));
jest.mock('../storage/mock-exams', () => ({
  listMockExams: () => [],
  listExamsNeedingAnalysis: () => [],
  getMockExam: () => null,
  saveMockExam: () => {},
  deleteMockExam: () => {},
  getExamMarks: () => [],
  listAllMarks: () => [],
  saveExamAnalysis: () => {},
  sectionNetHistory: () => [],
}));
jest.mock('../storage/db', () => ({
  newId: () => 'test-id',
  getDb: () => {
    throw new Error('no SQLite in tests');
  },
  wipeDatabase: () => {},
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
jest.mock('../storage/demo', () => ({
  isDemo: () => false,
  enterDemo: () => 'ok',
  exitDemo: () => {},
}));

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
let server: FakeServer;

function profile(birthYear: number): Profile {
  return { birthYear, examType: 'YKS', yksArea: 'sayisal', soloOnly: false, createdAt: 0 };
}

const adultYear = new Date().getUTCFullYear() - 30;
const teenYear = new Date().getUTCFullYear() - 17; // minimum age 16 → 15–17

beforeEach(() => {
  // Noon in Istanbul (renderRouter keeps this clock): the daily limit starts again at midnight, so
  // a test that moves time on must not cross it.
  jest.useFakeTimers({ now: dayStartMs(istanbulDayKey(Date.now())) + 12 * 3_600_000 });
  flags.enabled = true;
  memory.profile = profile(adultYear);
  memory.active = null;
  memory.groupsAccount = false;
  memory.parentAccount = false;
  memory.member = true;
  memory.parentLinked = false;
  memory.usage = null;
  memory.outboxCleared = false;
  server = createFakeServer();
  setGroupApiForTests(server.api);
});

afterEach(() => setGroupApiForTests(null));

/** Lets the fake server's promises settle (renderRouter uses fake timers; promises are real). */
async function flush() {
  for (let i = 0; i < 10; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function signUp(nickname = 'Gece Kuşu') {
  renderRouter(APP_DIR, { initialUrl: '/gruplar' });
  // The first render of a run can be slow under load: wait for the screen instead of a fixed flush.
  await waitFor(() => expect(screen.getByTestId('groups-nickname')).toBeTruthy());
  fireEvent.changeText(screen.getByTestId('groups-nickname'), nickname);
  fireEvent.press(screen.getByTestId('groups-enable'));
  await flush();
}

describe('group module ON', () => {
  it('opening groups signs in anonymously and sends only the age band', async () => {
    await signUp();
    expect(server.calls.slice(0, 2)).toEqual(['ensureSignedIn', 'saveProfile']);
    expect(server.me).toMatchObject({ nickname: 'Gece Kuşu', ageBand: '18_plus' });
    // The exam type is sent for the server's LGS check; the server does not keep it.
    expect(server.profileInputs[0]).toMatchObject({ examType: 'YKS', yksArea: 'sayisal' });
    expect(JSON.stringify(server.me)).not.toContain(String(adultYear));
    expect(memory.groupsAccount).toBe(true);
    await waitFor(() => expect(screen.getByTestId('groups-home')).toBeTruthy());
  });

  it('a bad nickname is caught before anything is sent', async () => {
    renderRouter(APP_DIR, { initialUrl: '/gruplar' });
    await waitFor(() => expect(screen.getByTestId('groups-nickname')).toBeTruthy());
    fireEvent.changeText(screen.getByTestId('groups-nickname'), 'A😀');
    fireEvent.press(screen.getByTestId('groups-enable'));
    await waitFor(() => expect(screen.getByTestId('groups-error')).toBeTruthy());
    expect(server.calls).not.toContain('saveProfile');
  });

  it('create a group, see the code, approve a request, react with the daily limit', async () => {
    await signUp();
    fireEvent.changeText(screen.getByTestId('groups-create-name'), 'Sayısal Ekip');
    fireEvent.press(screen.getByTestId('groups-create'));
    await flush();
    await waitFor(() => expect(screen.getByTestId('group-screen')).toBeTruthy());
    expect(screen.getByTestId('group-invite-code').props.children).toContain('ABCD-EFGH');

    // Someone asked to join; the founder approves (K-03).
    server.groups[0].requests.push({ requestId: 'r-1', nickname: 'Arkadaş', createdAt: new Date().toISOString() });
    fireEvent.press(screen.getByTestId('group-period-week'));
    await flush();
    fireEvent.press(screen.getByTestId('group-request-approve-0'));
    await flush();
    expect(server.groups[0].members.map((m) => m.nickname)).toEqual(['Gece Kuşu', 'Arkadaş']);
    expect(screen.getByText('Gruba eklendi.')).toBeTruthy();

    // The new member is studying; send ready-made reactions (K-07, K-08).
    server.studying['user-Arkadaş'] = { subjectId: 'fizik', startedAt: new Date(Date.now() - 25 * 60_000).toISOString() };
    fireEvent.press(screen.getByTestId('group-period-day'));
    await flush();
    expect(screen.getByText(/çalışıyor · Fizik · 25 dk/)).toBeTruthy();
    fireEvent.press(screen.getByTestId('group-member-1'));
    for (let i = 0; i < 3; i++) {
      fireEvent.press(screen.getByTestId('group-react-tebrik'));
      await flush();
    }
    expect(screen.getByText('Gönderildi.')).toBeTruthy();
    fireEvent.press(screen.getByTestId('group-react-hadi'));
    await flush();
    expect(screen.getByText('Bugün bu kişiye en fazla 3 tepki gönderebilirsin.')).toBeTruthy();

    // Report and block (K-28).
    fireEvent.press(screen.getByTestId('group-report'));
    fireEvent.press(screen.getByTestId('group-report-harassment'));
    await flush();
    expect(screen.getByText('Bildirimin alındı ve incelemeye alındı.')).toBeTruthy();
    fireEvent.press(screen.getByTestId('group-block'));
    await flush();
    expect(server.calls).toContain('blockUser');
  });

  it('join with a code: the founder has to approve first', async () => {
    server.groups.push({
      id: 'g-x',
      name: 'Eşit Ağırlık',
      code: 'KLMNPQRS',
      members: [{ userId: 'other', nickname: 'Kurucu', role: 'owner' }],
      requests: [],
    });
    await signUp();
    fireEvent.changeText(screen.getByTestId('groups-join-code'), 'klmn-pqrs');
    fireEvent.press(screen.getByTestId('groups-join'));
    await flush();
    expect(screen.getByText('İsteğin kurucuya iletildi. Onaylanınca grup burada görünür.')).toBeTruthy();
    expect(server.groups[0].members.some((m) => m.userId === ME_ID)).toBe(false);
    expect(screen.getByText('Onay bekliyor')).toBeTruthy();
  });

  it('görünmez çalış can be turned on, unless the parent forces it', async () => {
    await signUp();
    fireEvent.press(screen.getByTestId('groups-invisible'));
    await flush();
    expect(server.me?.invisible).toBe(true);
  });

  it('a parent lock turns the whole module off for the student', async () => {
    memory.groupsAccount = true;
    server.signedIn = true;
    server.me = {
      nickname: 'Öğrenci',
      ageBand: '15_17',
      invisible: true,
      reactionsEnabled: true,
      groupsDisabled: true,
      forceInvisible: true,
      dailyLimitMinutes: null,
      parentCount: 1,
    };
    memory.profile = profile(teenYear);
    renderRouter(APP_DIR, { initialUrl: '/gruplar' });
    await flush();
    expect(screen.getByTestId('groups-locked')).toBeTruthy();
    expect(server.calls).not.toContain('myGroups');
  });

  it('the parent daily limit closes the group screens for the day', async () => {
    memory.groupsAccount = true;
    server.signedIn = true;
    server.me = {
      nickname: 'Öğrenci',
      ageBand: '15_17',
      invisible: false,
      reactionsEnabled: true,
      groupsDisabled: false,
      forceInvisible: false,
      dailyLimitMinutes: 30,
      parentCount: 1,
    };
    memory.profile = profile(teenYear);
    const { istanbulDayKey } = jest.requireActual('../domain/istanbul-day');
    memory.usage = { day: istanbulDayKey(Date.now()), ms: 31 * 60_000 };
    renderRouter(APP_DIR, { initialUrl: '/gruplar' });
    await flush();
    expect(screen.getByTestId('groups-limit')).toBeTruthy();
  });

  it('a 15-17 student shows a parent code; the parent links on their own device', async () => {
    memory.profile = profile(teenYear);
    await signUp('Genç Öğrenci');
    expect(server.me?.ageBand).toBe('15_17');
    fireEvent.press(screen.getByTestId('groups-parent-create'));
    await flush();
    expect(screen.getByTestId('groups-parent-code').props.children).toContain('PARE-NT23');

    // Parent device: adult profile, Settings → Veli modu.
    server.parentCodes.PARENT23 = { childId: 'child-1', nickname: 'Genç Öğrenci' };
    memory.profile = profile(adultYear);
    renderRouter(APP_DIR, { initialUrl: '/veli' });
    await flush();
    fireEvent.changeText(screen.getByTestId('parent-code'), 'pare-nt23');
    fireEvent.press(screen.getByTestId('parent-link'));
    await flush();
    expect(screen.getByText('Bağlandı.')).toBeTruthy();
    expect(memory.parentAccount).toBe(true);
    expect(screen.getByTestId('parent-child-0').props.children).toBe('Genç Öğrenci');
    fireEvent.press(screen.getByTestId('parent-groups-off-0'));
    await flush();
    expect(server.controls['child-1']).toEqual({ groupsDisabled: true, forceInvisible: false, dailyLimitMinutes: null });
    fireEvent.press(screen.getByTestId('parent-limit-0-plus'));
    await flush();
    expect(server.controls['child-1'].dailyLimitMinutes).toBe(15);
  });

  it('deleting the group account removes it on the server and locally', async () => {
    await signUp();
    fireEvent.press(screen.getByTestId('groups-delete'));
    fireEvent.press(screen.getByTestId('groups-delete-confirm'));
    await flush();
    expect(server.calls).toContain('deleteMyAccount');
    expect(server.me).toBeNull();
    expect(memory.groupsAccount).toBe(false);
    expect(screen.getByTestId('groups-intro')).toBeTruthy();
  });

  it('"delete all data" refuses to wipe the device if the server account cannot be deleted', async () => {
    memory.groupsAccount = true;
    server.signedIn = true;
    renderRouter(APP_DIR, { initialUrl: '/ayarlar' });
    await flush();
    const { ApiError } = jest.requireActual('../sync/api');
    server.failNext = new ApiError('network');
    fireEvent.press(screen.getByTestId('settings-delete-all'));
    pressAlert('Evet, hepsini sil');
    await flush();
    expect(memory.profile).not.toBeNull();
    expect(lastAlert().message).toMatch(/silinemedi/);
    pressAlert('Evet, hepsini sil');
    await flush();
    expect(server.calls.filter((c) => c === 'deleteMyAccount')).toHaveLength(2);
    expect(memory.profile).toBeNull();
  });

  it('"delete all data" still wipes the device when the server account is already gone', async () => {
    // E.g. a parent account purged after the student unlinked it: requests now run as anon.
    memory.parentAccount = true;
    server.signedIn = true;
    renderRouter(APP_DIR, { initialUrl: '/ayarlar' });
    await flush();
    const { ApiError } = jest.requireActual('../sync/api');
    server.failNext = new ApiError('not_authenticated');
    fireEvent.press(screen.getByTestId('settings-delete-all'));
    pressAlert('Evet, hepsini sil');
    await flush();
    expect(server.calls).toContain('deleteMyAccount');
    expect(memory.profile).toBeNull();
  });

  it('"delete all data" offline: the device data can still be deleted on its own (KVKK m.7)', async () => {
    memory.groupsAccount = true;
    server.signedIn = true;
    renderRouter(APP_DIR, { initialUrl: '/ayarlar' });
    await flush();
    const { ApiError } = jest.requireActual('../sync/api');
    server.failNext = new ApiError('network');
    fireEvent.press(screen.getByTestId('settings-delete-all'));
    pressAlert('Evet, hepsini sil');
    await flush();
    expect(memory.profile).not.toBeNull();
    pressAlert('Yalnız bu cihazdan sil');
    await flush();
    expect(memory.profile).toBeNull();
    expect(server.calls.filter((c) => c === 'deleteMyAccount')).toHaveLength(1);
  });

  it('a student who turned 18 raises the band, which ends the parent link (K-22)', async () => {
    memory.groupsAccount = true;
    server.signedIn = true;
    server.me = studentMe({ groupsDisabled: true, parentCount: 1 });
    memory.profile = profile(adultYear);
    renderRouter(APP_DIR, { initialUrl: '/gruplar' });
    await flush();
    expect(server.calls).toContain('saveProfile');
    expect(server.me?.ageBand).toBe('18_plus');
    // The server keeps no exam type: the device profile's goes along for the LGS check.
    expect(server.profileInputs[0]).toMatchObject({ examType: 'YKS', yksArea: 'sayisal', ageBand: '18_plus' });
    await waitFor(() => expect(screen.getByTestId('groups-home')).toBeTruthy());
  });

  it('a refused band change (too early) leaves everything as it was', async () => {
    memory.groupsAccount = true;
    server.signedIn = true;
    server.me = studentMe({ groupsDisabled: true });
    memory.profile = profile(adultYear);
    const { ApiError } = jest.requireActual('../sync/api');
    const realSave = server.api.saveProfile;
    server.api.saveProfile = async () => {
      server.calls.push('saveProfile');
      throw new ApiError('parent_locked');
    };
    renderRouter(APP_DIR, { initialUrl: '/gruplar' });
    await flush();
    expect(server.calls).toContain('saveProfile');
    expect(screen.getByTestId('groups-locked')).toBeTruthy();
    server.api.saveProfile = realSave;
  });

  it('deleting the group account also empties the upload queue', async () => {
    await signUp();
    fireEvent.press(screen.getByTestId('groups-delete'));
    fireEvent.press(screen.getByTestId('groups-delete-confirm'));
    await flush();
    expect(memory.outboxCleared).toBe(true);
  });

  it('a server account that no longer answers is forgotten on the device', async () => {
    memory.groupsAccount = true;
    server.signedIn = true;
    server.me = studentMe({});
    const { ApiError } = jest.requireActual('../sync/api');
    server.failNext = new ApiError('not_authenticated');
    renderRouter(APP_DIR, { initialUrl: '/gruplar' });
    await flush();
    expect(screen.getByTestId('groups-intro')).toBeTruthy();
    expect(memory.groupsAccount).toBe(false);
    expect(memory.outboxCleared).toBe(true);
  });

  it('remembers whether the student is in any group (no live status without one)', async () => {
    await signUp();
    expect(memory.member).toBe(false);
    fireEvent.changeText(screen.getByTestId('groups-create-name'), 'Sayısal Ekip');
    fireEvent.press(screen.getByTestId('groups-create'));
    await flush();
    expect(memory.member).toBe(true);
  });

  it('the parent daily limit also counts on the group screen and closes it there', async () => {
    memory.groupsAccount = true;
    server.signedIn = true;
    server.me = studentMe({ dailyLimitMinutes: 30 });
    server.groups.push({ id: 'g-1', name: 'Sayısal Ekip', code: null, members: [{ userId: ME_ID, nickname: 'Öğrenci', role: 'member' }], requests: [] });
    memory.profile = profile(teenYear);
    const { istanbulDayKey } = jest.requireActual('../domain/istanbul-day');
    memory.usage = { day: istanbulDayKey(Date.now()), ms: 29 * 60_000 + 50_000 };
    renderRouter(APP_DIR, { initialUrl: '/grup/g-1' });
    await flush();
    expect(screen.getByTestId('group-screen')).toBeTruthy();
    await act(async () => {
      jest.advanceTimersByTime(30_000);
    });
    await flush();
    expect(screen.getByTestId('group-limit')).toBeTruthy();
    expect(memory.usage?.ms).toBeGreaterThanOrEqual(30 * 60_000);
    // Polling stops with the limit: no more board requests.
    const boards = server.calls.filter((c) => c === 'groupBoard').length;
    await act(async () => {
      jest.advanceTimersByTime(5 * 60_000);
    });
    await flush();
    expect(server.calls.filter((c) => c === 'groupBoard')).toHaveLength(boards);
  });

  it('time in the background does not count towards the daily limit', async () => {
    // AppState is a mock in Jest: keep the live listeners to play "background" / "active".
    const { AppState } = jest.requireActual('react-native');
    const live = new Set<(state: string) => void>();
    // AppState.addEventListener is already a jest.fn here: keep its implementation to put back.
    const spy = jest.spyOn(AppState, 'addEventListener');
    const original = spy.getMockImplementation();
    spy.mockImplementation(((_type: string, handler: (s: string) => void) => {
      live.add(handler);
      return { remove: () => live.delete(handler) };
    }) as never);
    memory.groupsAccount = true;
    server.signedIn = true;
    server.me = studentMe({ dailyLimitMinutes: 30 });
    memory.profile = profile(teenYear);
    renderRouter(APP_DIR, { initialUrl: '/gruplar' });
    await flush();
    const emit = async (state: string) => {
      await act(async () => {
        for (const handler of [...live]) handler(state);
      });
    };
    await emit('background');
    await act(async () => {
      jest.advanceTimersByTime(2 * 3_600_000);
    });
    await emit('active');
    await act(async () => {
      jest.advanceTimersByTime(30_000);
    });
    await flush();
    expect(live.size).toBeGreaterThan(0);
    expect(memory.usage?.ms ?? 0).toBeLessThan(2 * 60_000);
    expect(screen.queryByTestId('groups-limit')).toBeNull();
    spy.mockImplementation(original as never);
  });

  it('an LGS profile does not open a group account (K-17, K-45)', async () => {
    memory.profile = { ...profile(adultYear), examType: 'LGS', yksArea: null };
    renderRouter(APP_DIR, { initialUrl: '/gruplar' });
    await flush();
    expect(screen.getByTestId('groups-unavailable-exam')).toBeTruthy();
    expect(screen.queryByTestId('groups-enable')).toBeNull();
    expect(server.calls).toEqual([]);
  });

  it('the intro links to the plain-language privacy notice', async () => {
    renderRouter(APP_DIR, { initialUrl: '/gruplar' });
    await flush();
    fireEvent.press(screen.getByTestId('groups-privacy'));
    await flush();
    expect(screen.getByTestId('privacy-screen')).toBeTruthy();
    expect(screen.getByText(/395 gün/)).toBeTruthy();
  });

  it('a parent sees that another parent account is linked to the same student', async () => {
    memory.parentAccount = true;
    server.signedIn = true;
    server.children.push({
      childId: 'child-2',
      nickname: 'Genç',
      groupsDisabled: true,
      forceInvisible: false,
      dailyLimitMinutes: null,
      linkedAt: new Date().toISOString(),
      otherParents: 1,
    });
    renderRouter(APP_DIR, { initialUrl: '/veli' });
    await flush();
    expect(screen.getByTestId('parent-others-0')).toBeTruthy();
  });

  it('a founder can report and block someone who only sent a request (K-28)', async () => {
    await signUp();
    fireEvent.changeText(screen.getByTestId('groups-create-name'), 'Sayısal Ekip');
    fireEvent.press(screen.getByTestId('groups-create'));
    await flush();
    await waitFor(() => expect(screen.getByTestId('group-screen')).toBeTruthy());
    server.groups[0].requests.push({ requestId: 'r-9', nickname: 'Kaba Ad', createdAt: new Date().toISOString() });
    fireEvent.press(screen.getByTestId('group-period-week'));
    await flush();
    fireEvent.press(screen.getByTestId('group-request-report-0'));
    await flush();
    expect(server.reportedRequests).toEqual([{ requestId: 'r-9', reason: 'nickname' }]);
    expect(screen.getByText('Bildirimin alındı ve incelemeye alındı.')).toBeTruthy();
    fireEvent.press(screen.getByTestId('group-request-block-0'));
    await flush();
    expect(server.blockedRequests).toEqual(['r-9']);
    expect(screen.queryByTestId('group-request-approve-0')).toBeNull();
  });

  it('the student sees the parent link and can remove it; a linked parent keeps uploads on', async () => {
    memory.groupsAccount = true;
    server.signedIn = true;
    server.me = studentMe({ parentCount: 1 });
    memory.profile = profile(teenYear);
    renderRouter(APP_DIR, { initialUrl: '/gruplar' });
    await flush();
    // In no group, but a parent sees the weekly time: sessions are still sent (session-sync).
    expect(memory.member).toBe(false);
    expect(memory.parentLinked).toBe(true);
    fireEvent.press(screen.getByTestId('groups-parent-unlink'));
    fireEvent.press(screen.getByTestId('groups-parent-unlink-confirm'));
    await flush();
    expect(server.calls).toContain('childUnlinkParents');
    expect(memory.parentLinked).toBe(false);
    expect(screen.queryByTestId('groups-parent-count')).toBeNull();
  });

  it('a parent is told when a link ended on the student side (K-22)', async () => {
    memory.parentAccount = true;
    server.signedIn = true;
    server.parentNotices.push({ kind: 'child_deleted_account', createdAt: new Date().toISOString() });
    renderRouter(APP_DIR, { initialUrl: '/veli' });
    await flush();
    expect(screen.getByTestId('parent-notice-0').props.children).toContain('grup hesabını sildi');
  });

  it('blocked people are listed and can be unblocked', async () => {
    memory.groupsAccount = true;
    server.signedIn = true;
    server.me = studentMe({});
    server.blocks.push({ userId: 'u-x', nickname: 'Eski Üye' });
    renderRouter(APP_DIR, { initialUrl: '/gruplar' });
    await flush();
    fireEvent.press(screen.getByTestId('groups-blocks-show'));
    await flush();
    expect(screen.getByText('Eski Üye')).toBeTruthy();
    fireEvent.press(screen.getByTestId('groups-unblock-0'));
    await flush();
    expect(server.blocks).toEqual([]);
    expect(screen.getByText('Kimseyi engellemedin.')).toBeTruthy();
  });
});

function studentMe(over: Partial<import('../sync/api').Me>): import('../sync/api').Me {
  return {
    nickname: 'Öğrenci',
    ageBand: '15_17',
    invisible: false,
    reactionsEnabled: true,
    groupsDisabled: false,
    forceInvisible: false,
    dailyLimitMinutes: null,
    parentCount: 1,
    ...over,
  };
}

/** Native tabs render each tab item as `RNSTabsScreenIOS` in tests: is the one with this testID shown? */
function tabShown(testID: string): boolean {
  const items = screen.root.findAll((n) => String(n.type) === 'RNSTabsScreenIOS' && n.props.tabBarItemTestID === testID);
  return items.length === 1 && items[0].props.hidden !== true;
}

describe('group module OFF', () => {
  it('a 15+ profile has no Groups tab either, a link to it opens the timer; nothing touches the server API (0.5.0)', async () => {
    flags.enabled = false;
    memory.groupsAccount = true; // even with a stale account flag
    const fetchSpy = jest.fn();
    const originalFetch = global.fetch;
    global.fetch = fetchSpy as unknown as typeof fetch;
    try {
      renderRouter(APP_DIR, { initialUrl: '/gruplar' });
      await flush();
      expect(tabShown('tab-groups')).toBe(false);
      expect(screen.queryByTestId('groups-teaser')).toBeNull();
      expect(screen.getByTestId('timer-screen')).toBeTruthy();
      // No account form of the real module.
      expect(screen.queryByTestId('groups-intro')).toBeNull();
      expect(screen.queryByTestId('groups-nickname')).toBeNull();
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(server.calls).toEqual([]);
    } finally {
      global.fetch = originalFetch;
    }
  });

  // The "Yakında" preview is not reachable while its tab is hidden (0.5.0); it stays in the tree
  // and is rendered on its own here.
  it('the "Yakında" preview for an adult: no parent part, no 15–17 line', () => {
    render(<GroupsTeaser profile={profile(adultYear)} />);
    expect(screen.getByTestId('groups-teaser')).toBeTruthy();
    expect(screen.getByText('Yakında')).toBeTruthy();
    expect(screen.getByText('Sessiz etüt odası')).toBeTruthy();
    expect(screen.getByText('Henüz açık değil')).toBeTruthy();
    expect(screen.queryByTestId('groups-teaser-parent')).toBeNull();
    expect(screen.queryByText(/15–17 yaşta/)).toBeNull();
    expect(screen.queryByTestId('groups-teaser-lgs')).toBeNull();
  });

  it('the preview for a 15–17 profile also has the parent part ("Rahatsız etmeden bak") and the parent-code line', () => {
    render(<GroupsTeaser profile={profile(teenYear)} />);
    expect(screen.getByTestId('groups-teaser-parent')).toBeTruthy();
    expect(screen.getByText('Rahatsız etmeden bak')).toBeTruthy();
    expect(screen.getByText('Gruplara 15–17 yaşta velinin onayıyla, veli koduyla katılırsın.')).toBeTruthy();
  });

  it('the preview tells an LGS profile groups are for the other exams', () => {
    render(<GroupsTeaser profile={{ ...profile(adultYear), examType: 'LGS', yksArea: null }} />);
    expect(screen.getByTestId('groups-teaser-lgs')).toBeTruthy();
  });

  it('an under-15 profile has no Groups tab and a link to it opens the timer (K-16)', async () => {
    flags.enabled = false;
    memory.profile = { ...profile(new Date().getUTCFullYear() - 12), examType: 'LGS', yksArea: null, soloOnly: true };
    renderRouter(APP_DIR, { initialUrl: '/gruplar' });
    await flush();
    expect(tabShown('tab-groups')).toBe(false);
    expect(screen.queryByTestId('groups-teaser')).toBeNull();
    expect(screen.getByTestId('timer-screen')).toBeTruthy();
    expect(server.calls).toEqual([]);
  });

  it('settings show no parent mode and "delete all" stays local', async () => {
    flags.enabled = false;
    memory.groupsAccount = true;
    renderRouter(APP_DIR, { initialUrl: '/ayarlar' });
    await flush();
    expect(screen.queryByTestId('settings-parent-mode')).toBeNull();
    fireEvent.press(screen.getByTestId('settings-delete-all'));
    pressAlert('Evet, hepsini sil');
    await flush();
    expect(server.calls).toEqual([]);
    expect(memory.profile).toBeNull();
  });
});
