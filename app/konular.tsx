import { router, useLocalSearchParams } from 'expo-router';
import { useRef, useState } from 'react';
import { Pressable, View } from 'react-native';

import { topicGroupsForSubject } from '@/domain/curriculum';
import { topicMarkToRestore } from '@/domain/finish';
import { subjectsFor } from '@/domain/subjects';
import {
  earlierUnmarked,
  reviewFirst,
  type TimedTopicStatus,
  toggleStatus,
  topicProgress,
  type TopicStatus,
} from '@/domain/topics';
import { useAppState, useStored } from '@/state/app-state';
import { loadLastSubject } from '@/storage/kv';
import { loadReviewQueue } from '@/storage/review-queue';
import { topicTotals } from '@/storage/sessions';
import { loadTopicMark, loadTopicStatuses, setTopicStatus, setTopicStatuses } from '@/storage/topics';
import { tr } from '@/strings';
import { Button, Card, Chip, ChipRow, EmptyState, Label, ProgressBar, Row, Screen } from '@/ui/components';
import { formatStudyTime } from '@/ui/format';
import { Icon } from '@/ui/icon';
import { ReviewCard } from '@/ui/review-card';
import { usePalette } from '@/ui/theme';

interface EarlierOffer {
  subjectId: string;
  topicId: string;
  ids: string[];
  applied: boolean;
}

