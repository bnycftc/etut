import { router, useLocalSearchParams, useNavigation } from 'expo-router';
import { HeaderHeightContext, type NavigationAction, usePreventRemove } from 'expo-router/react-navigation';
import { use, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Platform, Pressable, type ScrollView, View } from 'react-native';

import { type Topic, topicName, topicsForSection } from '@/domain/curriculum';
import {
  blankCount,
  type MarkError,
  type MarkKind,
  markKindFor,
  orderTopicsByMisses,
  sectionNeedsAnalysis,
  type TopicMark,
  topMissedTopics,
  validateSectionMarks,
} from '@/domain/exam-analysis';
import { useAppState, useStored } from '@/state/app-state';
import { getExamMarks, getMockExam, listAllMarks, saveExamAnalysis } from '@/storage/mock-exams';
import { tr } from '@/strings';
import { Button, Card, Chip, ChipRow, Label, ResponsiveRow, Row, Screen, Stepper } from '@/ui/components';
import { announce } from '@/ui/feedback';
import { formatDay } from '@/ui/format';
import { Icon } from '@/ui/icon';
import { useReducedMotion } from '@/ui/motion';
import { space, useLargeText, usePalette } from '@/ui/theme';

type Counts = { wrong: number; blank: number };
/** sectionId → topicId → counts, in the order the topics were added. */
type Draft = Record<string, Record<string, Counts>>;

function toDraft(marks: TopicMark[]): Draft {
  const draft: Draft = {};
  for (const m of marks) {
    draft[m.sectionId] = { ...(draft[m.sectionId] ?? {}), [m.topicId]: { wrong: m.wrong, blank: m.blank } };
  }
  return draft;
}

function toMarks(draft: Draft): TopicMark[] {
  return Object.entries(draft).flatMap(([sectionId, topics]) =>
    Object.entries(topics).map(([topicId, c]) => ({ sectionId, topicId, wrong: c.wrong, blank: c.blank })),
  );
}

function sum(topics: Record<string, Counts> | undefined, field: keyof Counts): number {
  return Object.values(topics ?? {}).reduce((s, c) => s + c[field], 0);
}

/** Whether the counts differ; the order of the topics and a topic with 0/0 do not matter. */
function countsDiffer(a: Draft, b: Draft): boolean {
  const covers = (x: Draft, y: Draft) =>
    toMarks(x).every((m) => {
      const other = y[m.sectionId]?.[m.topicId];
      return m.wrong === (other?.wrong ?? 0) && m.blank === (other?.blank ?? 0);
    });
  return !covers(a, b) || !covers(b, a);
}

const ALL = Number.POSITIVE_INFINITY;

/**
 * Step 2 of a mock exam: tag wrong and blank questions with topics ("analizi tamamla"). Quick
 * analysis: each section has a Yanlış | Boş switch and its topic chips are always shown (most
 * missed in recent exams first); one tap adds 1 of the chosen kind to the topic. The steppers to
 * lower a count are folded under "Ayrıntı". No long press anywhere (VoiceOver).
 */
