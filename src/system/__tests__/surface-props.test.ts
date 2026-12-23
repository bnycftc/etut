import { blockProgress, liveTimerView } from '../../domain/live-timer';
import { DEFAULT_POMODORO } from '../../domain/pomodoro';
import { AWAY_COUNT_MAX_MS, onAppBackground, pauseSession, provisionalAwayAt, startSession } from '../../domain/timer';
import type { WidgetEntry } from '../../domain/widget-summary';
import {
  countdownWidgetProps,
  emptyCountdownProps,
  emptyWidgetProps,
  notificationText,
  timerActivityProps,
  todayWidgetProps,
} from '../surface-props';

const T0 = Date.parse('2026-10-04T07:00:00Z');
const MIN = 60_000;

describe('Live Activity props', () => {
  it('stopwatch with a topic', () => {
    const s = startSession('s', 'fizik', T0, { topicId: 'tyt.fizik.basinc' });
    expect(timerActivityProps(s, liveTimerView(s, T0 + MIN))).toMatchObject({
      title: 'Fizik · Basınç',
      status: 'Çalışıyorsun',
      icon: 'stopwatch.fill',
      // Fizik's colour, light and dark (subject-colors.ts); no goal data: no ring.
      iconColor: '#7C3AED',
      iconColorDark: '#A78BFA',
      goalRatio: null,
      goalFrom: null,
      goalTo: null,
      from: T0,
      countsDown: false,
      pausedAt: null,
      showProgress: false,
      nextStatus: null,
      awayAt: null,
      awayStatus: null,
      awayHint: null,
      awayFrom: null,
      awayTo: null,
    });
  });

  it('away from the app (rule "Sor"): an honest status at once, the away texts and frozen clock for later', () => {
    const s = onAppBackground(startSession('s', 'fizik', T0), T0 + 20 * MIN);
    const props = timerActivityProps(s, liveTimerView(s, T0 + 20 * MIN, provisionalAwayAt(s, 'ask')));
    expect(props).toMatchObject({
      // The clock still runs (the tolerance); the status no longer says "Çalışıyorsun".
      status: 'Uygulamadan çıktın · 10 sn sonra mola sayılır',
      icon: 'stopwatch.fill',
      pausedAt: null,
      awayAt: T0 + 20 * MIN,
      awayStatus: 'Uygulamadan çıktın · mola sayılıyor',
      awayHint: 'Dönünce “Çalışıyordum” dersen süre eklenir.',
      awayFrom: T0,
    });
    expect(props.awayTo).toBeGreaterThan(props.awayAt!);
    // "Çalışmaya devam say": still studying for now; the clock freezes only after the hours that count.
    expect(timerActivityProps(s, liveTimerView(s, T0 + 20 * MIN, provisionalAwayAt(s, 'count')))).toMatchObject({
      status: 'Çalışıyorsun',
      pausedAt: null,
      awayAt: T0 + 20 * MIN + AWAY_COUNT_MAX_MS,
      awayStatus: 'Uygulamadan çıktın · mola sayılıyor',
      awayFrom: T0,
    });
  });

  it('away during a pomodoro break: the break stays a break until it ends', () => {
    const s = onAppBackground(startSession('p', 'kimya', T0, { pomodoro: DEFAULT_POMODORO }), T0 + 26 * MIN);
    const props = timerActivityProps(s, liveTimerView(s, T0 + 26 * MIN, provisionalAwayAt(s, 'ask')));
    expect(props).toMatchObject({ status: 'Kısa mola', awayAt: T0 + 30 * MIN, awayFrom: T0 + 30 * MIN });
  });

  it('paused pomodoro shows the phase, the pause and a static progress', () => {
    const s = pauseSession(startSession('p', 'kimya', T0, { pomodoro: DEFAULT_POMODORO }), T0 + 10 * MIN);
    const props = timerActivityProps(s, liveTimerView(s, T0 + 12 * MIN));
    expect(props).toMatchObject({ status: 'Çalışma 1/4 · Duraklatıldı', icon: 'pause.fill', showProgress: true });
    expect(props.progress).toBeCloseTo(10 / 25);
    expect(props.nextStatus).toBeNull();
  });

  it('a break says what comes next and when that ends (still true once its clock is at 0:00)', () => {
    const s = startSession('p', 'kimya', T0, { pomodoro: DEFAULT_POMODORO });
    const props = timerActivityProps(s, liveTimerView(s, T0 + 26 * MIN));
    // T0 = 10:00 Istanbul; the second work block runs 10:30–10:55.
    expect(props).toMatchObject({
      status: 'Kısa mola',
      icon: 'cup.and.saucer.fill',
      nextStatus: 'Çalışma 2/4 · bitiş 10:55',
      nextFrom: T0 + 30 * MIN,
      nextTo: T0 + 55 * MIN,
    });
  });
});

