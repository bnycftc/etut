import {
  BACKUP_FORMAT,
  BACKUP_MAX_BYTES,
  BACKUP_SCHEMA_VERSION,
  type BackupData,
  type BackupExam,
  backupFileName,
  buildBackupFile,
  canUndoReplace,
  EMPTY_SETTINGS,
  importedProfile,
  keepSettingsNotInFile,
  mergeBackup,
  parseBackup,
  readReplaceUndo,
  REPLACE_UNDO_MS,
  replaceUndoComplete,
  replaceUndoExpired,
  serializeBackup,
} from '../backup';
import { buildManualSession } from '../manual-entry';
import { DEFAULT_REMINDER_PREFS } from '../reminders';
import type { Profile } from '../profile';
import {
  capStudyTime,
  type CompletedSession,
  creditAway,
  finishSession,
  onAppBackground,
  onAppForeground,
  onAppLaunch,
  pauseSession,
  resumeSession,
  skipBreak,
  startSession,
} from '../timer';

const T0 = Date.parse('2026-10-01T07:00:00Z');
const DAY_MS = 24 * 3_600_000;
const EXPORTED = T0 + DAY_MS;

function session(id: string, overrides: Partial<CompletedSession> = {}): CompletedSession {
  return {
    id,
    subjectId: 'fizik',
    topicId: 'tyt.fizik.basinc',
    startedAt: T0,
    endedAt: T0 + 3_600_000,
    pauses: [{ start: T0 + 600_000, end: T0 + 900_000, kind: 'manual' }],
    durationMs: 3_300_000,
    source: 'timer',
    ...overrides,
  };
}

function exam(id: string, overrides: Partial<BackupExam> = {}): BackupExam {
  return {
    id,
    kind: 'AYT_EA',
    scope: 'genel',
    bransSectionId: null,
    takenOn: '2026-10-02',
    createdAt: T0,
    analysisDoneAt: null,
    scores: [
      { sectionId: 'matematik', questions: 40, correct: 30, wrong: 6 },
      { sectionId: 'edebiyat', questions: 24, correct: 20, wrong: 2 },
      { sectionId: 'tarih1', questions: 10, correct: 8, wrong: 1 },
      { sectionId: 'cografya1', questions: 6, correct: 6, wrong: 0 },
    ],
    marks: [{ sectionId: 'matematik', topicId: 'ayt.matematik.fonksiyonlar', wrong: 3, blank: 1 }],
    ...overrides,
  };
}

const DATA: BackupData = {
  sessions: [session('s1'), session('s2', { source: 'manual', pauses: [], durationMs: 3_600_000, topicId: null })],
  exams: [exam('e1')],
  topicProgress: [{ topicId: 'tyt.fizik.basinc', status: 'done', updatedAt: 10 }],
  settings: {
    dailyGoalMinutes: 120,
    pomodoro: { workMin: 30, shortBreakMin: 5, longBreakMin: 15, longEvery: 4 },
    timerMode: 'pomodoro',
    examDates: { YKS: '2027-06-19' },
    netTargets: { 'TYT:matematik': 30 },
    lastSubject: 'fizik',
  },
};

const PROFILE: Profile = { birthYear: 2008, examType: 'YKS', yksArea: 'esit_agirlik', soloOnly: false, createdAt: 1 };

function fileText(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({ ...buildBackupFile(DATA, PROFILE, EXPORTED, '0.2.0'), ...overrides });
}

function parsed(text: string) {
  const result = parseBackup(text);
  if (!result.ok) throw new Error(`expected a valid backup, got ${result.error}`);
  return result.file;
}

