import * as Application from 'expo-application';
import Constants from 'expo-constants';
import { router } from 'expo-router';
import { useState } from 'react';
import { Alert, Modal, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { GROUPS_ENABLED } from '@/config/features';

import { examDateKind, formatDayInput, readExamDayInput, resolveExamDate } from '@/domain/exam-dates';
import { canUseParentMode } from '@/domain/groups';
import { istanbulDayKey, istanbulYear } from '@/domain/istanbul-day';
import type { YksArea } from '@/domain/net';
import {
  DEFAULT_POMODORO,
  normalizePomodoroConfig,
  type PomodoroConfig,
  POMODORO_LIMITS,
  POMODORO_PRESETS,
  samePomodoroConfig,
} from '@/domain/pomodoro';
import { EXAM_TYPES, type ExamType, YKS_AREAS } from '@/domain/profile';
import { effectiveReminderPrefs } from '@/domain/reminders';
import { GOAL_MAX_MINUTES, GOAL_MIN_MINUTES, goalFromTomorrow } from '@/domain/streak';
import { useAppState, useNow, useStored } from '@/state/app-state';
import { backupExportText, shareBackup } from '@/state/backup-export';
import { useNotificationPermission } from '@/state/notification-permission';
import { studiedToday } from '@/state/study-stats';
import {
  clearTipsSeen,
  loadCustomExamDate,
  loadDailyGoal,
  loadDailyGoalHistory,
  loadPomodoroConfig,
  loadReminderPrefs,
  loadRemindersConfirmed,
  storeCustomExamDate,
  storeDailyGoal,
  storePomodoroConfig,
} from '@/storage/kv';
import { loadGroupsAccount, loadParentAccount } from '@/storage/groups-kv';
import { tr } from '@/strings';
import { groupApi, isAccountGone } from '@/sync/api';
import { LastBackupLabel } from '@/ui/backup-reminder';
import {
  Button,
  Card,
  Chip,
  ChipRow,
  Disclosure,
  Field,
  fillText,
  Label,
  ListRow,
  Row,
  Screen,
  Section,
  Stepper,
  Tag,
} from '@/ui/components';
import { useContactMail } from '@/ui/contact-mail';
import { formatDay, formatDuration } from '@/ui/format';
import { openGuide } from '@/ui/info-link';
import { useReducedMotion } from '@/ui/motion';
import { usePalette } from '@/ui/theme';
import { TimerSettingsCard } from '@/ui/timer-safety';

/** "Tüm verileri sil" asks with the system alert; react-native-web has none (the web preview keeps a dialog). */
const SYSTEM_ALERT = Platform.OS !== 'web';
type BackupNote = { message: string } | { error: string };

const DEFAULT_GOAL_MINUTES = 120;
const GOAL_STEP_MINUTES = 15;

const POMODORO_FIELDS: {
  key: keyof PomodoroConfig;
  label: string;
  step: number;
  format: (n: number) => string;
}[] = [
  { key: 'workMin', label: tr.pomodoro.workLabel, step: 5, format: tr.pomodoro.minutes },
  { key: 'shortBreakMin', label: tr.pomodoro.shortLabel, step: 1, format: tr.pomodoro.minutes },
  { key: 'longBreakMin', label: tr.pomodoro.longLabel, step: 5, format: tr.pomodoro.minutes },
  { key: 'longEvery', label: tr.pomodoro.everyLabel, step: 1, format: tr.pomodoro.every },
];

export default function SettingsScreen() {
  const { active, profile, resetAll, dataVersions, notifyDataChanged, updateExam, createBackup, demo, enterDemo, exitDemo } =
    useAppState();
  // "Örnek verilerle gez" was refused: the student's own timer runs.
  const [demoRefused, setDemoRefused] = useState(false);
  // The example data could not be written (storage error); the student's own data is open again.
  const [demoFailed, setDemoFailed] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [deleteError, setDeleteError] = useState(false);
  // The data on this device could not be deleted (storage error).
  const [wipeFailed, setWipeFailed] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [backingUp, setBackingUp] = useState(false);
  const [backupNote, setBackupNote] = useState<BackupNote | null>(null);
  // `null` = no unsaved choice: the chips show the profile (which a backup restore can change).
  const [draft, setDraft] = useState<{ exam: ExamType; area: YksArea | null } | null>(null);
  const [examSaved, setExamSaved] = useState(false);
  const draftExam = draft?.exam ?? profile?.examType ?? 'YKS';
  const draftArea = draft === null ? (profile?.yksArea ?? null) : draft.area;
  const setDraftExam = (exam: ExamType) => setDraft({ exam, area: draftArea });
  const setDraftArea = (area: YksArea) => setDraft({ exam: draftExam, area });
  const examChanged =
    profile !== null &&
    (draftExam !== profile.examType || (draftExam === 'YKS' && draftArea !== profile.yksArea));
  const saveExam = () => {
    const saved = updateExam(draftExam, draftExam === 'YKS' ? draftArea : null);
    if (saved) setDraft(null);
    setExamSaved(saved);
  };
  const goal = useStored(`goal|${dataVersions.settings}`, loadDailyGoal);
  const goalHistory = useStored(`goalHistory|${dataVersions.settings}`, loadDailyGoalHistory);
  const setGoal = (minutes: number | null) => {
    const now = Date.now();
    storeDailyGoal(minutes, istanbulDayKey(now), studiedToday(active, now));
    notifyDataChanged('settings');
  };
  const pomodoro = useStored(`pomodoro|${dataVersions.settings}`, loadPomodoroConfig);
  const setPomodoro = (config: PomodoroConfig) => {
    storePomodoroConfig(normalizePomodoroConfig(config));
    notifyDataChanged('settings');
  };
  const c = usePalette();
  const reduceMotion = useReducedMotion();
  const examType = profile?.examType ?? 'DIGER';
  const customDay = useStored(`examDate|${examType}|${dataVersions.settings}`, () => loadCustomExamDate(examType));
  // The built-in date moves on to the next exam once one is over: the day is kept current.
  const today = istanbulDayKey(useNow(false));
  const examDate = resolveExamDate(examType, customDay, today);
  // Estimate, official, the student's own or none: the line under the date says which (no year in it).
  const examDateInfo = tr.countdown.settingsInfo(examType, examDateKind(examDate));
  const [dateText, setDateText] = useState('');
  const [dateError, setDateError] = useState(false);
  // Bumped when the error appears or the field is left with a wrong date, so VoiceOver reads it again.
  const [dateAttempt, setDateAttempt] = useState(0);
  // Saved as soon as the field holds a valid date: settings have no Kaydet button (bny, 12 Oct 2026).
  const changeDate = (text: string, left = false) => {
    const day = readExamDayInput(text, dateText, istanbulDayKey(Date.now()), left);
    setDateError(day === 'invalid');
    if (day === 'invalid' && (left || !dateError)) setDateAttempt((n) => n + 1);
    if (day === null || day === 'invalid') {
      setDateText(text);
      return;
    }
    storeCustomExamDate(examType, day);
    setDateText('');
    notifyDataChanged('settings');
  };
  const permission = useNotificationPermission();
  const reminderPrefs = useStored(`reminders|${dataVersions.settings}`, () =>
    effectiveReminderPrefs(loadReminderPrefs(), loadRemindersConfirmed()),
  );
  const enabledReminders = Object.values(reminderPrefs).filter((r) => r.enabled).length;
  const version = Application.nativeApplicationVersion ?? Constants.expoConfig?.version ?? '–';
  const build = Application.nativeBuildVersion ?? '–';
  const parentMode = GROUPS_ENABLED && profile !== null && canUseParentMode(profile.birthYear, istanbulYear(Date.now()));
  // The e-mail of Hakkında → İletişim (same address and subject), without the extra step.
  const feedbackMail = useContactMail();

  // Deletes the data on this device. If that fails it says so; the dialog (web) stays open.
  const wipeDevice = () => {
    setDeleteError(false);
    setWipeFailed(false);
    try {
      resetAll();
    } catch {
      if (SYSTEM_ALERT) Alert.alert(deleteAllTitle, tr.settings.deleteAllFailed, [{ text: tr.common.ok }]);
      else setWipeFailed(true);
      return;
    }
    setConfirming(false);
  };

  // With the group module, "delete all" removes the server account first; if that fails nothing is
  // deleted, so the student can retry instead of losing the way to delete the server data.
  // An account that is already gone (deleted elsewhere, purged after inactivity, no session left
  // on this device) has nothing left to delete there and must not block the local wipe.
  const deleteAll = async () => {
    setDeleteError(false);
    setWipeFailed(false);
    // Demo mode deletes the example data only: the group account stays (app-state `resetAll`).
    if (!demo && GROUPS_ENABLED && (loadGroupsAccount() || loadParentAccount())) {
      setDeleting(true);
      try {
        await groupApi().deleteMyAccount();
      } catch (e) {
        const gone = isAccountGone(e) || !(await groupApi().hasSession().catch(() => true));
        if (!gone) {
          if (SYSTEM_ALERT) askAfterServerFailed();
          else setDeleteError(true);
          return;
        }
      } finally {
        setDeleting(false);
      }
    }
    wipeDevice();
  };

  // "Önce yedek al": the export of the Yedek screen. Nothing is deleted and the question comes
  // back (the dialog stays open), so deleting is still a choice of its own.
  const backupFirst = async (): Promise<BackupNote | null> => {
    if (backingUp) return null;
    // Example data (demo mode) is not the student's: no backup of it, as on the Yedek screen.
    if (demo) {
      const note: BackupNote = { error: tr.demo.backupDisabled };
      setBackupNote(note);
      return note;
    }
    setBackingUp(true);
    setBackupNote(null);
    let note: BackupNote;
    try {
      const appVersion = Application.nativeApplicationVersion ?? Constants.expoConfig?.version ?? '';
      const result = await shareBackup(createBackup(appVersion));
      if (result.kind === 'shared') notifyDataChanged('settings');
      const shown =
        result.kind === 'check_failed' ? { error: tr.settings.deleteAllBackupCheckFailed } : backupExportText(result);
      // Closing the share sheet without saving also counts as shared: say so above "Evet, hepsini sil".
      note = 'message' in shown ? { message: tr.settings.deleteAllBackupDone(shown.message) } : shown;
    } catch {
      note = { error: tr.backup.failed };
    } finally {
      setBackingUp(false);
    }
    setBackupNote(note);
    return note;
  };

  // Demo mode: "delete all" only removes the example data and leaves demo mode, and says so.
  const deleteAllTitle = demo ? tr.demo.deleteAll : tr.settings.deleteAll;
  const deleteAllYes = demo ? tr.demo.deleteAllYes : tr.settings.deleteAllYes;

  // On the device the question is the system alert, its delete button marked destructive. The
  // backup's result is the alert's last paragraph when it comes back.
  const askDeleteAll = (note: BackupNote | null) => {
    const body: string[] = demo ? [tr.demo.deleteAllConfirm] : [tr.settings.deleteAllConfirm, tr.settings.deleteAllAgeNote];
    if (note !== null) body.push('error' in note ? note.error : note.message);
    Alert.alert(deleteAllTitle, body.join('\n\n'), [
      {
        text: tr.settings.deleteAllBackupFirst,
        onPress: () => void backupFirst().then((shown) => askDeleteAll(shown)),
      },
      { text: tr.common.cancel, style: 'cancel' },
      { text: deleteAllYes, style: 'destructive', onPress: () => void deleteAll() },
    ]);
  };
  // Offline or the server is down: retry, or delete the device data on its own (KVKK m.7).
  const askAfterServerFailed = () => {
    Alert.alert(tr.settings.deleteAll, tr.settings.deleteAllServerFailed, [
      { text: tr.common.cancel, style: 'cancel' },
      { text: tr.settings.deleteAllYes, onPress: () => void deleteAll() },
      { text: tr.settings.deleteAllLocalOnly, style: 'destructive', onPress: wipeDevice },
    ]);
  };
  // The dialog is drawn under the status bar and the home indicator.
  const insets = useSafeAreaInsets();

  return (
    <Screen testID="settings-screen">
      {profile !== null ? (
        <Section title={tr.settings.profile}>
          <Card>
            <Row wrap>
              <Label variant="muted" style={fillText}>
                {tr.settings.exam}
              </Label>
              <Label testID="settings-exam-current" style={{ flexShrink: 1 }}>
                {tr.examType(profile.examType)}
                {profile.yksArea ? ` · ${tr.yksArea(profile.yksArea)}` : ''}
              </Label>
            </Row>
            {/* K-20: neither the birth year nor an age group is shown anywhere. */}
            <Label variant="heading">{tr.settings.examChangeTitle}</Label>
            <Label variant="small">{tr.settings.examChangeInfo}</Label>
            {/* Example data (demo mode): the profile is the student's own; it is not changed from here. */}
            {demo ? (
              <Label testID="settings-exam-demo-locked" style={{ color: c.danger }}>
                {tr.demo.examLocked}
              </Label>
            ) : null}
            <ChipRow>
              {EXAM_TYPES.map((t) => (
                <Chip
                  key={t}
                  testID={`settings-exam-type-${t}`}
                  title={tr.examType(t)}
                  selected={t === draftExam}
                  disabled={demo}
                  onPress={() => {
                    setDraftExam(t);
                    setExamSaved(false);
                  }}
                />
              ))}
            </ChipRow>
            {draftExam === 'YKS' ? (
              <>
                <Label variant="muted">{tr.settings.examChangeArea}</Label>
                <ChipRow>
                  {YKS_AREAS.map((a) => (
                    <Chip
                      key={a}
                      testID={`settings-yks-area-${a}`}
                      title={tr.yksArea(a)}
                      selected={a === draftArea}
                      disabled={demo}
                      onPress={() => {
                        setDraftArea(a);
                        setExamSaved(false);
                      }}
                    />
                  ))}
                </ChipRow>
              </>
            ) : null}
            <Button
              testID="settings-exam-save"
              kind="secondary"
              title={tr.settings.examChangeSave}
              disabled={demo || !examChanged || (draftExam === 'YKS' && draftArea === null)}
              onPress={saveExam}
            />
            {examSaved ? (
              <Label testID="settings-exam-saved" variant="small" live>
                {tr.settings.examChangeSaved}
              </Label>
            ) : null}
          </Card>
        </Section>
      ) : null}

      {profile !== null ? (
        <Section title={tr.countdown.settingsTitle}>
          <Card>
            <Row wrap>
              <Label testID="settings-exam-date" style={fillText}>
                {examDate === null ? tr.countdown.none : formatDay(examDate.day)}
              </Label>
              {examDate?.estimated ? <Tag title={tr.countdown.estimated} /> : null}
              {examDate?.custom ? <Tag title={tr.countdown.custom} /> : null}
            </Row>
            {examDateInfo !== null ? (
              <Label variant="small" testID="settings-exam-date-info">
                {examDateInfo}
              </Label>
            ) : null}
            <Row>
              <Field
                testID="settings-exam-date-input"
                label={tr.countdown.input}
                value={dateText}
                onChange={(text) => changeDate(text)}
                onBlur={() => changeDate(dateText, true)}
                maxLength={10}
                numeric={false}
                placeholder={examDate === null ? tr.countdown.placeholder : formatDayInput(examDate.day)}
              />
            </Row>
            {dateError ? (
              <Label variant="small" live={dateAttempt} style={{ color: c.danger }}>
                {tr.countdown.invalid}
              </Label>
            ) : null}
            {examDate?.custom ? (
              <Button
                testID="settings-exam-date-reset"
                kind="secondary"
                title={tr.countdown.reset(examDateKind(resolveExamDate(examType, null, today)))}
                onPress={() => {
                  storeCustomExamDate(profile.examType, null);
                  notifyDataChanged('settings');
                }}
              />
            ) : null}
          </Card>
        </Section>
      ) : null}

      <Section title={tr.goal.title}>
        <Card>
          <Label variant="small">{tr.goal.info}</Label>
          {goal === null ? (
            <Button
              testID="settings-goal-on"
              kind="secondary"
              title={tr.goal.turnOn}
              onPress={() => setGoal(DEFAULT_GOAL_MINUTES)}
            />
          ) : (
            <>
              <Stepper
                testID="settings-goal"
                label={tr.goal.title}
                value={formatDuration(goal * 60_000)}
                onMinus={() => setGoal(goal - GOAL_STEP_MINUTES)}
                onPlus={() => setGoal(goal + GOAL_STEP_MINUTES)}
                minusDisabled={goal <= GOAL_MIN_MINUTES}
                plusDisabled={goal >= GOAL_MAX_MINUTES}
              />
              {goalFromTomorrow(goalHistory, today) !== null ? (
                <Label variant="small" testID="settings-goal-starts-tomorrow">
                  {tr.goal.startsTomorrow}
                </Label>
              ) : null}
              <Button
                testID="settings-goal-off"
                kind="secondary"
                title={tr.goal.turnOff}
                onPress={() => setGoal(null)}
              />
            </>
          )}
        </Card>
      </Section>

      <Section title={tr.pomodoro.settingsTitle}>
        <Card>
          <Label variant="small">{tr.pomodoro.breakNote}</Label>
          <Label variant="muted">{tr.pomodoro.presets}</Label>
          <ChipRow>
            {POMODORO_PRESETS.map((preset) => (
              <Chip
                key={`${preset.workMin}-${preset.shortBreakMin}`}
                testID={`settings-pomodoro-preset-${preset.workMin}-${preset.shortBreakMin}`}
                title={tr.pomodoro.preset(preset.workMin, preset.shortBreakMin)}
                accessibilityLabel={tr.pomodoro.presetA11y(preset.workMin, preset.shortBreakMin)}
                selected={samePomodoroConfig(pomodoro, preset)}
                onPress={() => setPomodoro(preset)}
              />
            ))}
          </ChipRow>
          {/* The single durations: closed while a preset is in use, open on a config of one's own. */}
          <Disclosure
            testID="settings-pomodoro-details"
            title={tr.pomodoro.details}
            initiallyOpen={!POMODORO_PRESETS.some((preset) => samePomodoroConfig(pomodoro, preset))}>
            {POMODORO_FIELDS.map(({ key, label, step, format }) => (
              <Stepper
                key={key}
                testID={`settings-pomodoro-${key}`}
                label={label}
                value={format(pomodoro[key])}
                onMinus={() => setPomodoro({ ...pomodoro, [key]: pomodoro[key] - step })}
                onPlus={() => setPomodoro({ ...pomodoro, [key]: pomodoro[key] + step })}
                minusDisabled={pomodoro[key] <= POMODORO_LIMITS[key].min}
                plusDisabled={pomodoro[key] >= POMODORO_LIMITS[key].max}
              />
            ))}
            <Button
              testID="settings-pomodoro-reset"
              kind="secondary"
              title={tr.pomodoro.reset}
              onPress={() => setPomodoro(DEFAULT_POMODORO)}
            />
          </Disclosure>
        </Card>
      </Section>

      <TimerSettingsCard />

      {/* Rows that open another screen sit on the background (no card), like iOS Settings. */}
      <Section title={tr.reminders.title}>
        <ListRow
          icon="reminders"
          testID="settings-reminders"
          title={tr.reminders.open}
          onPress={() => router.push('/hatirlaticilar')}
        />
        <Label testID="settings-reminders-summary" variant="small" style={styles.rowNote}>
          {permission === 'granted'
            ? tr.reminders.summaryOn(enabledReminders)
            : permission === 'unsupported'
              ? tr.reminders.unsupported
              : tr.reminders.summaryOff}
        </Label>
      </Section>

      {/* Example data (demo mode): in, or back to the student's own data. */}
      <Section title={tr.demo.banner}>
        <Card>
          <Label variant="muted">{demo ? tr.demo.leaveInfo : tr.demo.enterInfo}</Label>
          {demo ? (
            <Button testID="settings-demo-exit" kind="secondary" title={tr.demo.leave} onPress={exitDemo} />
          ) : (
            <Button
              testID="settings-demo-enter"
              kind="secondary"
              title={tr.demo.enter}
              onPress={() => {
                setDemoRefused(false);
                setDemoFailed(false);
                void enterDemo().then(
                  (result) => {
                    setDemoRefused(result === 'timer_running');
                    if (result === 'ok') router.navigate('/');
                  },
                  () => setDemoFailed(true),
                );
              }}
            />
          )}
          {demoRefused && !demo ? (
            <Label testID="settings-demo-timer-running" variant="small" live style={{ color: c.danger }}>
              {tr.demo.timerRunning}
            </Label>
          ) : null}
          {demoFailed && !demo ? (
            <Label testID="settings-demo-failed" variant="small" live style={{ color: c.danger }}>
              {tr.demo.failed}
            </Label>
          ) : null}
        </Card>
      </Section>

      <Section title={tr.settings.dataTitle}>
        <Card>
          <Label variant="muted">{GROUPS_ENABLED ? tr.settings.dataInfoGroups : tr.settings.dataInfo}</Label>
          <LastBackupLabel testID="settings-last-backup" />
        </Card>
        <ListRow
          icon="backup"
          testID="settings-open-backup"
          title={tr.backup.title}
          onPress={() => router.push('/yedek')}
        />
        {/* Tonal red: it only opens the question; the full red fill is "Evet, hepsini sil". */}
        <View style={styles.sectionAction}>
          <Button
            kind="dangerSoft"
            testID="settings-delete-all"
            title={deleteAllTitle}
            onPress={() => {
              if (SYSTEM_ALERT) {
                askDeleteAll(null);
                return;
              }
              setBackupNote(null);
              setWipeFailed(false);
              setConfirming(true);
            }}
          />
        </View>
      </Section>

      {/* Web preview only (react-native-web has no Alert); the device asks with the system alert.
          The button sits at the bottom of a long screen: confirm in a centred dialog so the
          destructive choice is always on screen, never hidden behind the tab bar. At large text
          sizes only the text scrolls: Vazgeç and "Evet, hepsini sil" stay visible below it. */}
      <Modal
        visible={confirming}
        transparent
        animationType={reduceMotion ? 'none' : 'fade'}
        onRequestClose={() => setConfirming(false)}>
        <View style={[styles.backdrop, { paddingTop: 24 + insets.top, paddingBottom: 24 + insets.bottom }]}>
          {/* Tapping the dimmed area cancels (decorative for screen readers: Vazgeç does the same). */}
          <Pressable
            testID="settings-delete-all-backdrop"
            style={StyleSheet.absoluteFill}
            onPress={() => setConfirming(false)}
            accessible={false}
            importantForAccessibility="no"
          />
          <View
            testID="settings-delete-all-dialog"
            accessibilityViewIsModal
            style={[styles.dialog, { backgroundColor: c.surface, borderColor: c.border }]}>
            <ScrollView
              testID="settings-delete-all-scroll"
              style={styles.dialogText}
              contentContainerStyle={styles.dialogTextContent}>
              <Label variant="heading">{deleteAllTitle}</Label>
              <Label testID="settings-delete-all-text">{demo ? tr.demo.deleteAllConfirm : tr.settings.deleteAllConfirm}</Label>
              {demo ? null : <Label variant="small">{tr.settings.deleteAllAgeNote}</Label>}
              <Button
                kind="secondary"
                testID="settings-delete-all-backup"
                title={tr.settings.deleteAllBackupFirst}
                disabled={deleting || backingUp}
                onPress={() => void backupFirst()}
              />
              {backupNote !== null ? (
                <Label
                  testID="settings-delete-all-backup-note"
                  variant="small"
                  live
                  style={'error' in backupNote ? { color: c.danger } : undefined}>
                  {'error' in backupNote ? backupNote.error : backupNote.message}
                </Label>
              ) : null}
              {deleteError ? (
                <>
                  <Label variant="small" live style={{ color: c.danger }}>
                    {tr.settings.deleteAllServerFailed}
                  </Label>
                  {/* Offline or the server is down: the device data can always be deleted (KVKK m.7). */}
                  <Button
                    kind="secondary"
                    testID="settings-delete-local-only"
                    title={tr.settings.deleteAllLocalOnly}
                    disabled={deleting}
                    onPress={wipeDevice}
                  />
                </>
              ) : null}
              {wipeFailed ? (
                <Label testID="settings-delete-all-failed" variant="small" live style={{ color: c.danger }}>
                  {tr.settings.deleteAllFailed}
                </Label>
              ) : null}
            </ScrollView>
            {/* Vazgeç first: if anything is ever cut off, it is not the way out. */}
            <Button
              kind="secondary"
              testID="settings-delete-all-cancel"
              title={tr.common.cancel}
              onPress={() => setConfirming(false)}
            />
            <Button
              kind="danger"
              testID="settings-delete-all-confirm"
              title={deleteAllYes}
              disabled={deleting || backingUp}
              onPress={() => void deleteAll()}
            />
          </View>
        </View>
      </Modal>

      {GROUPS_ENABLED && profile !== null && !profile.soloOnly ? (
        <Section title={tr.privacy.title}>
          <ListRow
            icon="privacy"
            testID="settings-privacy"
            title={tr.privacy.settingsEntry}
            onPress={() => router.push('/gizlilik')}
          />
        </Section>
      ) : null}

      {parentMode ? (
        <Section title={tr.parent.entry}>
          <ListRow icon="parent" testID="settings-parent-mode" title={tr.parent.entry} onPress={() => router.push('/veli')} />
          <Label variant="small" style={styles.rowNote}>
            {tr.parent.entryInfo}
          </Label>
        </Section>
      ) : null}

      <Section title={tr.help.title}>
        <ListRow icon="guide" testID="settings-open-guide" title={tr.help.guide} onPress={() => openGuide()} />
        {/* What "Nasıl çalışır" covers: under its own row, not under "Turu yeniden göster" (V-14). */}
        <Label variant="small" style={styles.rowNote}>
          {tr.help.info}
        </Label>
        <ListRow
          icon="tips"
          testID="settings-show-tips"
          title={tr.help.showTips}
          onPress={() => {
            // The timer tab opens the tips again when it is shown (src/ui/tips.tsx).
            clearTipsSeen();
            router.navigate('/');
          }}
        />
      </Section>

      {/* An action (writes an e-mail), so a button, not a row. */}
      <Section title={tr.contact.feedbackTitle}>
        <Card>
          <Label variant="small">{feedbackMail.email === null ? tr.contact.soonInfo : tr.contact.info}</Label>
          <Button
            testID="settings-feedback"
            kind="secondary"
            title={feedbackMail.email === null ? tr.contact.feedbackSoon : tr.contact.feedback}
            disabled={feedbackMail.email === null}
            onPress={feedbackMail.open}
          />
          {feedbackMail.failed && feedbackMail.email !== null ? (
            <Label testID="settings-feedback-failed" variant="small">
              {tr.contact.failed(feedbackMail.email)}
            </Label>
          ) : null}
        </Card>
      </Section>

      <Section title={tr.settings.about}>
        <Card>
          <Row>
            <Label variant="muted" style={{ flex: 1 }}>
              {tr.settings.version}
            </Label>
            <Label>{version}</Label>
          </Row>
          <Row>
            <Label variant="muted" style={{ flex: 1 }}>
              {tr.settings.build}
            </Label>
            <Label>{build}</Label>
          </Row>
        </Card>
        <ListRow
          icon="info"
          testID="settings-open-about"
          title={tr.settings.openAbout}
          onPress={() => router.push('/hakkinda')}
        />
      </Section>
    </Screen>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'center',
    padding: 24,
    backgroundColor: 'rgba(0, 0, 0, 0.45)',
  },
  dialog: {
    gap: 12,
    padding: 20,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    maxHeight: '100%',
  },
  // Sized to its text, and shrinks (then scrolls) when the dialog reaches the screen height.
  dialogText: { flexGrow: 0, flexShrink: 1 },
  dialogTextContent: { gap: 12 },
  // A note under a row lines up with the row's title (after its 22 pt icon and 12 pt gap).
  rowNote: { paddingLeft: 34 },
  // An action button under the rows of its section, a little apart from them.
  sectionAction: { marginTop: 8 },
});
