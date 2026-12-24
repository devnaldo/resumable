import { useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import type { ReplaySummary } from '../api/types';
import { EmptyState, ErrorBanner, JsonBlock, Panel } from './Common';
import { StatusBadge } from './StatusBadge';

export function ReplayPanel({
  workspaceId,
  runId,
  terminal,
}: {
  workspaceId: string;
  runId: string;
  terminal: boolean;
}) {
  const [replays, setReplays] = useState<ReplaySummary[]>([]);
  const [selected, setSelected] = useState<ReplaySummary | undefined>(undefined);
  const [error, setError] = useState<Error | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const routeKey = `${workspaceId}:${runId}`;
  const routeKeyRef = useRef(routeKey);
  routeKeyRef.current = routeKey;

  const load = async () => {
    const requested = routeKey;
    try {
      const values = await api.replays(workspaceId, runId);
      if (routeKeyRef.current === requested) setReplays(values);
    } catch (reason) {
      if (routeKeyRef.current === requested) {
        setError(reason instanceof Error ? reason : new Error('Replays could not be loaded.'));
      }
    }
  };
  useEffect(() => {
    let cancelled = false;
    setReplays([]);
    setSelected(undefined);
    setError(undefined);
    void api.replays(workspaceId, runId).then(
      (values) => {
        if (!cancelled) setReplays(values);
      },
      (reason: unknown) => {
        if (!cancelled) {
          setError(reason instanceof Error ? reason : new Error('Replays could not be loaded.'));
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [workspaceId, runId]);

  const create = async () => {
    const requested = routeKey;
    setBusy(true);
    setError(undefined);
    try {
      const replay = await api.createReplay(workspaceId, runId);
      await load();
      const detail = await api.replay(workspaceId, replay.id);
      if (routeKeyRef.current === requested) setSelected(detail);
    } catch (reason) {
      if (routeKeyRef.current === requested) {
        setError(reason instanceof Error ? reason : new Error('Replay could not be created.'));
      }
    } finally {
      if (routeKeyRef.current === requested) setBusy(false);
    }
  };

  const inspect = async (replayId: string) => {
    const requested = routeKey;
    setError(undefined);
    try {
      const detail = await api.replay(workspaceId, replayId);
      if (routeKeyRef.current === requested) setSelected(detail);
    } catch (reason) {
      if (routeKeyRef.current === requested) {
        setError(reason instanceof Error ? reason : new Error('Replay could not be loaded.'));
      }
    }
  };

  return (
    <Panel
      title="Recorded-output replay"
      description="Reconstruction from recorded model/tool outputs. No provider requests or external effects are issued."
      actions={
        <button className="btn" onClick={() => void create()} disabled={!terminal || busy}>
          {busy ? 'Creating…' : 'Create replay'}
        </button>
      }
    >
      <ErrorBanner error={error} />
      {!terminal ? (
        <p className="muted text-sm">
          A replay is available after the run reaches a terminal state.
        </p>
      ) : replays.length === 0 ? (
        <EmptyState
          title="No replays"
          description="Create a recorded-output replay to inspect the source evidence."
        />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[1fr_1.2fr]">
          <div className="flex flex-col gap-2">
            {replays.map((replay) => (
              <button
                key={replay.id}
                className="panel-2 p-3 text-left"
                onClick={() => void inspect(replay.id)}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="mono text-xs">{replay.id.slice(0, 8)}</span>
                  <StatusBadge status={replay.status} />
                </div>
                <div className="faint mono mt-2 text-[11px]">
                  digest {replay.digest.slice(0, 16)}…
                </div>
              </button>
            ))}
          </div>
          <div className="panel-2 p-3">
            {selected ? (
              <>
                <div className="flex items-center justify-between">
                  <div className="text-sm font-semibold">Replay {selected.id.slice(0, 8)}</div>
                  <StatusBadge status={selected.status} />
                </div>
                <div className="muted mt-2 text-xs">
                  Source run <span className="mono">{selected.sourceRunId}</span>
                </div>
                {selected.divergence ? (
                  <JsonBlock value={selected.divergence} label="Missing / divergence" defaultOpen />
                ) : null}
                {selected.transcript ? (
                  <JsonBlock value={selected.transcript} label="Recorded transcript" sensitive />
                ) : null}
              </>
            ) : (
              <p className="muted text-sm">Select a replay to inspect its recorded transcript.</p>
            )}
          </div>
        </div>
      )}
    </Panel>
  );
}