describe('backup file format', () => {
  it('derives study time from the span and the union of overlapping pauses', () => {
    const edited = session('edited', { durationMs: 600_000, pauses: [
      { start: T0 + 300_000, end: T0 + 900_000, kind: 'away' },
      { start: T0 + 600_000, end: T0 + 1_200_000, kind: 'break' },
    ] });
    expect(parsed(fileText({ sessions: [edited] })).sessions[0].durationMs).toBe(2_700_000);
  });

  it('preserves manual and capped timer durations on import', () => {
    const manual = buildManualSession('m', { subjectId: 'fizik', topicId: null, startMs: T0, durationMs: 600_000 });
    const away = onAppForeground(onAppBackground(startSession('a', 'fizik', T0), T0 + 3_600_000), T0 + 7_200_000);
    const capped = capStudyTime(finishSession(away, T0 + 13 * 3_600_000), 10 * 3_600_000);
    expect(capped.durationMs).toBe(10 * 3_600_000);
    expect(parsed(fileText({ sessions: [manual, capped] })).sessions).toEqual([manual, capped]);
  });

  it('round-trips optional timer and reminder choices and merges only unset choices', () => {
    const settings: BackupData['settings'] = {
      ...DATA.settings, keepAwake: true, awayRule: 'ask', reminders: { prefs: DEFAULT_REMINDER_PREFS, confirmed: true },
    };
    const file = parsed(fileText({ settings }));
    expect(file.settings).toEqual(settings);
    expect(readReplaceUndo(fileText({ settings }))?.file.settings).toEqual(settings);
    const device = { ...DATA, settings: { ...DATA.settings, keepAwake: false } };
    expect(mergeBackup(device, file, 'replace').settings).toEqual(settings);
    expect(mergeBackup(device, file, 'merge').settings).toEqual({ ...settings, keepAwake: false });
  });

  it('round-trips every record and setting', () => {
    const file = buildBackupFile(DATA, PROFILE, EXPORTED, '0.2.0');
    expect(file).toMatchObject({ format: BACKUP_FORMAT, schemaVersion: BACKUP_SCHEMA_VERSION, exportedAt: EXPORTED });
    expect(file.profile).toEqual({ birthYear: 2008, examType: 'YKS', yksArea: 'esit_agirlik' });
    const back = parsed(serializeBackup(file));
    expect(back).toEqual(file);
  });

  it('reads back what the timer itself records, even a session left paused for a week', () => {
    const DAY = 24 * 3_600_000;
    // Paused after an hour, finished 8 days later.
    const paused = finishSession(pauseSession(startSession('long1', 'fizik', T0), T0 + 3_600_000), T0 + 8 * DAY);
    // Sent to the background after an hour, back 8 days later.
    const away = finishSession(
      onAppForeground(onAppBackground(startSession('long2', 'kimya', T0), T0 + 3_600_000), T0 + 8 * DAY),
      T0 + 8 * DAY + 60_000,
    );
    for (const s of [paused, away]) expect(s.endedAt - s.startedAt).toBeGreaterThan(7 * DAY);
    const file = buildBackupFile({ ...DATA, sessions: [paused, away] }, PROFILE, T0 + 8 * DAY, '0.2.0');
    expect(parsed(serializeBackup(file)).sessions).toEqual([paused, away]);
  });

  it('reads back any session the timer can finish (random pause, away and pomodoro runs)', () => {
    // Small deterministic PRNG (mulberry32) so a failure is reproducible.
    let seed = 0x5eed;
    const rand = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const step = () => Math.floor(rand() * (rand() < 0.1 ? 9 * DAY_MS : 2 * 3_600_000));
    const sessions: CompletedSession[] = [];
    let latest = T0;
    for (let i = 0; i < 200; i++) {
      const pomodoro = rand() < 0.5 ? { workMin: 25, shortBreakMin: 5, longBreakMin: 15, longEvery: 4 } : null;
      let now = T0 + Math.floor(rand() * 30 * DAY_MS);
      let s = startSession(`r${i}`, 'fizik', now, { pomodoro });
      for (let k = Math.floor(rand() * 12); k > 0; k--) {
        now += step();
        const r = rand();
        if (r < 0.2) s = pauseSession(s, now);
        else if (r < 0.4) s = resumeSession(s, now);
        else if (r < 0.55) s = onAppBackground(s, now);
        else if (r < 0.7) s = onAppForeground(s, now);
        else if (r < 0.8) s = creditAway(s);
        else if (r < 0.9) s = skipBreak(s, now);
        else s = onAppLaunch(s, now);
      }
      now += step();
      sessions.push(finishSession(s, now));
      latest = Math.max(latest, now);
    }
    const file = buildBackupFile({ ...DATA, sessions }, PROFILE, latest, '0.2.0');
    expect(parsed(serializeBackup(file)).sessions).toEqual(sessions);
    // The clock may be right when recording and behind when backing up (or the other way round).
    const early = buildBackupFile({ ...DATA, sessions }, PROFILE, T0 - 30 * DAY_MS, '0.2.0');
    expect(parsed(serializeBackup(early)).sessions).toEqual(sessions);
  });

  it('reads back a session recorded while the clock was days ahead, backed up after it was fixed', () => {
    const ahead = finishSession(startSession('ahead', 'fizik', EXPORTED + 2 * DAY_MS), EXPORTED + 2 * DAY_MS + 1_000);
    const file = buildBackupFile({ ...DATA, sessions: [ahead] }, PROFILE, EXPORTED, '0.2.0');
    const result = parseBackup(serializeBackup(file));
    expect(result).toMatchObject({ ok: true, skippedSessions: 0 });
    expect(result.ok && result.file.sessions).toEqual([ahead]);
  });

  it('a wrong-clock session is left out and counted, the rest of the file still loads', () => {
    const skip = (bad: CompletedSession) => {
      const result = parseBackup(fileText({ sessions: [session('ok'), bad] }));
      if (!result.ok) throw new Error(result.error);
      return { kept: result.file.sessions.map((s) => s.id), skipped: result.skippedSessions };
    };
    const want = { kept: ['ok'], skipped: 1 };
    // Clock reset to 2001 / 2015.
    expect(skip(finishSession(startSession('old', 'fizik', Date.UTC(2001, 0, 1)), Date.UTC(2001, 0, 1, 1)))).toEqual(want);
    expect(skip(session('old', { startedAt: Date.UTC(2015, 5, 1), endedAt: Date.UTC(2015, 5, 1, 1), pauses: [] }))).toEqual(want);
    // Year 11476: would make a day-by-day walk run ~3.5 million days.
    expect(skip(session('far', { endedAt: 3e14 }))).toEqual(want);
    // Clock jumped decades ahead mid-session (2016 → 2099): longer than a year.
    expect(skip(session('long', { startedAt: Date.UTC(2016, 0, 2), endedAt: Date.UTC(2099, 10, 30), pauses: [] }))).toEqual(want);
    // A malformed session still rejects the whole file.
    expect(parseBackup(fileText({ sessions: [session('ok'), session('bad', { endedAt: T0 - 1 })] }))).toEqual({
      ok: false,
      error: 'invalid',
    });
  });

  it('the file date is only shown, any date a clock can show is accepted', () => {
    const error = (overrides: Record<string, unknown>) => {
      const result = parseBackup(fileText(overrides));
      return result.ok ? null : result.error;
    };
    expect(error({ exportedAt: 0 })).toBeNull();
    expect(error({ exportedAt: Date.UTC(2100, 0, 2) })).toBeNull();
    expect(error({ exportedAt: 9e15 })).toBe('invalid');
    expect(error({ exportedAt: 8.64e15 })).toBe('invalid');
    expect(error({ exportedAt: -1 })).toBe('invalid');
  });

  it('file name carries the day', () => {
    expect(backupFileName('2026-10-04')).toBe('etut-yedek-2026-10-04.json');
  });

  it('accepts a UTF-8 BOM and missing optional parts', () => {
    const minimal = JSON.stringify({
      format: BACKUP_FORMAT,
      schemaVersion: 1,
      exportedAt: T0,
      sessions: [],
      exams: [],
      topicProgress: [],
    });
    const file = parsed('﻿' + minimal);
    expect(file.profile).toBeNull();
    expect(file.settings).toEqual(EMPTY_SETTINGS);
  });
});

