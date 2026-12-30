import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { setCockpitTint } from '../services/theme';
import { useOrbLookKey } from './useOrbLook';

describe('useOrbLookKey', () => {
  const root = document.documentElement;
  afterEach(() => {
    delete root.dataset.cockpit;
    setCockpitTint(null);
  });

  it('follows the accent while the window is its own', () => {
    const { result } = renderHook(() => useOrbLookKey());
    const own = result.current;
    act(() => setCockpitTint('#ff8800'));
    expect(result.current).not.toBe(own);
    act(() => setCockpitTint(null));
    expect(result.current).toBe(own);
  });

  it('holds while the window stands in the cockpit: a page opened and closed there builds no orb', async () => {
    const { result } = renderHook(() => useOrbLookKey());
    const own = result.current;
    // The order App.tsx keeps (cockpit:page): first the standing, then the cockpit's colour.
    await act(async () => {
      root.dataset.cockpit = 'page';
      setCockpitTint('#ff8800');
    });
    expect(root.dataset.accent).toBeTruthy(); // the page does wear the cockpit's colour
    expect(result.current).toBe(own);
    await act(async () => {
      delete root.dataset.cockpit;
      setCockpitTint(null);
    });
    expect(result.current).toBe(own);
  });

  it('reads what changed meanwhile as soon as the window is its own again', async () => {
    const { result } = renderHook(() => useOrbLookKey());
    const own = result.current;
    await act(async () => {
      root.dataset.cockpit = 'page';
      setCockpitTint('#ff8800');
    });
    expect(result.current).toBe(own);
    // No theme event here: the end of the standing alone is the signal.
    await act(async () => {
      delete root.dataset.cockpit;
    });
    expect(result.current).not.toBe(own);
  });
});
