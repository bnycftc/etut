/**
 * Spaced review queue card: due topics for the active exam, capped at `limit` with a button that
 * reveals up to `MORE_STEP` more per press. The title counts only today's `limit` and the button
 * has no count, so a long queue does not look like a debt.
 * Renders nothing when no review is due.
 */

import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, View } from 'react-native';

import { studyTargetForTopic } from '../domain/exam-analysis';
import { type DayKey, istanbulDayKey } from '../domain/istanbul-day';
import { subjectOfTopic } from '../domain/report-card';
import { dueReviews } from '../domain/review-queue';
import { useAppState, useNow, useStored } from '../state/app-state';
import { loadReviewQueue } from '../storage/review-queue';
import { tr } from '../strings';
import { Button, Card, Label } from './components';
import { topicLabel } from './format';
import { Icon } from './icon';
import { space, usePalette } from './theme';

/** Topics each press of the button adds. */
const MORE_STEP = 10;

/** Remounted on a new day and on entering or leaving demo mode: the list starts at `limit` again. */
export function ReviewCard({ limit = 5 }: { limit?: number }) {
  const { demo } = useAppState();
  const today = istanbulDayKey(useNow(false, 30_000));
  return <DueReviews key={`${today}|${demo}`} limit={limit} today={today} />;
}

function DueReviews({ limit, today }: { limit: number; today: DayKey }) {
  const { profile, dataVersions } = useAppState();
  const c = usePalette();
  const [extra, setExtra] = useState(0);
  const queue = useStored(
    `queue|${dataVersions.topics}|${dataVersions.sessions}|${dataVersions.exams}`,
    () => loadReviewQueue(),
  );

  const examType = profile?.examType ?? 'DIGER';
  const yksArea = profile?.yksArea ?? null;
  const due = dueReviews(queue, today).filter(
    (item) => studyTargetForTopic(examType, yksArea, item.topicId) !== null,
  );
  if (due.length === 0) return null;

  const shownDue = due.slice(0, limit + extra);

  return (
    <Card testID="review-queue">
      <Label variant="heading">{tr.reviewQueue.title(Math.min(due.length, limit))}</Label>
      <Label variant="muted">{tr.reviewQueue.body}</Label>
      {shownDue.map((item) => {
        const name = topicLabel(item.topicId) ?? item.topicId;
        const detail = tr.reviewQueue.line(tr.subject(subjectOfTopic(item.topicId) ?? ''), item.step, item.reason);
        return (
          <Pressable
            key={item.topicId}
            testID={`review-queue-${item.topicId}`}
            accessibilityRole="button"
            accessibilityLabel={`${name}, ${detail}`}
            accessibilityHint={tr.topicDetail.openHint}
            onPress={() => router.push({ pathname: '/konu/[id]', params: { id: item.topicId } })}
            style={({ pressed }) => ({
              minHeight: 44,
              flexDirection: 'row',
              alignItems: 'center',
              gap: space.md,
              opacity: pressed ? 0.6 : 1,
            })}>
            <View style={{ flex: 1, gap: 2 }}>
              <Label>{name}</Label>
              <Label variant="small">{detail}</Label>
            </View>
            <Icon name="chevron" color={c.textMuted} size={16} />
          </Pressable>
        );
      })}
      {due.length > shownDue.length ? (
        <Button
          testID="review-queue-all"
          kind="secondary"
          title={tr.reviewQueue.showMore}
          onPress={() => setExtra(extra + MORE_STEP)}
        />
      ) : null}
    </Card>
  );
}