describe('backup validation', () => {
  const error = (text: string) => {
    const result = parseBackup(text);
    return result.ok ? null : result.error;
  };

  it('tells apart non-JSON, other JSON, newer versions and too large files', () => {
    expect(error('not json')).toBe('not_json');
    expect(error('{"a":1}')).toBe('not_backup');
    expect(error('[]')).toBe('not_backup');
    expect(error(fileText({ schemaVersion: BACKUP_SCHEMA_VERSION + 1 }))).toBe('too_new');
    expect(error(fileText({ schemaVersion: 0 }))).toBe('invalid');
    expect(error(fileText({ schemaVersion: '1' }))).toBe('invalid');
    expect(error(' '.repeat(BACKUP_MAX_BYTES + 1))).toBe('too_large');
  });

  it.each([
    ['duplicate session id', { sessions: [session('x'), session('x')] }],
    ['session ending before it starts', { sessions: [session('x', { endedAt: T0 - 1 })] }],
    ['duration longer than the session', { sessions: [session('x', { durationMs: 3_600_001 })] }],
    ['unknown source', { sessions: [{ ...session('x'), source: 'server' }] }],
    ['id with odd characters', { sessions: [session('x"; DROP TABLE')] }],
    ['paper that is not text', { exams: [{ ...exam('e'), kind: 42 }] }],
    ['question count that is not a number', { exams: [exam('e', { scores: [{ sectionId: 'matematik', questions: '40', correct: 1, wrong: 0 } as never] })] }],
    ['duplicate section in an exam', { exams: [exam('e', { scores: [exam('e').scores[0], exam('e').scores[0]] })] }],
    ['correct + wrong above the questions', { exams: [exam('e', { scores: [...exam('e').scores.slice(1), { sectionId: 'matematik', questions: 40, correct: 35, wrong: 6 }] })] }],
    ['more tagged wrong answers than wrong answers', { exams: [exam('e', { marks: [{ sectionId: 'matematik', topicId: 't', wrong: 7, blank: 0 }] })] }],
    ['mark on a section the exam does not have', { exams: [exam('e', { marks: [{ sectionId: 'fizik', topicId: 't', wrong: 1, blank: 0 }] })] }],
    ['branch exam without its section', { exams: [exam('e', { scope: 'brans', bransSectionId: null })] }],
    ['topic timestamp outside the calendar', { topicProgress: [{ topicId: 't', status: 'review', updatedAt: Number.MAX_SAFE_INTEGER }] }],
    ['exam timestamp outside the calendar', { exams: [exam('e', { createdAt: Number.MAX_SAFE_INTEGER })] }],
    ['analysis timestamp outside the calendar', { exams: [exam('e', { analysisDoneAt: Number.MAX_SAFE_INTEGER })] }],
    ['session timestamp outside the calendar', { sessions: [session('s', { endedAt: Number.MAX_SAFE_INTEGER })] }],
    ['invalid keep-awake setting', { settings: { keepAwake: 'true' } }],
    ['invalid away rule', { settings: { awayRule: 'ignore' } }],
    ['invalid reminder time', { settings: { reminders: { confirmed: true, prefs: {
      ...DEFAULT_REMINDER_PREFS, daily: { enabled: true, hour: 24, minute: 0 },
    } } } }],
    ['unknown topic status', { topicProgress: [{ topicId: 't', status: 'maybe', updatedAt: 1 }] }],
    ['net target that is not a number', { settings: { netTargets: { 'TYT:fizik': '5' } } }],
    ['net target key without a section', { settings: { netTargets: { TYT: 5 } } }],
    ['net target with more than two decimals', { settings: { netTargets: { 'TYT:matematik': 10.125 } } }],
    ['bad exam date', { settings: { examDates: { YKS: '19.06.2027' } } }],
    ['exam date not on the calendar', { settings: { examDates: { YKS: '2026-00-00' } } }],
    ['exam taken on a day that does not exist', { exams: [exam('e', { takenOn: '2026-99-99' })] }],
    ['exam taken on 30 February', { exams: [exam('e', { takenOn: '2026-02-30' })] }],
    ['bad birth year', { profile: { birthYear: 'iki bin', examType: 'YKS', yksArea: 'sayisal' } }],
    ['YKS profile without an area', { profile: { birthYear: 2008, examType: 'YKS', yksArea: null } }],
  ])('rejects the whole file: %s', (_name, overrides) => {
    expect(error(fileText(overrides))).toBe('invalid');
  });

  it('an old file whose exams no longer fit the exam tables still loads; only those exams are left out', () => {
    // E.g. ÖSYM changed a question count after the file was made, or a paper/section was dropped.
    const result = parseBackup(
      fileText({
        exams: [
          exam('ok'),
          exam('count', { scores: [{ sectionId: 'matematik', questions: 41, correct: 1, wrong: 0 }, ...exam('e').scores.slice(1)] }),
          exam('missing', { scores: exam('e').scores.slice(1), marks: [] }),
          { ...exam('paper'), kind: 'AYT_XYZ' },
          exam('gone', { scope: 'brans', bransSectionId: 'astronomi', scores: [{ sectionId: 'astronomi', questions: 10, correct: 5, wrong: 0 }], marks: [] }),
        ],
        settings: { ...DATA.settings, netTargets: { 'TYT:matematik': 30, 'TYT:fizik': 8, 'XYZ:matematik': 5, 'TYT:astronomi': 2 } },
      }),
    );
    if (!result.ok) throw new Error(result.error);
    expect(result.file.exams.map((e) => e.id)).toEqual(['ok']);
    expect(result.skippedExams).toBe(4);
    expect(result.file.settings.netTargets).toEqual({ 'TYT:matematik': 30 });
    expect(result.skippedTargets).toBe(3);
    // Sessions, topics and the other settings are all there.
    expect(result.file.sessions).toHaveLength(DATA.sessions.length);
    expect(result.file.topicProgress).toEqual(DATA.topicProgress);
    expect(result.file.settings.dailyGoalMinutes).toBe(120);
    expect(result.skippedSessions).toBe(0);
  });

  it('net targets with two decimals (LGS thirds such as 16,67) round-trip like the app accepts them', () => {
    const targets = { 'TYT:matematik': 30, 'TYT:fizik': 5.3, 'LGS:turkce': 16.67, 'LGS:fen': 18.33 };
    const file = parsed(fileText({ settings: { ...DATA.settings, netTargets: targets } }));
    expect(file.settings.netTargets).toEqual(targets);
    expect(parsed(serializeBackup(file)).settings.netTargets).toEqual(targets);
  });

  it('a current file skips nothing', () => {
    expect(parseBackup(fileText())).toMatchObject({ ok: true, skippedSessions: 0, skippedExams: 0, skippedTargets: 0 });
  });

  it('"Geri al" copy: wrong-clock sessions are kept when asked', () => {
    const old = session('old', { startedAt: Date.UTC(2001, 0, 1), endedAt: Date.UTC(2001, 0, 1, 1), pauses: [], durationMs: 3_600_000 });
    const text = fileText({ sessions: [session('ok'), old] });
    expect(parseBackup(text)).toMatchObject({ ok: true, skippedSessions: 1 });
    const kept = parseBackup(text, { keepWrongClockSessions: true });
    expect(kept.ok && kept.file.sessions.map((s) => s.id)).toEqual(['ok', 'old']);
  });

  it('"Geri al" copy: read back with wrong-clock sessions, and complete only when nothing is lost', () => {
    const old = session('old', { startedAt: Date.UTC(2001, 0, 1), endedAt: Date.UTC(2001, 0, 1, 1), pauses: [], durationMs: 3_600_000 });
    const copy = readReplaceUndo(fileText({ sessions: [session('ok'), old] }));
    expect(copy?.file.sessions.map((s) => s.id)).toEqual(['ok', 'old']);
    expect(copy && replaceUndoComplete(copy)).toBe(true);

    // An exam and a net target that no longer fit the exam tables can not be put back: counted.
    const stale = readReplaceUndo(
      fileText({
        exams: [exam('ok'), { ...exam('paper'), kind: 'AYT_XYZ' }],
        settings: { ...DATA.settings, netTargets: { 'TYT:matematik': 30, 'TYT:fizik': 8 } },
      }),
    );
    expect(stale).toMatchObject({ lostExams: 1, lostTargets: 1 });
    expect(stale?.file.exams.map((e) => e.id)).toEqual(['ok']);
    expect(stale && replaceUndoComplete(stale)).toBe(false);

    expect(readReplaceUndo('{"format":"etut-yedek"')).toBeNull();
  });

  it('"Geri al" is offered for a day after the replace', () => {
    expect(canUndoReplace(T0, T0)).toBe(true);
    expect(canUndoReplace(T0, T0 + REPLACE_UNDO_MS - 1)).toBe(true);
    expect(canUndoReplace(T0, T0 + REPLACE_UNDO_MS)).toBe(false);
    // A clock set back before the first copy still keeps it eligible.
    expect(canUndoReplace(T0, T0 - 1)).toBe(true);
    // Deleted only when the day is over, not for a clock that is behind.
    expect(replaceUndoExpired(T0, T0 + REPLACE_UNDO_MS)).toBe(true);
    expect(replaceUndoExpired(T0, T0 + REPLACE_UNDO_MS - 1)).toBe(false);
    expect(replaceUndoExpired(T0, T0 - 1)).toBe(false);
  });

  it('a branch exam has exactly its section', () => {
    const brans = exam('b', {
      scope: 'brans',
      bransSectionId: 'tarih1',
      scores: [{ sectionId: 'tarih1', questions: 10, correct: 5, wrong: 2 }],
      marks: [],
    });
    expect(parsed(fileText({ exams: [brans] })).exams[0].bransSectionId).toBe('tarih1');
  });

  it('pauses outside the session are clipped, old pauses without a kind become manual', () => {
    const odd = { ...session('x'), pauses: [{ start: T0 - 5000, end: T0 + 1000 }] };
    expect(parsed(fileText({ sessions: [odd] })).sessions[0].pauses).toEqual([
      { start: T0, end: T0 + 1000, kind: 'manual' },
    ]);
  });

  it('settings are normalised (goal and pomodoro clamped into range)', () => {
    const file = parsed(
      fileText({
        settings: { dailyGoalMinutes: 5, pomodoro: { workMin: 500, shortBreakMin: 5, longBreakMin: 15, longEvery: 4 } },
      }),
    );
    expect(file.settings.dailyGoalMinutes).toBe(15);
    expect(file.settings.pomodoro?.workMin).toBe(120);
  });
});