describe('Live Activity goal ring', () => {
  const s = startSession('s', 'matematik', T0);
  const view = liveTimerView(s, T0 + 10 * MIN);
  const entry: WidgetEntry = {
    at: T0 + 10 * MIN,
    day: '2026-10-04',
    todayMs: 40 * MIN,
    counting: true,
    goalMinutes: 60,
    goalMet: false,
    goalRatio: 40 / 60,
    goalReachedAt: T0 + 30 * MIN,
    streakDays: null,
  };

  it('fills by itself while study time counts towards the goal (same range as the widget bar)', () => {
    expect(timerActivityProps(s, view, entry)).toMatchObject({
      goalRatio: 40 / 60,
      goalFrom: T0 - 30 * MIN,
      goalTo: T0 + 30 * MIN,
    });
    expect(todayWidgetProps(entry)).toMatchObject({ goalFrom: T0 - 30 * MIN, goalTo: T0 + 30 * MIN });
  });

  it('shows the share at the update when nothing counts, and no ring without a goal', () => {
    expect(timerActivityProps(s, view, { ...entry, counting: false, goalReachedAt: null })).toMatchObject({
      goalRatio: 40 / 60,
      goalFrom: null,
      goalTo: null,
    });
    expect(timerActivityProps(s, view, { ...entry, goalMinutes: null, goalRatio: 0, goalReachedAt: null })).toMatchObject({
      goalRatio: null,
      goalFrom: null,
      goalTo: null,
    });
  });

  it('an unknown subject gets the "Diğer" grey', () => {
    const other = startSession('o', 'nope', T0);
    expect(timerActivityProps(other, liveTimerView(other, T0 + MIN))).toMatchObject({
      iconColor: '#64748B',
      iconColorDark: '#94A3B8',
    });
  });
});

