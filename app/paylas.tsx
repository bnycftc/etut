import { Redirect, useLocalSearchParams } from 'expo-router';
import { useRef, useState } from 'react';
import { Platform, useColorScheme, useWindowDimensions, View } from 'react-native';
import { captureRef, releaseCapture } from 'react-native-view-shot';

import { activeSpan, type SessionSpan } from '@/domain/daily-totals';
import { DAY_MS, dayStartMs } from '@/domain/istanbul-day';
import { lastWeekStart } from '@/domain/last-week';
import {
  canShareCard,
  cardHasStudy,
  type CardPeriod,
  dailyCard,
  lastWeekCard,
  weeklyCard,
} from '@/domain/share-card';
import { weekStartOf } from '@/domain/streak';
import { isPaused } from '@/domain/timer';
import { useAppState, useNow, useStored } from '@/state/app-state';
import { useStudyStats } from '@/state/study-stats';
import { shareImage } from '@/storage/file-io';
import { sessionsOverlapping } from '@/storage/sessions';
import { tr } from '@/strings';
import { Button, Chip, ChipRow, Label, Screen } from '@/ui/components';
import { CARD_EXPORT, type CardScheme, studyCardLabel, StudyCardView } from '@/ui/study-card';
import { space } from '@/ui/theme';

/** Daily / weekly / last week's 9:16 study card, shared as a PNG through the system share sheet. */
export default function ShareCardScreen() {
  const { active, dataVersions, profile } = useAppState();
  const now = useNow(active !== null && !isPaused(active), 30_000);
  const stats = useStudyStats(now);
  const system = useColorScheme();
  // Opened from Haftalık özet on the weekly card, from "Geçen haftan" on last week's; from anywhere
  // else on today's.
  const params = useLocalSearchParams<{ period?: string }>();
  const [period, setPeriod] = useState<CardPeriod>(
    params.period === 'week' || params.period === 'lastweek' ? params.period : 'day',
  );
  const [scheme, setScheme] = useState<CardScheme>(system === 'dark' ? 'dark' : 'light');
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const cardRef = useRef<View>(null);
  const { width: screenWidth } = useWindowDimensions();
  const cardWidth = Math.min(screenWidth - space.lg * 2, 360);

  const weekStart = weekStartOf(stats.today);
  const previousStart = lastWeekStart(stats.today);
  const stored = useStored(`${weekStart}|${stats.today}|${dataVersions.sessions}`, () =>
    sessionsOverlapping(dayStartMs(previousStart), dayStartMs(stats.today) + DAY_MS),
  );
  const spans: SessionSpan[] = [...stored];
  if (active !== null) spans.push(activeSpan(active, now));
  const streak = stats.streak?.current ?? null;
  const card =
    period === 'day'
      ? dailyCard(spans, stats.today, stats.todayGoal, streak)
      : period === 'week'
        ? weeklyCard(spans, weekStart, stats.goalOf, streak)
        : lastWeekCard(spans, previousStart, stats.goalOf);
  // "0 dk" is nothing to share: the button is off and the screen says why.
  const shareable = cardHasStudy(card);

  const share = async () => {
    if (cardRef.current === null || busy || !shareable) return;
    setBusy(true);
    setMessage(null);
    let uri: string | null = null;
    try {
      uri = await captureRef(cardRef, {
        format: 'png',
        quality: 1,
        result: Platform.OS === 'web' ? 'data-uri' : 'tmpfile',
        ...CARD_EXPORT,
      });
      const name = tr.share.fileName(stats.today);
      if ((await shareImage(uri, name, tr.share.shareTitle)) === 'unavailable') setMessage(tr.share.unavailable);
    } catch {
      setMessage(tr.share.failed);
    } finally {
      if (uri !== null) releaseCapture(uri);
      setBusy(false);
    }
  };

  // Under 15 the card is not offered (ADR-001); a deep link to this screen goes back to the timer.
  if (!canShareCard(profile)) return <Redirect href="/" />;

  return (
    <Screen testID="share-screen">
      <Label variant="muted">{tr.share.intro}</Label>
      <Label variant="heading">{tr.share.period}</Label>
      <ChipRow>
        <Chip testID="share-period-day" title={tr.share.day} selected={period === 'day'} onPress={() => setPeriod('day')} />
        <Chip
          testID="share-period-week"
          title={tr.share.week}
          selected={period === 'week'}
          onPress={() => setPeriod('week')}
        />
        <Chip
          testID="share-period-lastweek"
          title={tr.share.lastWeek}
          selected={period === 'lastweek'}
          onPress={() => setPeriod('lastweek')}
        />
      </ChipRow>
      <Label variant="heading">{tr.share.theme}</Label>
      <ChipRow>
        <Chip
          testID="share-theme-light"
          title={tr.share.light}
          selected={scheme === 'light'}
          onPress={() => setScheme('light')}
        />
        <Chip
          testID="share-theme-dark"
          title={tr.share.dark}
          selected={scheme === 'dark'}
          onPress={() => setScheme('dark')}
        />
      </ChipRow>

      <View
        testID="share-card-preview"
        accessible
        accessibilityRole="image"
        accessibilityLabel={studyCardLabel(card)}
        style={{ alignItems: 'center' }}>
        <StudyCardView ref={cardRef} card={card} scheme={scheme} width={cardWidth} />
      </View>

      {message !== null ? (
        <Label testID="share-message" variant="muted" live>
          {message}
        </Label>
      ) : null}
      {!shareable ? (
        <Label testID="share-nothing" variant="muted">
          {tr.share.nothingToShare}
        </Label>
      ) : null}
      <Button
        large
        testID="share-card-share"
        title={tr.share.share}
        disabled={busy || !shareable}
        accessibilityHint={shareable ? undefined : tr.share.nothingToShare}
        onPress={share}
      />
    </Screen>
  );
}