describe('merging a backup', () => {
  const device: BackupData = {
    sessions: [session('s1', { subjectId: 'kimya' }), session('d1')],
    exams: [exam('e1', { takenOn: '2026-09-30' })],
    topicProgress: [
      { topicId: 'tyt.fizik.basinc', status: 'review', updatedAt: 20 },
      { topicId: 'only.here', status: 'done', updatedAt: 1 },
    ],
    settings: { ...EMPTY_SETTINGS, dailyGoalMinutes: 60, examDates: { LGS: '2027-06-13' } },
  };

  it('merge: this device wins on the same id, missing records are added', () => {
    const merged = mergeBackup(device, DATA, 'merge');
    expect(merged.sessions.map((s) => s.id)).toEqual(['s1', 'd1', 's2']);
    expect(merged.sessions[0].subjectId).toBe('kimya');
    expect(merged.exams).toHaveLength(1);
    expect(merged.exams[0].takenOn).toBe('2026-09-30');
  });

  it('merge: the newer topic mark wins', () => {
    const merged = mergeBackup(device, DATA, 'merge');
    expect(merged.topicProgress).toEqual(
      expect.arrayContaining([
        { topicId: 'tyt.fizik.basinc', status: 'review', updatedAt: 20 },
        { topicId: 'only.here', status: 'done', updatedAt: 1 },
      ]),
    );
    const newer = mergeBackup(device, { ...DATA, topicProgress: [{ topicId: 'tyt.fizik.basinc', status: 'done', updatedAt: 30 }] }, 'merge');
    expect(newer.topicProgress.find((t) => t.topicId === 'tyt.fizik.basinc')?.status).toBe('done');
  });

  it('merge: settings set here stay, missing ones come from the file', () => {
    const { settings } = mergeBackup(device, DATA, 'merge');
    expect(settings.dailyGoalMinutes).toBe(60);
    expect(settings.pomodoro).toEqual(DATA.settings.pomodoro);
    expect(settings.examDates).toEqual({ YKS: '2027-06-19', LGS: '2027-06-13' });
    expect(settings.netTargets).toEqual({ 'TYT:matematik': 30 });
  });

  it('is idempotent: importing the same file again changes nothing', () => {
    for (const mode of ['merge', 'replace'] as const) {
      const once = mergeBackup(device, DATA, mode);
      expect(mergeBackup(once, DATA, mode)).toEqual(once);
    }
  });

  it('replace: exactly the file data', () => {
    expect(mergeBackup(device, DATA, 'replace')).toEqual(DATA);
  });

  it('settings an older file does not have stay as they are here; the ones it has are used', () => {
    const reminders = { prefs: DEFAULT_REMINDER_PREFS, confirmed: true };
    const here: BackupData['settings'] = { ...device.settings, keepAwake: true, awayRule: 'ask', reminders };
    expect(keepSettingsNotInFile(here, DATA.settings)).toEqual({
      ...DATA.settings,
      keepAwake: true,
      awayRule: 'ask',
      reminders,
    });
    const full: BackupData['settings'] = {
      ...DATA.settings,
      keepAwake: false,
      awayRule: 'count',
      reminders: { ...reminders, confirmed: false },
    };
    expect(keepSettingsNotInFile(here, full)).toEqual(full);
    // Not set in either: no empty keys.
    expect(Object.keys(keepSettingsNotInFile(device.settings, DATA.settings))).toEqual(Object.keys(DATA.settings));
  });
});

