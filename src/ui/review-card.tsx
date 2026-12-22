/**
 * Spaced review queue card: due topics for the active exam, capped at `limit` with a button to
 * reveal the rest. Renders nothing when no review is due.
 */

import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable } from 'react-native';

import { studyTargetForTopic } from '../domain/exam-analysis';
import { istanbulDayKey } from '../domain/istanbul-day';
import { dueReviews } from '../domain/review-queue';
import { useAppState, useNow, useStored } from '../state/app-state';
import { loadReviewQueue } from '../storage/review-queue';
import { tr } from '../strings';
import { Button, Card, Label } from './components';
import { topicLabel } from './format';

export function ReviewCard({ limit = 5 }: { limit?: number }) {
  const { profile, dataVersions } = useAppState();
  const [showAllReviews, setShowAllReviews] = useState(false);
  const today = istanbulDayKey(useNow(false, 30_000));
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

  const shownDue = showAllReviews ? due : due.slice(0, limit);

  return (
    <Card testID="review-queue">
      <Label variant="heading">{tr.reviewQueue.title(due.length)}</Label>
      <Label variant="muted">{tr.reviewQueue.body}</Label>
      {shownDue.map((item) => {
        const name = topicLabel(item.topicId) ?? item.topicId;
        const detail = tr.reviewQueue.line(item.step, item.reason);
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
              justifyContent: 'center',
              gap: 2,
              opacity: pressed ? 0.6 : 1,
            })}>
            <Label>{name}</Label>
            <Label variant="small">{detail}</Label>
          </Pressable>
        );
      })}
      {!showAllReviews && due.length > limit ? (
        <Button
          testID="review-queue-all"
          kind="secondary"
          title={tr.reviewQueue.showAll(due.length)}
          onPress={() => setShowAllReviews(true)}
        />
      ) : null}
    </Card>
  );
}