export default function ExamAnalysisScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { dataVersions, notifyDataChanged } = useAppState();
  const c = usePalette();
  const large = useLargeText();
  const exam = useStored(`${id}|${dataVersions.exams}`, () => (id ? getMockExam(id) : null));
  // Read once per exam change, so the chips do not move under the finger while tagging.
  const pastMarks = useStored(`${dataVersions.exams}`, () => listAllMarks());
  const savedMarks = useStored(`${id}|${dataVersions.exams}`, () => (id ? toDraft(getExamMarks(id)) : {}));
  const [draft, setDraft] = useState<Draft>(savedMarks);
  const [picked, setPicked] = useState<Record<string, MarkKind>>({});
  // Marks added on this screen per lesson, in order, for "Son işareti geri al".
  const [added, setAdded] = useState<Record<string, { topicId: string; kind: MarkKind }[]>>({});
  const [details, setDetails] = useState<Record<string, boolean>>({});
  const [errors, setErrors] = useState<Record<string, MarkError>>({});
  // undefined: nothing tapped yet (use the default open section); null: all closed.
  const [openSection, setOpenSection] = useState<string | null | undefined>(undefined);
  const scrollRef = useRef<ScrollView>(null);
  const sectionRef = useRef<View>(null);
  const pendingScroll = useRef(false);
  const reduceMotion = useReducedMotion();
  const headerHeight = use(HeaderHeightContext) ?? 0;
  const topOffset = Platform.OS === 'ios' ? -headerHeight : 0;

  // Leaving with unsaved marks asks first, as the exam form does (`src/ui/exam-form.tsx`).
  const [leaveAttempt, setLeaveAttempt] = useState(0);
  const pendingLeave = useRef<NavigationAction | null>(null);
  const savingRef = useRef(false);
  const navigation = useNavigation();
  const unsaved = exam !== null && countsDiffer(draft, savedMarks);
  usePreventRemove(unsaved, ({ data }) => {
    // "Kaydet" closes the screen itself: nothing is lost then.
    if (savingRef.current) {
      navigation.dispatch(data.action);
      return;
    }
    pendingLeave.current = data.action;
    setLeaveAttempt((n) => n + 1);
  });
  const askingToLeave = leaveAttempt > 0 && unsaved;
  // The question is at the end of the page, usually below what is on screen.
  useEffect(() => {
    if (leaveAttempt > 0) scrollRef.current?.scrollToEnd({ animated: !reduceMotion });
  }, [leaveAttempt, reduceMotion]);

  useLayoutEffect(() => {
    if (!pendingScroll.current) return;
    pendingScroll.current = false;
    // `getInnerViewRef` exists at run time (iOS and web) but is missing from the types.
    const scroll = scrollRef.current as (ScrollView & { getInnerViewRef?: () => View | null }) | null;
    const section = sectionRef.current;
    const content = scroll?.getInnerViewRef?.();
    if (!scroll || !section || !content) return;
    // Measure the new layout even when the card's position did not change.
    section.measureLayout(content, (_x, y) => {
      if (sectionRef.current === section) {
        scroll.scrollTo({ y: topOffset + Math.max(0, y - space.md), animated: !reduceMotion });
      }
    });
  });

  if (exam === null) {
    return (
      <Screen>
        <Label variant="muted">{tr.exams.notFound}</Label>
      </Screen>
    );
  }

  const sections = exam.scores.filter(sectionNeedsAnalysis);
  const defaultOpen =
    sections.length === 1
      ? sections[0].sectionId
      : (sections.find(
          (s) =>
            sum(savedMarks[s.sectionId], 'wrong') < s.wrong || sum(savedMarks[s.sectionId], 'blank') < blankCount(s),
        )?.sectionId ?? null);
  const activeSection = openSection === undefined ? defaultOpen : openSection;
  const activeIndex = sections.findIndex((s) => s.sectionId === activeSection);

  const openAndScroll = (sectionId: string) => {
    pendingScroll.current = true;
    setOpenSection(sectionId);
  };

  const setCount = (sectionId: string, topicId: string, field: keyof Counts, value: number) => {
    const more = value > (draft[sectionId]?.[topicId]?.[field] ?? 0);
    setAdded((prev) => {
      const list = prev[sectionId] ?? [];
      if (more) return { ...prev, [sectionId]: [...list, { topicId, kind: field }] };
      // A mark taken back (also with − under "Ayrıntı") can no longer be undone.
      const at = list.findLastIndex((m) => m.topicId === topicId && m.kind === field);
      return at < 0 ? prev : { ...prev, [sectionId]: list.filter((_, i) => i !== at) };
    });
    setDraft((prev) => {
      const section = { ...(prev[sectionId] ?? {}) };
      const next = { ...(section[topicId] ?? { wrong: 0, blank: 0 }), [field]: Math.max(0, value) };
      if (next.wrong + next.blank === 0) delete section[topicId];
      else section[topicId] = next;
      return { ...prev, [sectionId]: section };
    });
  };

  const save = () => {
    const marks = toMarks(draft);
    const found: Record<string, MarkError> = {};
    for (const s of exam.scores) {
      const e = validateSectionMarks(s, marks);
      if (e !== null) found[s.sectionId] = e;
    }
    setErrors(found);
    if (Object.keys(found).length > 0) {
      const firstError = sections.find((s) => found[s.sectionId] !== undefined);
      if (firstError) openAndScroll(firstError.sectionId);
      return;
    }
    savingRef.current = true;
    saveExamAnalysis(exam.id, marks, Date.now());
    notifyDataChanged('exams');
    router.back();
  };

  const stay = () => {
    pendingLeave.current = null;
    setLeaveAttempt(0);
  };

  const leave = () => {
    const action = pendingLeave.current;
    // This screen already let the held action through, so dispatching it again does not ask again.
    if (action !== null) navigation.dispatch(action);
  };

  return (
    <Screen ref={scrollRef}>
      <Card>
        <Label variant="heading">{tr.examKind(exam.kind)}</Label>
        <Label variant="muted">{formatDay(exam.takenOn)}</Label>
        <Label variant="small">{sections.length === 0 ? tr.analysis.nothing : tr.analysis.partialNote}</Label>
      </Card>

      {sections.map((s, index) => {
        const blank = blankCount(s);
        const tagged = draft[s.sectionId] ?? {};
        const wrongTagged = sum(tagged, 'wrong');
        const blankTagged = sum(tagged, 'blank');
        const kind = markKindFor(s, picked[s.sectionId] ?? null);
        const room = kind === 'wrong' ? wrongTagged < s.wrong : blankTagged < blank;
        const curriculum = topicsForSection(exam.kind, s.sectionId);
        const known = new Set(curriculum.map((t) => t.id));
        const chips: Topic[] = [
          // Window over the exams that marked a topic of this list (not AYT marks on a TYT test).
          ...orderTopicsByMisses(
            curriculum,
            topMissedTopics(
              pastMarks.filter((m) => known.has(m.topicId)),
              ALL,
            ),
          ),
          // Tagged under a topic no longer in the list: still shown with its count.
          ...Object.keys(tagged)
            .filter((topicId) => !known.has(topicId))
            .map((topicId) => ({ id: topicId, name: topicName(topicId) ?? tr.analysis.unknownTopic })),
        ];
        const lastAdded = added[s.sectionId]?.at(-1);
        const undoLast = () => {
          if (lastAdded === undefined) return;
          const { topicId, kind: undone } = lastAdded;
          const counts = tagged[topicId] ?? { wrong: 0, blank: 0 };
          const next = { ...counts, [undone]: Math.max(0, counts[undone] - 1) };
          setCount(s.sectionId, topicId, undone, next[undone]);
          announce(
            tr.analysis.undone(
              tr.analysis.topicA11y(topicName(topicId) ?? tr.analysis.unknownTopic, next.wrong, next.blank),
            ),
          );
        };
        const hasTags = Object.keys(tagged).length > 0;
        const open = activeSection === s.sectionId;
        const detailsOpen = hasTags && details[s.sectionId] === true;
        const sectionName = tr.subject(s.sectionId);
        const sectionSummary = tr.analysis.sectionSummary(s.wrong, blank);
        const nextSection = index + 1 < sections.length ? sections[index + 1] : null;
        const card = (
          <Card>
            <Pressable
              testID={`analysis-section-${s.sectionId}`}
              accessibilityRole="button"
              accessibilityLabel={tr.analysis.sectionA11y(sectionName, sectionSummary, open)}
              accessibilityState={{ expanded: open }}
              onPress={() => {
                if (open) setOpenSection(null);
                else if (activeIndex >= 0 && activeIndex < index) openAndScroll(s.sectionId);
                else setOpenSection(s.sectionId);
              }}
              style={({ pressed }) => ({ minHeight: 44, justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}>
              <Row>
                <Label variant="heading" style={{ flex: 1 }}>
                  {sectionName}
                </Label>
                <Label variant="muted">{sectionSummary}</Label>
                <View style={open ? { transform: [{ rotate: '90deg' }] } : undefined}>
                  <Icon name="chevron" size={14} color={c.textMuted} />
                </View>
              </Row>
            </Pressable>
            <Label variant="small" testID={`analysis-tagged-${s.sectionId}`}>
              {tr.analysis.tagged(wrongTagged, s.wrong, blankTagged, blank)}
            </Label>
            {open ? (
              <>
                {s.wrong > 0 && blank > 0 ? (
                  <ChipRow>
                    <Chip
                      testID={`analysis-kind-${s.sectionId}-wrong`}
                      title={tr.analysis.wrong}
                      accessibilityLabel={tr.analysis.kindA11y(tr.analysis.wrong, wrongTagged, s.wrong)}
                      selected={kind === 'wrong'}
                      onPress={() => setPicked((prev) => ({ ...prev, [s.sectionId]: 'wrong' }))}
                    />
                    <Chip
                      testID={`analysis-kind-${s.sectionId}-blank`}
                      title={tr.analysis.blank}
                      accessibilityLabel={tr.analysis.kindA11y(tr.analysis.blank, blankTagged, blank)}
                      selected={kind === 'blank'}
                      onPress={() => setPicked((prev) => ({ ...prev, [s.sectionId]: 'blank' }))}
                    />
                  </ChipRow>
                ) : null}
                {/* Was the "Konu ekle" button (same id): the chips below are always shown now. */}
                <View
                  style={large ? { gap: space.sm } : { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 44 }}>
                  <Label variant="small" testID={`analysis-add-topic-${s.sectionId}`} style={large ? undefined : { flex: 1 }}>
                    {room ? tr.analysis.tapHint(kind) : tr.analysis.allTagged(kind)}
                  </Label>
                  {/* The line keeps its height without the button, so the chips below do not move (large text: stacked). */}
                  {lastAdded !== undefined ? (
                    <Button
                      compact
                      testID={`analysis-undo-${s.sectionId}`}
                      kind="secondary"
                      title={tr.analysis.undo}
                      accessibilityLabel={tr.analysis.undoA11y(
                        topicName(lastAdded.topicId) ?? tr.analysis.unknownTopic,
                        lastAdded.kind,
                      )}
                      onPress={undoLast}
                    />
                  ) : null}
                </View>
                <ChipRow>
                  {chips.map((t) => {
                    const counts = tagged[t.id] ?? { wrong: 0, blank: 0 };
                    return (
                      <Chip
                        key={t.id}
                        testID={`analysis-add-${t.id}`}
                        title={t.name}
                        badge={
                          counts.wrong + counts.blank > 0 ? tr.analysis.markRow(counts.wrong, counts.blank) : undefined
                        }
                        accessibilityLabel={tr.analysis.topicA11y(t.name, counts.wrong, counts.blank)}
                        accessibilityHint={tr.analysis.topicHint(kind)}
                        selected={false}
                        disabled={!room}
                        onPress={() => {
                          const next = { ...counts, [kind]: counts[kind] + 1 };
                          setCount(s.sectionId, t.id, kind, next[kind]);
                          const last = kind === 'wrong' ? wrongTagged + 1 >= s.wrong : blankTagged + 1 >= blank;
                          announce(
                            tr.analysis.tappedA11y(
                              tr.analysis.topicA11y(t.name, next.wrong, next.blank),
                              last ? tr.analysis.allTagged(kind) : null,
                            ),
                          );
                        }}
                      />
                    );
                  })}
                </ChipRow>
                {hasTags ? (
                  <Button
                    testID={`analysis-details-${s.sectionId}`}
                    kind="secondary"
                    title={detailsOpen ? tr.analysis.detailsHide : tr.analysis.detailsShow}
                    accessibilityLabel={tr.analysis.detailsA11y(sectionName, detailsOpen)}
                    onPress={() => setDetails((prev) => ({ ...prev, [s.sectionId]: !detailsOpen }))}
                  />
                ) : null}
                {detailsOpen ? <Label variant="small">{tr.analysis.detailsNote}</Label> : null}
                {detailsOpen
                  ? Object.entries(tagged).map(([topicId, counts]) => {
                      const name = topicName(topicId) ?? tr.analysis.unknownTopic;
                      return (
                        <View key={topicId} style={{ gap: 4 }}>
                          <Label style={{ fontWeight: '600' }}>{name}</Label>
                          <Stepper
                            testID={`analysis-wrong-${topicId}`}
                            label={tr.analysis.wrong}
                            accessibilityLabel={tr.analysis.countLabel(name, tr.analysis.wrong)}
                            value={String(counts.wrong)}
                            onMinus={() => setCount(s.sectionId, topicId, 'wrong', counts.wrong - 1)}
                            onPlus={() => setCount(s.sectionId, topicId, 'wrong', counts.wrong + 1)}
                            minusDisabled={counts.wrong === 0}
                            plusDisabled={wrongTagged >= s.wrong}
                          />
                          <Stepper
                            testID={`analysis-blank-${topicId}`}
                            label={tr.analysis.blank}
                            accessibilityLabel={tr.analysis.countLabel(name, tr.analysis.blank)}
                            value={String(counts.blank)}
                            onMinus={() => setCount(s.sectionId, topicId, 'blank', counts.blank - 1)}
                            onPlus={() => setCount(s.sectionId, topicId, 'blank', counts.blank + 1)}
                            minusDisabled={counts.blank === 0}
                            plusDisabled={blankTagged >= blank}
                          />
                        </View>
                      );
                    })
                  : null}
                {nextSection ? (
                  <Button
                    testID={`analysis-next-${s.sectionId}`}
                    kind="secondary"
                    title={tr.analysis.nextSection(tr.subject(nextSection.sectionId))}
                    onPress={() => openAndScroll(nextSection.sectionId)}
                  />
                ) : null}
              </>
            ) : null}
            {errors[s.sectionId] ? (
              <Label variant="small" style={{ color: c.danger }}>
                {tr.analysis.markErrors[errors[s.sectionId]]}
              </Label>
            ) : null}
          </Card>
        );
        return (
          <View key={s.sectionId} ref={open ? sectionRef : undefined} collapsable={false}>
            {card}
          </View>
        );
      })}

      {askingToLeave ? (
        <View style={{ gap: space.sm }}>
          <Label live={leaveAttempt} testID="analysis-discard-question">
            {tr.analysis.discardQuestion}
          </Label>
          <ResponsiveRow>
            <Button testID="analysis-discard-stay" kind="secondary" title={tr.exams.discardStay} onPress={stay} />
            <Button testID="analysis-discard-leave" kind="danger" title={tr.exams.discardLeave} onPress={leave} />
          </ResponsiveRow>
        </View>
      ) : null}
      <Button testID="analysis-save" large title={tr.analysis.save} onPress={save} />
    </Screen>
  );
}