describe('K-17: the age on import', () => {
  const year = 2026;
  const adult: Profile = { birthYear: 2000, examType: 'YKS', yksArea: 'sayisal', soloOnly: false, createdAt: 7 };

  it('an older age in the file is ignored', () => {
    expect(importedProfile(adult, { birthYear: 1980, examType: 'KPSS', yksArea: null }, 'merge', year)).toEqual(adult);
  });

  it('a younger age in the file wins (the lower age), and can only turn groups off', () => {
    const next = importedProfile(adult, { birthYear: 2014, examType: 'YKS', yksArea: 'sayisal' }, 'merge', year);
    expect(next).toMatchObject({ birthYear: 2014, soloOnly: true, createdAt: 7 });
  });

  it('an under-15 device stays under 15 whatever the file says', () => {
    const child: Profile = { birthYear: 2013, examType: 'LGS', yksArea: null, soloOnly: true, createdAt: 1 };
    const next = importedProfile(child, { birthYear: 1990, examType: 'YKS', yksArea: 'sozel' }, 'replace', year);
    expect(next).toMatchObject({ birthYear: 2013, soloOnly: true });
    // Replace takes the exam and area (settings, not age data).
    expect(next).toMatchObject({ examType: 'YKS', yksArea: 'sozel' });
  });

  it('a birth year the picker can not offer (edited file) is ignored, it does not lock the age', () => {
    for (const birthYear of [2200, 2025, year - 7]) {
      const next = importedProfile(adult, { birthYear, examType: 'YKS', yksArea: 'sayisal' }, 'merge', year);
      expect(next).toEqual(adult);
    }
    // The youngest year the picker offers still counts (lower age wins).
    expect(importedProfile(adult, { birthYear: year - 8, examType: 'YKS', yksArea: 'sayisal' }, 'merge', year)).toMatchObject({
      birthYear: year - 8,
      soloOnly: true,
    });
  });

  it('merge keeps the exam of this device; a file without a profile changes nothing', () => {
    expect(importedProfile(adult, { birthYear: 2000, examType: 'KPSS', yksArea: null }, 'merge', year).examType).toBe('YKS');
    expect(importedProfile(adult, null, 'replace', year)).toEqual(adult);
  });
});

