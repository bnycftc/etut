import { render, screen } from '@testing-library/react-native';

import RemindersScreen from '../../../app/hatirlaticilar';
import { DEFAULT_REMINDER_PREFS as mockReminderPrefs } from '../../domain/reminders';
import { useNotificationPermission } from '../../state/notification-permission';

jest.mock('../../state/app-state', () => ({
  useAppState: () => ({ dataVersions: { settings: 0 }, notifyDataChanged: jest.fn() }),
  useStored: (_key: string, read: () => unknown) => read(),
}));
jest.mock('../../state/notification-permission', () => ({ useNotificationPermission: jest.fn() }));
jest.mock('../../storage/kv', () => ({
  loadReminderPrefs: () => ({ ...mockReminderPrefs, daily: { enabled: true, hour: 17, minute: 30 } }),
  loadRemindersConfirmed: () => true,
  storeReminderPrefs: jest.fn(),
}));

it('shows a restored reminder as off until the device grants notification permission', () => {
  const permission = jest.mocked(useNotificationPermission);
  permission.mockReturnValue('undetermined');
  const { rerender } = render(<RemindersScreen />);
  expect(screen.getByTestId('reminder-daily-toggle').props.value).toBe(false);
  expect(screen.getByTestId('reminders-permission')).toBeTruthy();

  permission.mockReturnValue('granted');
  rerender(<RemindersScreen />);
  expect(screen.getByTestId('reminder-daily-toggle').props.value).toBe(true);
  expect(screen.getByTestId('reminder-daily-time')).toBeTruthy();
});