describe('widget props', () => {
  const base: WidgetEntry = {
    at: T0,
    day: '2026-10-04',
    todayMs: 50 * MIN,
    counting: false,
    goalMinutes: 60,
    goalMet: false,
    goalRatio: 50 / 60,
    goalReachedAt: null,
    streakDays: 3,
  };

  it('static day with a goal', () => {
    expect(todayWidgetProps(base)).toEqual({
      title: 'Bugün',
      total: '50 dk',
      countingFrom: null,
      runningNote: null,
      goalLine: 'Hedef 1 sa 0 dk',
      goalRatio: 50 / 60,
      goalFrom: null,
      goalTo: null,
      streakLine: 'Seri: 3 gün',
      countdownLine: null,
      nextBlockLine: null,
    });
  });

  it('exam countdown line: days left, the exam day (estimated or not), and none', () => {
    expect(todayWidgetProps({ ...base, countdown: { examType: 'YKS', daysLeft: 255 } }).countdownLine).toBe('YKS’ye 255 gün');
    expect(todayWidgetProps({ ...base, countdown: { examType: 'DIGER', daysLeft: 3 } }).countdownLine).toBe('Sınavına 3 gün');
    expect(todayWidgetProps({ ...base, countdown: { examType: 'LGS', daysLeft: 0 } }).countdownLine).toBe('Sınav bugün');
    // The built-in estimate says so, as the timer's card does ("Tahmini sınav günü bugün").
    expect(todayWidgetProps({ ...base, countdown: { examType: 'YKS', daysLeft: 0, estimated: true } }).countdownLine).toBe(
      'Tahmini sınav günü bugün',
    );
    expect(todayWidgetProps({ ...base, countdown: { examType: 'YKS', daysLeft: 3, estimated: true } }).countdownLine).toBe(
      'YKS’ye 3 gün · tahmini',
    );
    expect(todayWidgetProps({ ...base, countdown: null }).countdownLine).toBeNull();
    expect(emptyWidgetProps().countdownLine).toBeNull();
  });

  it('counting: the widget draws the clock and the goal bar from ranges', () => {
    const props = todayWidgetProps({ ...base, counting: true, goalReachedAt: T0 + 10 * MIN });
    expect(props).toMatchObject({
      countingFrom: T0 - 50 * MIN,
      runningNote: 'Sayaç açık',
      goalFrom: T0 - 50 * MIN,
      goalTo: T0 + 10 * MIN,
    });
  });

  it('goal met, no goal, and the empty widget', () => {
    expect(todayWidgetProps({ ...base, goalMet: true }).goalLine).toBe('Hedef tamam');
    expect(todayWidgetProps({ ...base, goalMinutes: null, streakDays: null })).toMatchObject({
      goalLine: null,
      streakLine: null,
    });
    expect(emptyWidgetProps()).toMatchObject({ total: '0 dk', goalLine: null, streakLine: null, countingFrom: null });
  });
});

describe('notification texts (neutral for every age)', () => {
  it('maps each planned reminder to a title, body and route', () => {
    expect(notificationText({ id: 'a', at: 0, kind: 'long_session', hours: 3 })).toEqual({
      title: 'Hâlâ çalışıyor musun?',
      // Pomodoro breaks do not pause the timer, so the text does not claim "without a break".
      // No study duration on the Lock Screen (hukuk/kvkk/08).
      body: 'Sayaç uzun süredir duraklatılmadan açık. Ara verdiysen sayacı durdurabilirsin.',
      url: '/',
    });
    // The exam may have been taken on any day: the text does not say "yesterday's".
    expect(notificationText({ id: 'f', at: 0, kind: 'exam_analysis', count: 1 }).body).toBe(
      'Kaydettiğin denemenin yanlış ve boş sorularının konularını işaretleyebilirsin.',
    );
    expect(notificationText({ id: 'b', at: 0, kind: 'pomodoro', ended: 'work', next: 'long_break' }).body).toBe(
      'Uzun mola başladı.',
    );
    expect(notificationText({ id: 'c', at: 0, kind: 'pomodoro', ended: 'short_break', next: 'work' }).title).toBe(
      'Mola bitti',
    );
    expect(notificationText({ id: 'd', at: 0, kind: 'daily' }).title).toBe('Çalışma zamanı');
    expect(notificationText({ id: 'e', at: 0, kind: 'exam_analysis', count: 2 })).toEqual({
      title: 'Deneme analizi',
      body: 'Analizi bekleyen 2 deneme var.',
      url: '/denemeler',
    });
  });
});