describe('backup version 2: question counts and weekly subject targets', () => {
  const V2: BackupData = {
    ...DATA,
    sessions: [session('q1', { questions: 40 }), session('q2', { source: 'manual', pauses: [], durationMs: 3_600_000 })],
    settings: { ...DATA.settings, subjectWeeklyTargets: { matematik: 480, fizik: 90 } },
  };

  it('round-trips the counts and targets', () => {
    const file = buildBackupFile(V2, PROFILE, EXPORTED, '0.4.0');
    expect(file.schemaVersion).toBe(BACKUP_SCHEMA_VERSION);
    const back = parsed(serializeBackup(file));
    expect(back).toEqual(file);
    expect(back.sessions[0].questions).toBe(40);
    expect('questions' in back.sessions[1]).toBe(false);
    expect(back.settings.subjectWeeklyTargets).toEqual({ matematik: 480, fizik: 90 });
  });

  it('a version 1 file (written before this version) still loads, with neither', () => {
    const v1 = JSON.stringify({ ...buildBackupFile(DATA, PROFILE, EXPORTED, '0.3.0'), schemaVersion: 1 });
    const result = parseBackup(v1);
    if (!result.ok) throw new Error(result.error);
    expect(result.file.schemaVersion).toBe(BACKUP_SCHEMA_VERSION);
    expect(result.file.sessions).toEqual(DATA.sessions);
    expect(result.file.settings).toEqual(DATA.settings);
    expect(result.file.settings.subjectWeeklyTargets).toBeUndefined();
  });

  it('version 1 had no such fields: in a version 1 file they are dropped, not trusted', () => {
    const edited = JSON.stringify({ ...buildBackupFile(V2, PROFILE, EXPORTED, '0.3.0'), schemaVersion: 1 });
    const result = parseBackup(edited);
    if (!result.ok) throw new Error(result.error);
    expect(result.file.sessions.every((s) => s.questions === undefined)).toBe(true);
    expect(result.file.settings.subjectWeeklyTargets).toBeUndefined();
  });

  it.each([
    ['zero questions (the app never stores 0)', { sessions: [{ ...session('x'), questions: 0 }] }],
    ['questions above the limit', { sessions: [{ ...session('x'), questions: 2001 }] }],
    ['questions that are not a whole number', { sessions: [{ ...session('x'), questions: 2.5 }] }],
    ['a target off the half-hour steps', { settings: { ...DATA.settings, subjectWeeklyTargets: { matematik: 45 } } }],
    ['a target above the limit', { settings: { ...DATA.settings, subjectWeeklyTargets: { matematik: 2430 } } }],
    ['a target for an odd subject id', { settings: { ...DATA.settings, subjectWeeklyTargets: { 'Mat ematik': 60 } } }],
  ])('rejects: %s', (_name, overrides) => {
    const result = parseBackup(fileText(overrides));
    expect(result.ok ? null : result.error).toBe('invalid');
  });

  it('merge: targets set here stay, the file fills the others; none at all leaves the key out', () => {
    const device: BackupData = { ...DATA, settings: { ...DATA.settings, subjectWeeklyTargets: { matematik: 300 } } };
    expect(mergeBackup(device, V2, 'merge').settings.subjectWeeklyTargets).toEqual({ matematik: 300, fizik: 90 });
    expect('subjectWeeklyTargets' in mergeBackup(DATA, DATA, 'merge').settings).toBe(false);
    expect(mergeBackup(device, V2, 'replace').settings.subjectWeeklyTargets).toEqual({ matematik: 480, fizik: 90 });
  });
});

