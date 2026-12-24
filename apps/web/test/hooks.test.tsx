import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useApiQuery } from '../src/hooks/useApiQuery';

describe('useApiQuery', () => {
  it('clears stale data while a new workspace/route request is in flight', async () => {
    let resolveSecond: (value: string) => void = () => undefined;
    const second = new Promise<string>((resolve) => {
      resolveSecond = resolve;
    });
    const { result, rerender } = renderHook(
      ({ dependency }: { dependency: string }) =>
        useApiQuery(
          (signal) => {
            if (dependency === 'first') return Promise.resolve('first-data');
            return second.then((value) => {
              if (signal.aborted) throw new Error('request was aborted');
              return value;
            });
          },
          [dependency],
        ),
      { initialProps: { dependency: 'first' } },
    );

    await waitFor(() => expect(result.current.data).toBe('first-data'));
    rerender({ dependency: 'second' });
    await waitFor(() => expect(result.current.data).toBeUndefined());
    expect(result.current.loading).toBe(true);

    await act(async () => {
      resolveSecond('second-data');
    });
    await waitFor(() => expect(result.current.data).toBe('second-data'));
  });

  it('keeps current data visible during a manual refresh', async () => {
    let resolveRefresh: (value: string) => void = () => undefined;
    let calls = 0;
    const { result } = renderHook(() =>
      useApiQuery(() => {
        calls += 1;
        if (calls === 1) return Promise.resolve('initial-data');
        return new Promise<string>((resolve) => {
          resolveRefresh = resolve;
        });
      }, []),
    );

    await waitFor(() => expect(result.current.data).toBe('initial-data'));
    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.loading).toBe(true));
    expect(result.current.data).toBe('initial-data');
    await act(async () => {
      resolveRefresh('refreshed-data');
    });
    await waitFor(() => expect(result.current.data).toBe('refreshed-data'));
  });
});