describe('plan on the surfaces (0.5.0)', () => {
  const s = startSession('s', 'matematik', T0, { topicId: 'ayt.matematik.turev' });

  it('Live Activity: no block, no bar (all null)', () => {
    expect(timerActivityProps(s, liveTimerView(s, T0 + MIN))).toMatchObject({
      blockLine: null,
      blockFrom: null,
      blockTo: null,
      blockPausedAt: null,
      blockRatio: null,
    });
  });

  it('Live Activity: a session started from a 45 min block fills its bar by itself', () => {
    const props = timerActivityProps(s, liveTimerView(s, T0 + 15 * MIN), null, blockProgress(s, T0 + 15 * MIN, 45));
    expect(props).toMatchObject({
      blockLine: 'Plan bloğu · 45 dk',
      blockFrom: T0,
      blockTo: T0 + 45 * MIN,
      blockPausedAt: null,
      blockRatio: 15 / 45,
    });
    // Plain JSON: what ActivityKit gets survives a round trip unchanged.
    expect(JSON.parse(JSON.stringify(props))).toEqual(props);
  });

  it('Live Activity: paused, the bar is frozen at the pause', () => {
    const paused = pauseSession(s, T0 + 9 * MIN);
    const props = timerActivityProps(paused, liveTimerView(paused, T0 + 20 * MIN), null, blockProgress(paused, T0 + 20 * MIN, 45));
    expect(props).toMatchObject({ blockPausedAt: T0 + 9 * MIN, blockRatio: 9 / 45 });
  });

  const base: WidgetEntry = {
    at: T0,
    day: '2026-10-04',
    todayMs: 0,
    counting: false,
    goalMinutes: null,
    goalMet: false,
    goalRatio: 0,
    goalReachedAt: null,
    streakDays: null,
  };

  it('widget: the next block line, with and without a topic', () => {
    expect(
      todayWidgetProps({ ...base, nextBlock: { subjectId: 'matematik', topicId: 'ayt.matematik.turev', minutes: 45 } })
        .nextBlockLine,
    ).toBe('Sıradaki: Matematik · Türev 45 dk');
    expect(todayWidgetProps({ ...base, nextBlock: { subjectId: 'fizik', topicId: null, minutes: 30 } }).nextBlockLine).toBe(
      'Sıradaki: Fizik 30 dk',
    );
    expect(todayWidgetProps({ ...base, nextBlock: null }).nextBlockLine).toBeNull();
    expect(todayWidgetProps(base).nextBlockLine).toBeNull();
    expect(emptyWidgetProps().nextBlockLine).toBeNull();
  });

  it('countdown widget: days, the exam day, unknown, and no date', () => {
    expect(countdownWidgetProps({ at: T0, examType: 'YKS', daysLeft: 255, estimated: false })).toEqual({
      title: 'YKS’ye',
      daysLeft: 255,
      daysText: '255 gün',
      message: null,
      inline: 'YKS’ye 255 gün',
    });
    expect(countdownWidgetProps({ at: T0, examType: 'DIGER', daysLeft: 3, estimated: false })).toMatchObject({
      title: 'Sınavına',
      inline: 'Sınavına 3 gün',
    });
    // An estimated date says so next to the number.
    expect(countdownWidgetProps({ at: T0, examType: 'YKS', daysLeft: 255, estimated: true })).toMatchObject({
      daysText: '255 gün · tahmini',
      inline: 'YKS’ye 255 gün · tahmini',
    });
    expect(countdownWidgetProps({ at: T0, examType: 'LGS', daysLeft: 0, estimated: false })).toMatchObject({
      daysText: null,
      message: 'Sınav bugün',
    });
    expect(countdownWidgetProps({ at: T0, examType: 'YKS', daysLeft: 0, estimated: true }).message).toBe(
      'Tahmini sınav günü bugün',
    );
    expect(countdownWidgetProps({ at: T0, examType: 'YKS', daysLeft: null, estimated: false })).toMatchObject({
      title: 'YKS’ye',
      daysLeft: null,
      message: 'Güncel sayı için Etüt’ü aç',
    });
    const none = countdownWidgetProps({ at: T0, examType: null, daysLeft: null, estimated: false });
    expect(none).toEqual(emptyCountdownProps());
    expect(none).toMatchObject({ title: 'Sınav', message: 'Sınav tarihi ekle', inline: 'Sınav tarihi ekle' });
  });
});