describe('daily goal history (0.4.1, still version 2)', () => {
  const HISTORY = [
    { from: '2026-09-01', minutes: 60 },
    { from: '2026-09-20', minutes: 120 },
  ];
  const WITH_HISTORY: BackupData = { ...DATA, settings: { ...DATA.settings, dailyGoalHistory: HISTORY } };

  it('round-trips the history (a version 2 field, written by 0.4.1 without a new version)', () => {
    const file = buildBackupFile(WITH_HISTORY, PROFILE, EXPORTED, '0.4.1');
    expect(file.schemaVersion).toBe(BACKUP_SCHEMA_VERSION);
    const back = parsed(serializeBackup(file));
    expect(back).toEqual(file);
    expect(back.settings.dailyGoalHistory).toEqual(HISTORY);
  });

  it('a file without it (0.4.0) loads with no history: the key stays out', () => {
    const back = parsed(fileText());
    expect('dailyGoalHistory' in back.settings).toBe(false);
    expect(parsed(fileText({ settings: { ...DATA.settings, dailyGoalHistory: [] } })).settings).toEqual(DATA.settings);
  });

  it('puts the changes in day order and keeps the minutes within the goal limits', () => {
    const settings = {
      ...DATA.settings,
      dailyGoalHistory: [
        { from: '2026-09-20', minutes: 1200 },
        { from: '2026-09-01', minutes: 5 },
      ],
    };
    expect(parsed(fileText({ settings })).settings.dailyGoalHistory).toEqual([
      { from: '2026-09-01', minutes: 15 },
      { from: '2026-09-20', minutes: 960 },
    ]);
  });

  it('ignores other fields of an entry: only {from, minutes} is read', () => {
    const settings = { ...DATA.settings, dailyGoalHistory: [{ from: '2026-09-01', minutes: 60, note: 'x' }] };
    expect(parsed(fileText({ settings })).settings.dailyGoalHistory).toEqual([{ from: '2026-09-01', minutes: 60 }]);
  });

  it.each([
    ['not a list', { from: '2026-09-01', minutes: 60 }],
    ['a day that does not exist', [{ from: '2026-02-30', minutes: 60 }]],
    ['no minutes', [{ from: '2026-09-01' }]],
    ['zero minutes', [{ from: '2026-09-01', minutes: 0 }]],
    ['minutes that are not a whole number', [{ from: '2026-09-01', minutes: 60.5 }]],
    ['two changes on one day', [{ from: '2026-09-01', minutes: 60 }, { from: '2026-09-01', minutes: 90 }]],
  ])('rejects: %s', (_name, dailyGoalHistory) => {
    const result = parseBackup(fileText({ settings: { ...DATA.settings, dailyGoalHistory } }));
    expect(result.ok ? null : result.error).toBe('invalid');
  });

  it('replace: exactly the file history (none in a 0.4.0 file)', () => {
    expect(mergeBackup(DATA, WITH_HISTORY, 'replace').settings.dailyGoalHistory).toEqual(HISTORY);
    expect('dailyGoalHistory' in mergeBackup(WITH_HISTORY, DATA, 'replace').settings).toBe(false);
  });

  it('merge: this device keeps its history; the file adds only changes from before its first one', () => {
    // A new phone whose goal was set on its first day, the old phone's file loaded later.
    const newPhone: BackupData = {
      ...DATA,
      settings: { ...DATA.settings, dailyGoalMinutes: 90, dailyGoalHistory: [{ from: '2026-09-25', minutes: 90 }] },
    };
    const merged = mergeBackup(newPhone, WITH_HISTORY, 'merge');
    expect(merged.settings.dailyGoalMinutes).toBe(90);
    expect(merged.settings.dailyGoalHistory).toEqual([...HISTORY, { from: '2026-09-25', minutes: 90 }]);
    // Idempotent.
    expect(mergeBackup(merged, WITH_HISTORY, 'merge')).toEqual(merged);
    // Changes in the file from after this device's first one are not taken.
    const early: BackupData = {
      ...DATA,
      settings: { ...DATA.settings, dailyGoalHistory: [{ from: '2026-09-10', minutes: 45 }] },
    };
    expect(mergeBackup(early, WITH_HISTORY, 'merge').settings.dailyGoalHistory).toEqual([
      { from: '2026-09-01', minutes: 60 },
      { from: '2026-09-10', minutes: 45 },
    ]);
  });

  it('merge: a goal here without a history covers every day; no goal and no history here takes the file', () => {
    expect('dailyGoalHistory' in mergeBackup(DATA, WITH_HISTORY, 'merge').settings).toBe(false);
    const empty: BackupData = { ...DATA, settings: EMPTY_SETTINGS };
    const merged = mergeBackup(empty, WITH_HISTORY, 'merge');
    expect(merged.settings.dailyGoalMinutes).toBe(120);
    expect(merged.settings.dailyGoalHistory).toEqual(HISTORY);
    expect(mergeBackup(merged, WITH_HISTORY, 'merge')).toEqual(merged);
    expect('dailyGoalHistory' in mergeBackup(DATA, DATA, 'merge').settings).toBe(false);
  });
});

