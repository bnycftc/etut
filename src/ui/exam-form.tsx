import { router, Stack, useNavigation } from 'expo-router';
import { type NavigationAction, usePreventRemove } from 'expo-router/react-navigation';
import { useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Keyboard,
  Platform,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { entryComplete } from '../domain/count-entry';
import { addDays, type DayKey, istanbulDayKey } from '../domain/istanbul-day';
import {
  EXAM_SECTIONS,
  type ExamKind,
  type ExamScope,
  formatNet,
  isEmptyExam,
  net,
  type SectionScore,
  sectionNetsAddUp,
  sectionsFor,
  totalNet,
  validateScore,
  wrongsPerCorrect,
} from '../domain/net';
import { useNow } from '../state/app-state';
import { tr } from '../strings';
import { Button, Card, Chip, ChipRow, HeaderButton, Label, PeriodNav, ResponsiveRow, Row } from './components';
import { formatDay } from './format';
import { InfoLink } from './info-link';
import { space, usePalette } from './theme';

type Entry = { correct: string; wrong: string };
type Field = keyof Entry;

export interface ExamFormValues {
  kind: ExamKind;
  scope: ExamScope;
  bransSectionId: string | null;
  takenOn: DayKey;
  scores: SectionScore[];
}

/** Values to start from (editing a saved exam); a new exam starts with TYT, today, empty boxes. */
export interface ExamFormInitial {
  kind: ExamKind;
  scope: ExamScope;
  bransSectionId: string | null;
  takenOn: DayKey;
  scores: readonly SectionScore[];
}

/**
 * Height of the on-screen keyboard (0 while hidden). The number pad has no return or "done" key,
 * so the form draws its own Önceki / Sonraki / Bitti bar right above it. InputAccessoryView is not
 * used: it is not drawn inside the sheet the exam screens are presented in (E2E run 37818248269).
 */
function useKeyboardHeight(): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const shown = Keyboard.addListener(showEvent, (e) => setHeight(e.endCoordinates.height));
    const hidden = Keyboard.addListener(hideEvent, () => setHeight(0));
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);
  return height;
}

/** Whether a screen reader is running; auto-advance stays off so focus does not jump away. */
function useScreenReaderEnabled(): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    // react-native-web always answers true.
    if (Platform.OS === 'web') return;
    let active = true;
    const sub = AccessibilityInfo.addEventListener('screenReaderChanged', (on) => {
      active = false;
      setEnabled(on);
    });
    AccessibilityInfo.isScreenReaderEnabled().then(
      (on) => {
        if (active) setEnabled(on);
      },
      () => {},
    );
    return () => {
      active = false;
      sub.remove();
    };
  }, []);
  return enabled;
}

/** Empty input counts as 0; anything else must be a whole number. */
function parseCount(text: string): number {
  const trimmed = text.trim();
  if (trimmed === '') return 0;
  return /^\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN;
}

function entriesOf(scores: readonly SectionScore[]): Record<string, Entry> {
  return Object.fromEntries(
    scores.map((s) => [s.sectionId, { correct: String(s.correct), wrong: String(s.wrong) }]),
  );
}

/**
 * Whether leaving now loses something: a new exam once any count is entered, a saved exam once any
 * value differs from what was saved (opening and closing it unchanged never asks).
 */
function hasUnsavedInput(values: ExamFormValues, initial: ExamFormInitial | undefined): boolean {
  if (initial === undefined) return !isEmptyExam(values.scores);
  // A section the saved exam has no row for was an empty box.
  const before = new Map(initial.scores.map((s) => [s.sectionId, s]));
  return (
    values.kind !== initial.kind ||
    values.scope !== initial.scope ||
    values.bransSectionId !== initial.bransSectionId ||
    values.takenOn !== initial.takenOn ||
    values.scores.some(
      (s) => s.correct !== (before.get(s.sectionId)?.correct ?? 0) || s.wrong !== (before.get(s.sectionId)?.wrong ?? 0),
    )
  );
}

