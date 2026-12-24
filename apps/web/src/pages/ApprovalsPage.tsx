import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { api } from '../api/client';
import type { ApprovalSummary } from '../api/types';
import { useApiQuery } from '../hooks/useApiQuery';
import { ApprovalDecisionForm } from '../components/ApprovalDecisionForm';
import { EmptyState, ErrorBanner, JsonBlock, PageHeader, Panel, Time } from '../components/Common';
import { StatusBadge } from '../components/StatusBadge';

export function ApprovalsPage() {
  const { workspaceId = '' } = useParams();
  const [status, setStatus] = useState('pending');
  const [selectedState, setSelectedState] = useState<ApprovalSummary | undefined>(undefined);
  const selected = selectedState?.workspaceId === workspaceId ? selectedState : undefined;
  const approvals = useApiQuery(
    () => api.approvals(workspaceId, status, 100, 0),
    [workspaceId, status],
  );

  const inspect = async (approval: ApprovalSummary) => {
    const detail = await api.approval(workspaceId, approval.id);
    setSelectedState(detail);
  };

  return (
    <>
      <PageHeader
        title="Human approval inbox"
        description="Approvals are durable requests. A waiting workflow does not hold a worker slot, lease, or database transaction."
        actions={
          <select
            className="input max-w-44"
            value={status}
            onChange={(event) => {
              setStatus(event.target.value);
              setSelectedState(undefined);
            }}
            aria-label="Approval status"
          >
            <option value="pending">Pending</option>
            <option value="approved">Approved</option>
            <option value="rejected">Rejected</option>
            <option value="expired">Expired</option>
            <option value="cancelled">Cancelled</option>
          </select>
        }
      />
      <ErrorBanner error={approvals.error} />
      <div className="grid gap-5 xl:grid-cols-[1fr_1.2fr]">
        <Panel>
          {approvals.data?.length === 0 ? (
            <EmptyState
              title="No approvals"
              description={`There are no ${status} approvals in this workspace.`}
            />
          ) : approvals.data?.length ? (
            <div className="flex flex-col gap-2">
              {approvals.data.map((approval) => (
                <button
                  key={approval.id}
                  data-testid="approval-row"
                  className="panel-2 p-3 text-left hover:border-[var(--accent)]"
                  onClick={() => void inspect(approval)}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="mono text-xs">{approval.id.slice(0, 8)}</span>
                    <StatusBadge status={approval.status} />
                  </div>
                  <div className="mt-2 text-sm font-semibold">
                    {approval.reason ?? approval.instructions ?? 'Approval request'}
                  </div>
                  <div className="faint mt-1 text-xs">
                    run {approval.runId.slice(0, 8)} · <Time value={approval.createdAt} />
                  </div>
                </button>
              ))}
            </div>
          ) : null}
        </Panel>
        <Panel title="Approval detail" description="Request context is treated as sensitive data.">
          {selected ? (
            <div className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="mono text-xs">{selected.id}</div>
                <StatusBadge status={selected.status} />
              </div>
              <div className="muted text-sm">
                {selected.instructions ?? selected.reason ?? 'No instructions recorded.'}
              </div>
              <div className="text-xs">
                Run{' '}
                <Link className="accent mono" to={`/w/${workspaceId}/runs/${selected.runId}`}>
                  {selected.runId}
                </Link>
              </div>
              <JsonBlock value={selected.context} label="Request context" sensitive defaultOpen />
              <JsonBlock value={selected.events ?? []} label="Append-only approval history" />
              {selected.status === 'pending' ? (
                <ApprovalDecisionForm
                  key={selected.id}
                  workspaceId={workspaceId}
                  approval={selected}
                  onDecided={() => {
                    approvals.refresh();
                    void api
                      .approval(workspaceId, selected.id)
                      .then(setSelectedState)
                      .catch(() => setSelectedState(undefined));
                  }}
                />
              ) : (
                <div className="muted text-sm">
                  Decided by {selected.decidedBy ?? '—'} at <Time value={selected.decidedAt} />.{' '}
                  {selected.decisionReason ?? ''}
                </div>
              )}
            </div>
          ) : (
            <p className="muted text-sm">Select an approval to inspect its context and decide.</p>
          )}
        </Panel>
      </div>
    </>
  );
}