describe('backup version 3: study plan availability (0.5.0)', () => {
  const AVAILABILITY = { 0: 90, 1: 90, 2: 60, 3: 120, 4: 45, 5: 180, 6: 0 } as const;
  const V3: BackupData = { ...DATA, settings: { ...DATA.settings, availability: { ...AVAILABILITY } } };

  it('writes version 3 and round-trips the availability', () => {
    const file = buildBackupFile(V3, PROFILE, EXPORTED, '0.5.0');
    expect(BACKUP_SCHEMA_VERSION).toBe(3);
    expect(file.schemaVersion).toBe(3);
    const back = parsed(serializeBackup(file));
    expect(back).toEqual(file);
    expect(back.settings.availability).toEqual(AVAILABILITY);
  });

  it('a version 2 file (0.4.x) still loads, without availability; the key stays out', () => {
    const v2 = JSON.stringify({ ...buildBackupFile(DATA, PROFILE, EXPORTED, '0.4.2'), schemaVersion: 2 });
    const back = parsed(v2);
    expect(back.schemaVersion).toBe(3);
    expect(back.settings).toEqual(DATA.settings);
    expect('availability' in back.settings).toBe(false);
  });

  it('version 2 had no availability: in a version 2 file it is dropped, not trusted', () => {
    const edited = JSON.stringify({ ...buildBackupFile(V3, PROFILE, EXPORTED, '0.4.2'), schemaVersion: 2 });
    expect('availability' in parsed(edited).settings).toBe(false);
  });

  it.each([
    ['a day above 8 hours', { ...AVAILABILITY, 3: 481 }],
    ['a negative day', { ...AVAILABILITY, 0: -15 }],
    ['minutes that are not whole', { ...AVAILABILITY, 1: 30.5 }],
    ['a missing day', { 0: 60, 1: 60, 2: 60, 3: 60, 4: 60, 5: 60 }],
    ['not an object', [60, 60, 60, 60, 60, 60, 60]],
  ])('rejects: %s', (_name, availability) => {
    const result = parseBackup(fileText({ settings: { ...DATA.settings, availability } }));
    expect(result.ok ? null : result.error).toBe('invalid');
  });

  it('merge: the availability on this device stays, the file fills it only when there is none', () => {
    const device: BackupData = { ...DATA, settings: { ...DATA.settings, availability: { ...AVAILABILITY, 6: 30 } } };
    expect(mergeBackup(device, V3, 'merge').settings.availability).toEqual({ ...AVAILABILITY, 6: 30 });
    expect(mergeBackup(DATA, V3, 'merge').settings.availability).toEqual(AVAILABILITY);
    expect('availability' in mergeBackup(DATA, DATA, 'merge').settings).toBe(false);
    expect(mergeBackup(device, V3, 'replace').settings.availability).toEqual(AVAILABILITY);
  });
});
