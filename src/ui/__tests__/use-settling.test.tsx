import { act, renderHook } from '@testing-library/react-native';

import { useSettling } from '../use-settling';

describe('useSettling', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const render = () =>
    renderHook(({ state }: { state: string }) => useSettling(state), { initialProps: { state: 'a' } });

  it('is true for 400 ms after each change', () => {
    const { result, rerender } = render();
    expect(result.current).toBe(false);
    rerender({ state: 'b' });
    expect(result.current).toBe(true);
    act(() => jest.advanceTimersByTime(399));
    expect(result.current).toBe(true);
    act(() => jest.advanceTimersByTime(1));
    expect(result.current).toBe(false);
  });

  it('leaves no timer behind when the screen goes during the pause', () => {
    const { rerender, unmount } = render();
    const before = jest.getTimerCount();
    rerender({ state: 'b' });
    expect(jest.getTimerCount()).toBeGreaterThan(before);
    unmount();
    expect(jest.getTimerCount()).toBe(before);
  });
});
