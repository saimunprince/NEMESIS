import { act, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { useLent } from './useLent';

describe('useLent', () => {
  const rig = () => {
    const onLent = vi.fn();
    const hook = renderHook(({ lent }) => {
      const [up, setUp] = useState(false);
      useLent(lent, up, () => setUp(true), () => setUp(false), onLent);
      return { up, setUp };
    }, { initialProps: { lent: false } });
    return { ...hook, onLent };
  };

  it('opens while lent and closes when given back, without calling that the user\'s doing', () => {
    const { result, rerender, onLent } = rig();
    expect(result.current.up).toBe(false);
    rerender({ lent: true });
    expect(result.current.up).toBe(true);
    rerender({ lent: false });
    expect(result.current.up).toBe(false);
    expect(onLent).not.toHaveBeenCalled();
  });

  it('says once when the user puts it away', () => {
    const { result, rerender, onLent } = rig();
    rerender({ lent: true });
    act(() => result.current.setUp(false));
    expect(onLent).toHaveBeenCalledTimes(1);
  });
});
