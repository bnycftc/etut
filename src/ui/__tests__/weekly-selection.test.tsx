import { fireEvent, render, screen } from '@testing-library/react-native';

import WeeklyScreen from '../../../app/haftalik';
import { startSession as mockStartSession } from '../../domain/timer';
import { tr } from '../../strings';
import { formatStudyTime } from '../format';

const mockNow = Date.parse('2026-06-01T00:10:00+03:00');

jest.mock('../../state/app-state', () => ({
  useAppState: () => ({
    active: mockStartSession('overnight', 'fizik', mockNow - 20 * 60_000),
    dataVersions: { sessions: 0, settings: 0 },
    profile: null,
  }),
  useNow: () => mockNow,
  useStored: (_key: string, read: () => unknown) => read(),
}));
jest.mock('../../state/study-stats', () => ({ useStudyStats: () => ({ today: '2026-06-01', goalOf: null, streak: { current: 0, restUsedThisWeek: false } }) }));
jest.mock('../../storage/sessions', () => ({
  firstSessionStartedAt: () => mockNow - 20 * 60_000,
  sessionsOverlapping: () => [],
}));
jest.mock('../../storage/subject-targets', () => ({ loadSubjectTargets: () => ({}) }));

it('keeps the ongoing Sunday session in May and last week after midnight', () => {
  render(<WeeklyScreen />);
  const total = formatStudyTime(20 * 60_000);
  fireEvent.press(screen.getByTestId('weekly-prev'));
  expect(screen.getByTestId('weekly-total').props.children).toBe(total);
  fireEvent.press(screen.getByTestId('monthly-prev'));
  expect(screen.getByTestId('monthly-total').props.children).toBe(tr.monthly.total(total));
});
