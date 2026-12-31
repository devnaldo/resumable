import { useRef } from 'react';

// One key per unchanged intent for the lifetime of this form.
export function useSubmissionKey() {
  const last = useRef<{ body: string; key: string } | undefined>(undefined);
  return (...parts: unknown[]) => {
    const body = JSON.stringify(parts);
    if (last.current?.body !== body) last.current = { body, key: crypto.randomUUID() };
    return last.current.key;
  };
}
