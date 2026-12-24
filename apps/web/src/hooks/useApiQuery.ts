import { useCallback, useEffect, useRef, useState } from 'react';

export interface ApiQueryState<T> {
  data: T | undefined;
  error: Error | undefined;
  loading: boolean;
  refresh: () => void;
  setData: (value: T | undefined) => void;
}

export function useApiQuery<T>(
  loader: (signal: AbortSignal) => Promise<T>,
  deps: unknown[],
): ApiQueryState<T> {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<Error | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const previousDeps = useRef<unknown[] | undefined>(undefined);
  useEffect(() => {
    const dependencyChanged =
      previousDeps.current === undefined ||
      previousDeps.current.length !== deps.length ||
      deps.some((value, index) => !Object.is(value, previousDeps.current?.[index]));
    previousDeps.current = [...deps];
    const controller = new AbortController();
    setLoading(true);
    setError(undefined);
    // Do not display records from a previous workspace/route while the new
    // authoritative request is in flight. A manual refresh keeps current data.
    if (dependencyChanged) setData(undefined);
    loader(controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setData(value);
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          setError(reason instanceof Error ? reason : new Error('Request failed.'));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [...deps, revision]);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  return { data, error, loading, refresh, setData };
}
