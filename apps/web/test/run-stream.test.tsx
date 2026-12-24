import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useRunStream } from '../src/hooks/useRunStream';

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  readonly listeners = new Map<string, Array<(event: Event) => void>>();
  readonly url: string;
  closed = false;

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: (event: Event) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  close(): void {
    this.closed = true;
  }

  emit(type: string, event: Event): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

describe('useRunStream', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    FakeEventSource.instances = [];
  });

  it('deduplicates replayed execution ids and scopes revocation events', () => {
    vi.stubGlobal('EventSource', FakeEventSource);
    const onEvent = vi.fn();
    const onAuthorizationRevoked = vi.fn();
    const authorizationRevoked = vi.fn();
    const unauthorized = vi.fn();
    window.addEventListener('resumable:authorization-revoked', authorizationRevoked);
    window.addEventListener('resumable:unauthorized', unauthorized);

    const { unmount } = renderHook(() =>
      useRunStream({
        workspaceId: 'workspace',
        runId: 'run',
        enabled: true,
        onSnapshot: vi.fn(),
        onEvent,
        onAuthorizationRevoked,
      }),
    );
    const source = FakeEventSource.instances.at(-1)!;
    const execution = new MessageEvent('execution', {
      data: JSON.stringify({ id: '7', type: 'task_succeeded', payload: {} }),
      lastEventId: '7',
    });
    act(() => {
      source.emit('execution', execution);
      source.emit('execution', execution);
    });
    expect(onEvent).toHaveBeenCalledTimes(1);

    act(() => {
      source.emit(
        'error',
        new MessageEvent('error', {
          data: JSON.stringify({ code: 'authorization_revoked' }),
        }),
      );
    });
    expect(source.closed).toBe(true);
    expect(onAuthorizationRevoked).toHaveBeenCalledTimes(1);
    expect(authorizationRevoked).toHaveBeenCalledTimes(1);
    expect(unauthorized).not.toHaveBeenCalled();

    unmount();
    window.removeEventListener('resumable:authorization-revoked', authorizationRevoked);
    window.removeEventListener('resumable:unauthorized', unauthorized);
  });

  it('emits the global unauthorized event when authentication is revoked', () => {
    vi.stubGlobal('EventSource', FakeEventSource);
    const unauthorized = vi.fn();
    window.addEventListener('resumable:unauthorized', unauthorized);

    const { unmount } = renderHook(() =>
      useRunStream({
        workspaceId: 'workspace',
        runId: 'run',
        enabled: true,
        onSnapshot: vi.fn(),
      }),
    );
    const source = FakeEventSource.instances.at(-1)!;
    act(() => {
      source.emit(
        'error',
        new MessageEvent('error', {
          data: JSON.stringify({ code: 'authentication_revoked' }),
        }),
      );
    });
    expect(unauthorized).toHaveBeenCalledTimes(1);

    unmount();
    window.removeEventListener('resumable:unauthorized', unauthorized);
  });
});
