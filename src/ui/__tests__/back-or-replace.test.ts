import { router } from 'expo-router';

import { backOrReplace } from '../back-or-replace';

jest.mock('expo-router', () => ({ router: { canGoBack: jest.fn(), back: jest.fn(), replace: jest.fn() } }));

it('goes back with history or replaces the root route when opened directly', () => {
  jest.mocked(router.canGoBack).mockReturnValue(true);
  backOrReplace();
  expect(router.back).toHaveBeenCalledTimes(1);
  expect(router.replace).not.toHaveBeenCalled();

  jest.mocked(router.canGoBack).mockReturnValue(false);
  backOrReplace();
  backOrReplace('/hatirlaticilar');
  expect(router.back).toHaveBeenCalledTimes(1);
  expect(router.replace).toHaveBeenNthCalledWith(1, '/');
  expect(router.replace).toHaveBeenNthCalledWith(2, '/hatirlaticilar');
});
