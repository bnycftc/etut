import { router } from 'expo-router';
import { Linking } from 'react-native';

import {
  DAILY_MINUTE_STEP,
  effectiveReminderPrefs,
  LONG_SESSION_HOURS,
  type ReminderKey,
  type ReminderPrefs,
} from '@/domain/reminders';
import { useAppState, useStored } from '@/state/app-state';
import { useNotificationPermission } from '@/state/notification-permission';
import { loadReminderPrefs, loadRemindersConfirmed, storeReminderPrefs } from '@/storage/kv';
import { tr } from '@/strings';
import { Button, Card, Label, Screen, Stepper, SwitchRow } from '@/ui/components';
import { usePalette } from '@/ui/theme';

export default function RemindersScreen() {
  const { dataVersions, notifyDataChanged } = useAppState();
  const stored = useStored(`reminders|${dataVersions.settings}`, loadReminderPrefs);
  const confirmed = useStored(`reminders-confirmed|${dataVersions.settings}`, loadRemindersConfirmed);
  const permission = useNotificationPermission();
  const choices = effectiveReminderPrefs(stored, confirmed);
  // Off without the system permission; `null` = not read yet (no switch may flip while it loads).
  const prefs = effectiveReminderPrefs(choices, permission === null || permission === 'granted');
  const c = usePalette();

  const save = (next: ReminderPrefs) => {
    storeReminderPrefs(next);
    notifyDataChanged('settings');
  };
  const setEnabled = (key: ReminderKey, enabled: boolean) => {
    // Turning a reminder on goes through the explanation screen the first time (also when the
    // system permission is already granted: Android 12 and older, or after "Tüm verileri sil"),
    // or when the app lacks system permission.
    if (enabled && (!confirmed || permission !== 'granted')) {
      router.push({ pathname: '/bildirim-izni', params: { enable: key } });
      return;
    }
    save({ ...choices, [key]: { ...choices[key], enabled } });
  };
  const daily = prefs.daily;
  const setDaily = (hour: number, minute: number) => {
    const total = (((hour * 60 + minute) % 1440) + 1440) % 1440;
    save({ ...choices, daily: { ...choices.daily, hour: Math.floor(total / 60), minute: total % 60 } });
  };

  return (
    <Screen testID="reminders-screen">
      <Card>
        <Label variant="small">{tr.reminders.info}</Label>
        {permission === 'undetermined' ? (
          <>
            <Label testID="reminders-permission-missing" style={{ color: c.warning }}>
              {tr.reminders.permissionMissing}
            </Label>
            <Button
              testID="reminders-permission"
              title={tr.reminders.permissionAsk}
              onPress={() => router.push('/bildirim-izni')}
            />
          </>
        ) : null}
        {permission === 'denied' ? (
          <>
            <Label testID="reminders-permission-denied" style={{ color: c.warning }}>
              {tr.reminders.permissionDenied}
            </Label>
            <Button
              testID="reminders-open-settings"
              kind="secondary"
              title={tr.reminders.openSettings}
              onPress={() => void Linking.openSettings()}
            />
          </>
        ) : null}
        {permission === 'unsupported' ? <Label variant="muted">{tr.reminders.unsupported}</Label> : null}
      </Card>

      <Card>
        <SwitchRow
          testID="reminder-long-toggle"
          label={tr.reminders.longSession}
          info={tr.reminders.longSessionInfo(prefs.longSession.hours)}
          value={prefs.longSession.enabled}
          onChange={(on) => setEnabled('longSession', on)}
        />
        {prefs.longSession.enabled ? (
          <Stepper
            testID="reminder-long-hours"
            label={tr.reminders.longSessionHours}
            value={tr.reminders.hours(prefs.longSession.hours)}
            onMinus={() => save({ ...choices, longSession: { ...choices.longSession, hours: choices.longSession.hours - 1 } })}
            onPlus={() => save({ ...choices, longSession: { ...choices.longSession, hours: choices.longSession.hours + 1 } })}
            minusDisabled={prefs.longSession.hours <= LONG_SESSION_HOURS.min}
            plusDisabled={prefs.longSession.hours >= LONG_SESSION_HOURS.max}
          />
        ) : null}
      </Card>

      <Card>
        <SwitchRow
          testID="reminder-pomodoro-toggle"
          label={tr.reminders.pomodoro}
          info={tr.reminders.pomodoroInfo}
          value={prefs.pomodoro.enabled}
          onChange={(on) => setEnabled('pomodoro', on)}
        />
      </Card>

      <Card>
        <SwitchRow
          testID="reminder-daily-toggle"
          label={tr.reminders.daily}
          info={tr.reminders.dailyInfo}
          value={daily.enabled}
          onChange={(on) => setEnabled('daily', on)}
        />
        {daily.enabled ? (
          <>
            <Label testID="reminder-daily-time" variant="heading">
              {tr.reminders.time(daily.hour, daily.minute)}
            </Label>
            <Stepper
              testID="reminder-daily-hour"
              label={tr.reminders.dailyHour}
              value={String(daily.hour).padStart(2, '0')}
              onMinus={() => setDaily(daily.hour - 1, daily.minute)}
              onPlus={() => setDaily(daily.hour + 1, daily.minute)}
            />
            <Stepper
              testID="reminder-daily-minute"
              label={tr.reminders.dailyMinute}
              value={String(daily.minute).padStart(2, '0')}
              onMinus={() => setDaily(daily.hour, daily.minute - DAILY_MINUTE_STEP)}
              onPlus={() => setDaily(daily.hour, daily.minute + DAILY_MINUTE_STEP)}
            />
          </>
        ) : null}
      </Card>

      <Card>
        <SwitchRow
          testID="reminder-exam-toggle"
          label={tr.reminders.examAnalysis}
          info={tr.reminders.examAnalysisInfo}
          value={prefs.examAnalysis.enabled}
          onChange={(on) => setEnabled('examAnalysis', on)}
        />
      </Card>
    </Screen>
  );
}