/** Topic tracking: time per topic, "bitti / tekrar lazım" and progress per subject. */
export default function TopicsScreen() {
  const c = usePalette();
  const { profile, dataVersions, notifyDataChanged } = useAppState();
  const examType = profile?.examType ?? 'DIGER';
  const yksArea = profile?.yksArea ?? null;
  const subjects = subjectsFor(examType, yksArea).filter(
    (id) => topicGroupsForSubject(examType, yksArea, id).length > 0,
  );
  // Opened from a report card: start on its subject.
  const params = useLocalSearchParams<{ subject?: string }>();
  // "Tekrar lazım" filter: only the topics marked for review.
  const [reviewOnly, setReviewOnly] = useState(false);
  // Quick marking mode: compact check rows in curriculum order.
  const [quickMode, setQuickMode] = useState(false);
  // While it is open: the mark a topic had before its first tap, and the one that tap set. The second
  // tap puts the first one back, unless the mark was changed some other way in between.
  const quickBefore = useRef<Record<string, { before: TimedTopicStatus | null; after: TopicStatus | null }>>({});
  // Offer to mark earlier unmarked topics in the same paper group (and undo after).
  const [earlierOffer, setEarlierOffer] = useState<EarlierOffer | null>(null);
  const [pickedSubject, setSubjectId] = useState<string | null>(() => {
    if (typeof params.subject === 'string' && subjects.includes(params.subject)) return params.subject;
    const last = loadLastSubject();
    return last !== null && subjects.includes(last) ? last : (subjects[0] ?? null);
  });
  // The exam or area may have changed in Settings since the pick.
  const subjectId =
    pickedSubject !== null && subjects.includes(pickedSubject) ? pickedSubject : (subjects[0] ?? null);

  const data = useStored(`${dataVersions.topics}|${dataVersions.sessions}`, () => ({
    statuses: loadTopicStatuses(),
    totals: topicTotals(),
  }));
  // "Tekrar lazım" topics come first, in the order the subject was opened with: a topic marked
  // here stays in place (no row jumps away under the finger or the VoiceOver focus).
  const orderBy = useStored(`order|${subjectId}`, loadTopicStatuses);

  if (subjectId === null) {
    return (
      <Screen>
        <EmptyState testID="topics-unsupported" body={tr.topics.unsupported} />
      </Screen>
    );
  }
  const firstUse = Object.keys(data.statuses).length === 0 && Object.keys(data.totals).length === 0;

  const groups = topicGroupsForSubject(examType, yksArea, subjectId);
  const all = groups.flatMap((g) => g.topics);
  const progress = topicProgress(all, data.statuses);

  const mark = (topicId: string, tapped: TopicStatus) => {
    setTopicStatus(topicId, toggleStatus(data.statuses[topicId], tapped), Date.now());
    notifyDataChanged('topics');
  };

  const toggleReviewOnly = () => {
    const next = !reviewOnly;
    setReviewOnly(next);
    if (next) {
      setQuickMode(false);
      quickBefore.current = {};
      setEarlierOffer(null);
    }
  };

  const toggleQuickMode = () => {
    const next = !quickMode;
    setQuickMode(next);
    quickBefore.current = {};
    setEarlierOffer(null);
    if (next) setReviewOnly(false);
  };

  const quickTap = (topicId: string, groupTopics: (typeof groups)[number]['topics']) => {
    const current = data.statuses[topicId];
    const first = quickBefore.current[topicId];
    if (first !== undefined && first.after === (current ?? null)) {
      delete quickBefore.current[topicId];
      const restore = topicMarkToRestore(first.before, Date.now());
      setTopicStatus(topicId, restore.status, restore.at);
      notifyDataChanged('topics');
      setEarlierOffer(null);
      return;
    }
    const next = toggleStatus(current, 'done');
    quickBefore.current[topicId] = { before: loadTopicMark(topicId), after: next };
    mark(topicId, 'done');
    if (next === 'done') {
      const unmarked = earlierUnmarked(groupTopics, data.statuses, topicId);
      // Topics missed in an exam wait for a review without a mark: "bitti" would end that.
      const waiting = new Set(unmarked.length > 0 ? loadReviewQueue().map((item) => item.topicId) : []);
      const ids = unmarked.filter((id) => !waiting.has(id));
      setEarlierOffer(ids.length > 0 ? { subjectId, topicId, ids, applied: false } : null);
    } else {
      setEarlierOffer(null);
    }
  };

  const applyEarlier = (offer: EarlierOffer) => {
    const statuses = loadTopicStatuses();
    const waiting = new Set(loadReviewQueue().map((item) => item.topicId));
    const ids = offer.ids.filter((id) => statuses[id] === undefined && !waiting.has(id));
    if (ids.length === 0) {
      setEarlierOffer(null);
      return;
    }
    setTopicStatuses(ids, 'done', Date.now());
    notifyDataChanged('topics');
    setEarlierOffer({ ...offer, ids, applied: true });
  };

  const undoEarlier = (offer: EarlierOffer) => {
    // A mark set on the topic's own screen in between stays.
    const statuses = loadTopicStatuses();
    setTopicStatuses(offer.ids.filter((id) => statuses[id] === 'done'), null, Date.now());
    notifyDataChanged('topics');
    setEarlierOffer(null);
  };

  return (
    <Screen testID="topics-screen">
      {firstUse ? <EmptyState testID="topics-empty" icon="topics" body={tr.empty.topicsBody} /> : null}
      <ReviewCard />
      <Card>
        <Label variant="heading">{tr.topics.pickSubject}</Label>
        <ChipRow>
          {subjects.map((id) => (
            <Chip
              key={id}
              testID={`topics-subject-${id}`}
              title={tr.subject(id)}
              selected={id === subjectId}
              onPress={() => {
                setSubjectId(id);
                setEarlierOffer(null);
              }}
            />
          ))}
        </ChipRow>
        <Label testID="topics-progress">
          {tr.topics.progress(progress.percent, progress.done, progress.total)}
        </Label>
        <ProgressBar ratio={progress.total === 0 ? 0 : progress.done / progress.total} />
        {progress.review > 0 ? <Label variant="muted">{tr.topics.reviewCount(progress.review)}</Label> : null}
        <ChipRow>
          <Chip
            testID="topics-filter-review"
            title={tr.topicDetail.filterReview}
            selected={reviewOnly}
            onPress={toggleReviewOnly}
          />
          <Chip
            testID="topics-quick"
            toggle
            title={tr.topics.quickMark}
            selected={quickMode}
            onPress={toggleQuickMode}
          />
        </ChipRow>
        {quickMode ? <Label variant="muted">{tr.topics.quickHint}</Label> : null}
        <Button
          testID="topics-open-report"
          kind="secondary"
          title={tr.report.openFor(tr.subject(subjectId))}
          onPress={() => router.push({ pathname: '/karne/[subject]', params: { subject: subjectId } })}
        />
      </Card>

      {reviewOnly && progress.review === 0 ? (
        <Label variant="muted" testID="topics-filter-empty">
          {tr.topicDetail.filterReviewEmpty}
        </Label>
      ) : null}

      {groups.map((g) => {
        const p = topicProgress(g.topics, data.statuses);
        // The filter reads the current marks: a topic unmarked here leaves the filtered list.
        const shown = quickMode
          ? g.topics
          : reviewFirst(g.topics, orderBy).filter((t) => !reviewOnly || data.statuses[t.id] === 'review');
        if (shown.length === 0) return null;
        return (
          <Card key={g.paper ?? 'all'}>
            {g.paper ? (
              <>
                <Row>
                  <Label variant="heading" style={{ flex: 1 }}>
                    {g.paper}
                  </Label>
                  <Label variant="muted">{tr.topics.percent(p.percent)}</Label>
                </Row>
                <ProgressBar
                  testID={`topics-paper-progress-${g.paper}`}
                  label={tr.topicDetail.paperProgressA11y(g.paper)}
                  ratio={p.total === 0 ? 0 : p.done / p.total}
                />
              </>
            ) : null}
            {shown.map((t) => {
              const status = data.statuses[t.id];
              if (quickMode) {
                const offer =
                  earlierOffer !== null && earlierOffer.subjectId === subjectId && earlierOffer.topicId === t.id
                    ? earlierOffer
                    : null;
                return (
                  <View key={t.id} style={{ gap: 6 }}>
                    <Pressable
                      testID={`topic-quick-${t.id}`}
                      accessibilityRole="checkbox"
                      accessibilityLabel={
                        status === 'review'
                          ? tr.topics.markA11y(t.name, tr.topics.review, g.paper)
                          : tr.topics.withPaper(t.name, g.paper)
                      }
                      accessibilityState={{ checked: status === 'done' }}
                      onPress={() => quickTap(t.id, g.topics)}
                      style={({ pressed }) => ({
                        minHeight: 44,
                        justifyContent: 'center',
                        opacity: pressed ? 0.6 : 1,
                      })}>
                      <Row>
                        <Label style={{ flex: 1 }}>{t.name}</Label>
                        {status === 'review' ? <Label variant="small">{tr.topics.review}</Label> : null}
                        {status === 'done' ? (
                          <Icon name="saved" color={c.success} size={22} />
                        ) : (
                          <View
                            accessible={false}
                            importantForAccessibility="no"
                            style={{
                              width: 22,
                              height: 22,
                              borderRadius: 11,
                              borderWidth: 1.5,
                              borderColor: c.controlBorder,
                            }}
                          />
                        )}
                      </Row>
                    </Pressable>
                    {offer !== null ? (
                      offer.applied ? (
                        <Row>
                          <Label variant="muted" live style={{ flex: 1 }}>
                            {tr.topics.earlierMarked(offer.ids.length)}
                          </Label>
                          <Button
                            testID="topics-earlier-undo"
                            kind="secondary"
                            compact
                            title={tr.topics.earlierUndo}
                            onPress={() => undoEarlier(offer)}
                          />
                        </Row>
                      ) : (
                        <Button
                          testID="topics-mark-earlier"
                          kind="secondary"
                          title={tr.topics.markEarlier(offer.ids.length)}
                          onPress={() => applyEarlier(offer)}
                        />
                      )
                    ) : null}
                  </View>
                );
              }
              const ms = data.totals[t.id] ?? 0;
              return (
                <View key={t.id} style={{ gap: 6, paddingVertical: 4 }}>
                  <Pressable
                    testID={`topic-row-${t.id}`}
                    accessibilityRole="button"
                    accessibilityLabel={tr.topics.withPaper(t.name, g.paper)}
                    accessibilityHint={tr.topicDetail.openHint}
                    onPress={() => router.push({ pathname: '/konu/[id]', params: { id: t.id } })}
                    style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}>
                    <Row>
                      <Label style={{ flex: 1 }}>{t.name}</Label>
                      <Label variant="small">{ms > 0 ? formatStudyTime(ms) : tr.topics.noTime}</Label>
                    </Row>
                  </Pressable>
                  <ChipRow>
                    <Chip
                      testID={`topic-done-${t.id}`}
                      title={tr.topics.done}
                      accessibilityLabel={tr.topics.markA11y(t.name, tr.topics.done, g.paper)}
                      selected={status === 'done'}
                      onPress={() => mark(t.id, 'done')}
                    />
                    <Chip
                      testID={`topic-review-${t.id}`}
                      title={tr.topics.review}
                      accessibilityLabel={tr.topics.markA11y(t.name, tr.topics.review, g.paper)}
                      selected={status === 'review'}
                      onPress={() => mark(t.id, 'review')}
                    />
                  </ChipRow>
                </View>
              );
            })}
          </Card>
        );
      })}
    </Screen>
  );
}
