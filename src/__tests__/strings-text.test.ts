import { tr } from '../strings';

describe('share card wording', () => {
  it('daily goal line takes the suffix of how the percent is read', () => {
    expect(tr.share.goalDay(42)).toBe('Günlük hedefin %42’si');
    expect(tr.share.goalDay(10)).toBe('Günlük hedefin %10’u');
    expect(tr.share.goalDay(3)).toBe('Günlük hedefin %3’ü');
    expect(tr.share.goalDay(6)).toBe('Günlük hedefin %6’sı');
    expect(tr.share.goalDay(40)).toBe('Günlük hedefin %40’ı');
    expect(tr.share.goalDay(0)).toBe('Günlük hedefin %0’ı');
    expect(tr.share.goalDay(100)).toBe('Günlük hedef tamam');
  });

  it('the card names the week metrics like the weekly summary does', () => {
    expect(tr.share.goalWeek(3)).toBe(tr.weekly.goalDays(3));
    expect(tr.share.activeDays(5)).toBe(tr.weekly.activeDays(5));
  });
});

describe('short texts', () => {
  it('a duration of whole hours has no "0 dk"', () => {
    expect(tr.durationHm(3, 0)).toBe('3 sa');
    expect(tr.durationHm(3, 5)).toBe('3 sa 5 dk');
    expect(tr.durationHm(0, 0)).toBe('0 dk');
  });

  it('the exam edit warning is at most 2 sentences and keeps what is deleted when', () => {
    expect(tr.exams.editNote.match(/\./g)?.length).toBeLessThanOrEqual(2);
    expect(tr.exams.editNote).toMatch(
      /azaltırsan o dersin konu işaretleri silinebilir.*formdan çıkan derslerin, sınavı değiştirirsen bütün derslerin işaretleri silinir/,
    );
  });

  it('review card: the lesson first, the round from the second review on', () => {
    expect(tr.reviewQueue.line('Matematik', 0, 'marked')).toBe('Matematik · tekrar lazım dedin');
    expect(tr.reviewQueue.line('Matematik', 1, 'missed')).toBe('Matematik · denemede kaçtı · 2. tekrar');
    expect(tr.reviewQueue.body).toContain('1, 3, 7 ve 14 gün');
  });
});

describe('history bar label', () => {
  it('hours are decimal ("1,1 sa"), never a clock-like "1:06"', () => {
    expect(tr.history.barValue(1, 6)).toBe('1,1 sa');
    expect(tr.history.barValue(2, 30)).toBe('2,5 sa');
    expect(tr.history.barValue(3, 0)).toBe('3 sa');
    expect(tr.history.barValue(0, 45)).toBe('45 dk');
    expect(tr.history.barValue(1, 59)).toBe('1,9 sa');
    expect(tr.history.barValue(1, 12)).toBe('1,2 sa');
    // Only bars with time get a label: under a minute it is not "0 dk" (V-11).
    expect(tr.history.barValue(0, 0)).toBe('<1 dk');
  });
});
