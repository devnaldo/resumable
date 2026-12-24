import { useEffect, useRef } from 'react';
import type { ApprovalSummary, BudgetSummary, RunSummary, TaskSummary } from '../api/types';

export interface StreamSnapshot {
  run: RunSummary;
  tasks: TaskSummary[];
  budget: BudgetSummary;
  approvals: ApprovalSummary[];
  lastEventId: string;
  generatedAt: string;
}

export interface StreamExecutionEvent {
  id: string;
  type: string;
  payload: unknown;
  taskId: string | null;
  attemptId: string | null;
  createdAt: string;
}

export function useRunStream(options: {
  workspaceId: string;
  runId: string;
  enabled: boolean;
  onSnapshot: (snapshot: StreamSnapshot) => void;
  onEvent?: (event: StreamExecutionEvent) => void;
  onAuthorizationRevoked?: () => void;
}) {
  const handlers = useRef(options);
  handlers.current = options;

  useEffect(() => {
    if (!options.enabled) return;
    let source: EventSource | undefined;
    let closed = false;
    const seen = new Set<string>();

    const connect = () => {
      if (closed) return;
      source = new EventSource(
        `/api/v1/workspaces/${options.workspaceId}/runs/${options.runId}/stream`,
        { withCredentials: true },
      );
      source.addEventListener('snapshot', (event) => {
        try {
          const snapshot = JSON.parse((event as MessageEvent<string>).data) as StreamSnapshot;
          handlers.current.onSnapshot(snapshot);
        } catch {
          // Ignore malformed snapshots; the next durable event recovers.
        }
      });
      source.addEventListener('execution', (event) => {
        const message = event as MessageEvent<string>;
        if (seen.has(message.lastEventId)) return;
        seen.add(message.lastEventId);
        if (seen.size > 2_048) {
          const oldest = seen.values().next().value;
          if (oldest !== undefined) seen.delete(oldest);
        }
        try {
          handlers.current.onEvent?.(JSON.parse(message.data) as StreamExecutionEvent);
        } catch {
          // Ignore malformed event payloads.
        }
      });
      source.addEventListener('error', (event) => {
        if (event instanceof MessageEvent && event.data) {
          try {
            const payload = JSON.parse(event.data) as { code?: string };
            if (
              payload.code === 'authorization_revoked' ||
              payload.code === 'authentication_revoked'
            ) {
              closed = true;
              source?.close();
              handlers.current.onAuthorizationRevoked?.();
              window.dispatchEvent(
                new CustomEvent(
                  payload.code === 'authentication_revoked'
                    ? 'resumable:unauthorized'
                    : 'resumable:authorization-revoked',
                ),
              );
            }
          } catch {
            // EventSource transport errors are handled by its reconnect loop.
          }
        }
      });
    };

    connect();
    return () => {
      closed = true;
      source?.close();
    };
  }, [options.workspaceId, options.runId, options.enabled]);
}