/** Whether a paper has a count above 0 that is not just the saved one. */
function hasTypedCounts(entries: Record<string, Entry> | undefined, saved: readonly SectionScore[]): boolean {
  const before = entriesOf(saved);
  return Object.entries(entries ?? {}).some(([sectionId, entry]) =>
    (['correct', 'wrong'] as const).some((field) => {
      const count = parseCount(entry[field]);
      return count > 0 && count !== parseCount(before[sectionId]?.[field] ?? '');
    }),
  );
}

/**
 * Mock exam form, for a new exam and for correcting a saved one. Number pad with
 * "‹ Önceki / Sonraki › / Bitti" above it on iOS (the pad has no return key) and a "next" return
 * key elsewhere; the focused box scrolls above the keyboard and the total with "Kaydet" stays at
 * the bottom of the screen. `onSave` runs once: further taps are ignored (no duplicate exam).
 */
export function ExamForm({
  kinds,
  initial,
  note,
  onSave,
}: {
  /** Papers offered (never empty). */
  kinds: readonly ExamKind[];
  initial?: ExamFormInitial;
  note?: string;
  onSave: (values: ExamFormValues) => void;
}) {
  const c = usePalette();
  const [kind, setKind] = useState<ExamKind>(initial?.kind ?? kinds[0]);
  const [scope, setScope] = useState<ExamScope>(initial?.scope ?? 'genel');
  const [bransId, setBransId] = useState<string>(
    initial?.bransSectionId ?? EXAM_SECTIONS[initial?.kind ?? kinds[0]][0].id,
  );
  const [day, setDay] = useState<DayKey>(() => initial?.takenOn ?? istanbulDayKey(Date.now()));
  // Counts per paper: a tap on another paper keeps them, only the shown paper is saved.
  const [entriesByKind, setEntriesByKind] = useState<Partial<Record<ExamKind, Record<string, Entry>>>>(() =>
    initial ? { [initial.kind]: entriesOf(initial.scores) } : {},
  );
  const entries = entriesByKind[kind] ?? {};
  const [showErrors, setShowErrors] = useState(false);
  // Each refused Kaydet reads "fix the fields" out again.
  const [saveAttempt, setSaveAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  // "Kaydet" on a form with nothing entered: refused with a reason (read out again on each tap).
  const [emptyAttempt, setEmptyAttempt] = useState(0);
  // Leaving with unsaved input (Vazgeç or pulling the sheet down) asks first; the held navigation
  // runs on "Kaydetmeden çık".
  const [leaveAttempt, setLeaveAttempt] = useState(0);
  const pendingLeave = useRef<NavigationAction | null>(null);
  const navigation = useNavigation();
  const inputs = useRef<Record<string, TextInput | null>>({});
  const keyboardHeight = useKeyboardHeight();
  const screenReader = useScreenReaderEnabled();
  const [focused, setFocused] = useState<number | null>(null);

  // A render clock, not Date.now() (the React Compiler would compute it once per mount).
  const now = useNow(false);
  const today = istanbulDayKey(now);
  const yesterday = addDays(today, -1);
  const sections = sectionsFor(kind, scope, bransId);
  const scores: SectionScore[] = sections.map((s) => ({
    sectionId: s.id,
    questions: s.questions,
    correct: parseCount(entries[s.id]?.correct ?? ''),
    wrong: parseCount(entries[s.id]?.wrong ?? ''),
  }));
  const errors = scores.map(validateScore);
  const hasErrors = errors.some((e) => e !== null);
  const empty = isEmptyExam(scores);
  const fields = sections.flatMap((s) => [`${s.id}:correct`, `${s.id}:wrong`]);
  const values: ExamFormValues = {
    kind,
    scope,
    bransSectionId: scope === 'brans' ? bransId : null,
    takenOn: day,
    scores,
  };
  // Papers not on screen with typed counts: "Kaydet" does not save them.
  const otherKinds = kinds.filter(
    (k) => k !== kind && hasTypedCounts(entriesByKind[k], k === initial?.kind ? initial.scores : []),
  );
  const unsaved = hasUnsavedInput(values, initial) || otherKinds.length > 0;

  // iOS: while it holds, pulling the sheet down is stopped natively and lands here instead.
  usePreventRemove(unsaved, ({ data }) => {
    // "Kaydet" closes the form itself (onSave → router.back()): nothing is lost then.
    if (savingRef.current) {
      navigation.dispatch(data.action);
      return;
    }
    pendingLeave.current = data.action;
    Keyboard.dismiss();
    setLeaveAttempt((n) => n + 1);
  });
  const askingToLeave = leaveAttempt > 0 && unsaved;

  const chooseKind = (k: ExamKind) => {
    if (k === kind) return;
    setKind(k);
    setBransId(EXAM_SECTIONS[k][0].id);
    setShowErrors(false);
  };

  const setEntry = (sectionId: string, field: Field, value: string) => {
    setEntriesByKind((prev) => ({
      ...prev,
      [kind]: {
        ...prev[kind],
        [sectionId]: { ...(prev[kind]?.[sectionId] ?? { correct: '', wrong: '' }), [field]: value },
      },
    }));
  };

  const focusField = (index: number) => {
    const key = fields[index];
    if (key === undefined) {
      Keyboard.dismiss();
      return;
    }
    inputs.current[key]?.focus();
  };

  const save = () => {
    if (savingRef.current) return;
    if (hasErrors || sections.length === 0) {
      setShowErrors(true);
      setSaveAttempt((n) => n + 1);
      return;
    }
    if (empty) {
      setEmptyAttempt((n) => n + 1);
      return;
    }
    savingRef.current = true;
    setSaving(true);
    onSave(values);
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

  const choice = (group: string, item: string) => tr.exams.choiceLabel(group, item);

  return (
    <View style={{ flex: 1, backgroundColor: c.background }}>
      {/* A sheet has no back button: "Vazgeç" is the visible way out (it asks first when needed). */}
      <Stack.Screen options={HEADER_OPTIONS} />
      <ScrollView
        testID="exam-form"
        style={{ flex: 1 }}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
        automaticallyAdjustKeyboardInsets>
        {note ? <Label variant="small">{note}</Label> : null}
        <Card>
          <Label variant="heading" testID="exam-form-kind-title">
            {tr.exams.kind}
          </Label>
          <ChipRow>
            {kinds.map((k) => (
              <Chip
                key={k}
                testID={`exam-kind-${k}`}
                title={tr.examKind(k)}
                accessibilityLabel={choice(tr.exams.kind, tr.examKind(k))}
                selected={k === kind}
                onPress={() => chooseKind(k)}
              />
            ))}
          </ChipRow>
          {otherKinds.length > 0 ? (
            <Label variant="small" testID="exam-form-other-kinds">
              {tr.exams.onlyShownSaved(tr.examKind(kind), otherKinds.map((k) => tr.examKind(k)).join(', '))}
            </Label>
          ) : null}
          <Row wrap>
            <Label variant="small" testID="exam-net-rule" style={{ flexShrink: 1 }}>
              {tr.exams.netRule(wrongsPerCorrect(kind))}
            </Label>
            <InfoLink testID="exam-net-info" section="net" term={tr.infoLink.net} />
          </Row>

          <Label variant="heading">{tr.exams.scope}</Label>
          <ChipRow>
            <Chip
              testID="exam-scope-genel"
              title={tr.exams.scopeGenel}
              accessibilityLabel={choice(tr.exams.scope, tr.exams.scopeGenel)}
              selected={scope === 'genel'}
              onPress={() => setScope('genel')}
            />
            <Chip
              testID="exam-scope-brans"
              title={tr.exams.scopeBrans}
              accessibilityLabel={choice(tr.exams.scope, tr.exams.scopeBrans)}
              selected={scope === 'brans'}
              onPress={() => setScope('brans')}
            />
          </ChipRow>

          {scope === 'brans' ? (
            <>
              <Label variant="heading">{tr.exams.section}</Label>
              <ChipRow>
                {EXAM_SECTIONS[kind].map((s) => (
                  <Chip
                    key={s.id}
                    testID={`exam-brans-${s.id}`}
                    title={tr.subject(s.id)}
                    accessibilityLabel={choice(tr.exams.section, tr.subject(s.id))}
                    selected={s.id === bransId}
                    onPress={() => setBransId(s.id)}
                  />
                ))}
              </ChipRow>
            </>
          ) : null}

          <Label variant="heading">{tr.exams.date}</Label>
          <ChipRow>
            <Chip
              testID="exam-day-today"
              title={tr.exams.today}
              accessibilityLabel={choice(tr.exams.date, tr.exams.today)}
              selected={day === today}
              onPress={() => setDay(today)}
            />
            <Chip
              testID="exam-day-yesterday"
              title={tr.exams.yesterday}
              accessibilityLabel={choice(tr.exams.date, tr.exams.yesterday)}
              selected={day === yesterday}
              onPress={() => setDay(yesterday)}
            />
          </ChipRow>
          <PeriodNav
            label={formatDay(day)}
            labelTestID="exam-day"
            prev={{ testID: 'exam-prev-day', title: tr.exams.prevDay, onPress: () => setDay(addDays(day, -1)) }}
            next={{
              testID: 'exam-next-day',
              title: tr.exams.nextDay,
              disabled: day >= today,
              onPress: () => setDay(addDays(day, 1)),
            }}
          />
        </Card>

        <Card>
          {sections.map((s, i) => {
            const score = scores[i];
            const error = errors[i];
            return (
              <View key={s.id} style={styles.section}>
                <Row>
                  <Label style={{ flex: 1, fontWeight: '600' }}>{tr.subject(s.id)}</Label>
                  <Label variant="small">{tr.exams.questions(s.questions)}</Label>
                </Row>
                <Row>
                  {(['correct', 'wrong'] as const).map((field) => {
                    const key = `${s.id}:${field}`;
                    const index = fields.indexOf(key);
                    const last = index === fields.length - 1;
                    const label = field === 'correct' ? tr.exams.correct : tr.exams.wrong;
                    const value = entries[s.id]?.[field] ?? '';
                    return (
                      <CountInput
                        key={field}
                        testID={`exam-${field}-${s.id}`}
                        inputRef={(r) => {
                          inputs.current[key] = r;
                        }}
                        label={label}
                        a11yLabel={tr.exams.countLabel(tr.subject(s.id), label)}
                        value={value}
                        onChange={(v) => {
                          setEntry(s.id, field, v);
                          if (!screenReader && !last && entryComplete(value, v, s.questions)) focusField(index + 1);
                        }}
                        last={last}
                        onFocus={() => setFocused(index)}
                        onSubmit={() => focusField(index + 1)}
                      />
                    );
                  })}
                  <View style={styles.netBox}>
                    <Label variant="small">{tr.exams.net}</Label>
                    <Label variant="heading" testID={`exam-net-${s.id}`}>
                      {error === null ? formatNet(net(score.correct, score.wrong, kind)) : '–'}
                    </Label>
                  </View>
                </Row>
                {error !== null && (showErrors || error === 'too_many') ? (
                  <Label variant="small" style={{ color: c.danger }}>
                    {tr.scoreError(error)}
                  </Label>
                ) : null}
              </View>
            );
          })}
        </Card>

        {showErrors && hasErrors ? (
          <Label live={saveAttempt} style={{ color: c.danger }}>{tr.exams.fixErrors}</Label>
        ) : null}
      </ScrollView>

      <SafeAreaView edges={['bottom']} style={[styles.footer, { backgroundColor: c.surface, borderColor: c.border }]}>
        {askingToLeave ? (
          <View style={styles.footerNote}>
            <Label live={leaveAttempt} testID="exam-discard-question">
              {initial ? tr.exams.discardEdit : tr.exams.discardNew}
            </Label>
            <ResponsiveRow>
              <Button testID="exam-discard-stay" kind="secondary" title={tr.exams.discardStay} onPress={stay} />
              <Button testID="exam-discard-leave" kind="danger" title={tr.exams.discardLeave} onPress={leave} />
            </ResponsiveRow>
          </View>
        ) : null}
        {emptyAttempt > 0 && empty ? (
          <Label live={emptyAttempt} testID="exam-empty-error" style={{ color: c.danger }}>
            {tr.exams.emptyExam}
          </Label>
        ) : null}
        <View style={styles.footerRow}>
          <View style={{ flex: 1 }}>
            <Label variant="small">{tr.exams.totalNet}</Label>
            <Label variant="heading" testID="exam-total-net">
              {hasErrors ? '–' : formatNet(totalNet(scores, kind))}
            </Label>
          </View>
          <View style={{ flex: 1 }}>
            <Button testID="exam-save" title={tr.common.save} disabled={saving} onPress={save} />
          </View>
        </View>
        {/* LGS thirds: the rounded section nets above can miss the total by 0,01 (as on the detail screen). */}
        {!hasErrors && !sectionNetsAddUp(scores, kind) ? (
          <Label variant="small" testID="exam-rounding">
            {tr.exams.roundingNote}
          </Label>
        ) : null}
      </SafeAreaView>

      {keyboardHeight > 0 ? (
        <View
          testID="exam-keyboard-bar"
          style={[styles.accessory, { bottom: keyboardHeight, backgroundColor: c.surface, borderColor: c.border }]}>
            <Button
              testID="exam-keyboard-prev"
              kind="secondary"
              title={tr.exams.prevField}
              accessibilityLabel={tr.exams.prevFieldA11y}
              disabled={focused === null || focused <= 0}
              onPress={() => focusField((focused ?? 0) - 1)}
            />
            <Button
              testID="exam-keyboard-next"
              kind="secondary"
              title={tr.exams.nextField}
              accessibilityLabel={tr.exams.nextFieldA11y}
              disabled={focused === null || focused >= fields.length - 1}
              onPress={() => focusField((focused ?? -1) + 1)}
            />
            <Button testID="exam-keyboard-done" title={tr.exams.keyboardDone} onPress={() => Keyboard.dismiss()} />
        </View>
      ) : null}
    </View>
  );
}

/** One object for every render: the header is set once, not on each keystroke. */
const HEADER_OPTIONS = {
  headerLeft: () => <HeaderButton testID="exam-cancel" title={tr.common.cancel} onPress={() => router.back()} />,
};

function CountInput({
  label,
  a11yLabel,
  value,
  onChange,
  inputRef,
  last,
  onFocus,
  onSubmit,
  testID,
}: {
  label: string;
  a11yLabel: string;
  value: string;
  onChange: (value: string) => void;
  inputRef: (input: TextInput | null) => void;
  last: boolean;
  onFocus: () => void;
  onSubmit: () => void;
  testID?: string;
}) {
  const c = usePalette();
  return (
    <View style={{ flex: 1, gap: 4 }}>
      <Label variant="small">{label}</Label>
      <TextInput
        ref={inputRef}
        testID={testID}
        accessibilityLabel={a11yLabel}
        value={value}
        onChangeText={onChange}
        keyboardType="number-pad"
        inputMode="numeric"
        maxLength={3}
        placeholder="0"
        placeholderTextColor={c.textMuted}
        returnKeyType={last ? 'done' : 'next'}
        submitBehavior={last ? 'blurAndSubmit' : 'submit'}
        onSubmitEditing={onSubmit}
        onFocus={onFocus}
        selectTextOnFocus
        style={[styles.input, { color: c.text, borderColor: c.controlBorder, backgroundColor: c.background }]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  content: { padding: space.lg, gap: space.lg, paddingBottom: space.xl },
  section: { gap: 8, paddingBottom: 8 },
  netBox: { flex: 1, alignItems: 'flex-end', gap: 4 },
  input: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 18,
  },
  footer: {
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  footerRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  footerNote: { gap: space.sm },
  // Wraps at large text sizes ("Bitti" on a second line) instead of running off the screen; stacking
  // all three would cover too much of the form above the keyboard.
  accessory: {
    position: 'absolute',
    left: 0,
    right: 0,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: space.sm,
    paddingHorizontal: space.sm,
    paddingVertical: space.xs,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
