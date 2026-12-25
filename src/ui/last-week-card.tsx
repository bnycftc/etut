import { router } from 'expo-router';
import { useState } from 'react';

import { addDays, DAY_MS, type DayKey, dayStartMs } from '../domain/istanbul-day';
import { lastWeekRecap, lastWeekToShow } from '../domain/last-week';
import { canShareCard } from '../domain/share-card';
import type { GoalOf } from '../domain/streak';
import { useAppState, useStored } from '../state/app-state';
import { loadClosedWeek, storeClosedWeek } from '../storage/last-week-kv';
import { sessionsOverlapping } from '../storage/sessions';
import { tr } from '../strings';
import { Button, Card, Label, ResponsiveRow } from './components';
import { formatDuration } from './format';

/**
 * The finished week on the timer screen, on Monday and Tuesday until "Kapat" (rule:
 * domain/last-week.ts). Under 15 without the share button (K-16). Not with example data (demo mode).
 */
export function LastWeekCard({ today, goalOf }: { today: DayKey; goalOf: GoalOf | null }) {
  const { dataVersions, demo, profile } = useAppState();
  const [closed, setClosed] = useState(0);
  const closedWeek = useStored(`lastWeekClosed|${dataVersions.settings}|${closed}`, loadClosedWeek);
  const weekStart = demo ? null : lastWeekToShow(today, closedWeek);
  const spans = useStored(`lastWeek|${weekStart}|${dataVersions.sessions}`, () =>
    weekStart === null
      ? []
      : sessionsOverlapping(dayStartMs(addDays(weekStart, -7)), dayStartMs(weekStart) + 7 * DAY_MS),
  );
  const week = weekStart === null ? null : lastWeekRecap(spans, weekStart, goalOf);
  if (weekStart === null || week === null) return null;
  const total = formatDuration(week.totalMs);
  return (
    <Card testID="last-week-card">
      <Label variant="heading">{tr.lastWeek.title}</Label>
      <Label
        variant="displaySmall"
        testID="last-week-total"
        accessibilityLabel={tr.weekly.tileA11y(tr.weekly.total, total)}>
        {total}
      </Label>
      {week.changeMs !== null ? (
        <Label variant="muted" testID="last-week-change">
          {week.changeMs > 0
            ? tr.lastWeek.more(formatDuration(week.changeMs))
            : tr.lastWeek.less(formatDuration(-week.changeMs))}
        </Label>
      ) : null}
      {week.goalDays !== null && week.goalDays > 0 ? (
        <Label variant="muted" testID="last-week-goal-days">
          {tr.weekly.goalDays(week.goalDays)}
        </Label>
      ) : null}
      <Label variant="muted" testID="last-week-subject">
        {tr.lastWeek.topSubject(tr.subject(week.topSubjectId))}
      </Label>
      <ResponsiveRow>
        {canShareCard(profile) ? (
          <Button
            compact
            testID="last-week-share"
            title={tr.share.open}
            onPress={() => router.push({ pathname: '/paylas', params: { period: 'lastweek' } })}
          />
        ) : null}
        <Button
          compact
          testID="last-week-close"
          kind="secondary"
          title={tr.lastWeek.close}
          accessibilityHint={tr.lastWeek.closeHint}
          onPress={() => {
            storeClosedWeek(weekStart);
            setClosed((n) => n + 1);
          }}
        />
      </ResponsiveRow>
    </Card>
  );
}
