import { useState } from 'react';
import type { ApprovalSummary } from '../api/types';
import { api } from '../api/client';
import { ErrorBanner } from './Common';

export function ApprovalDecisionForm({
  workspaceId,
  approval,
  onDecided,
}: {
  workspaceId: string;
  approval: ApprovalSummary;
  onDecided: () => void;
}) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState<Error | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [idempotencyKey] = useState(() => crypto.randomUUID());

  const submit = async (decision: 'approve' | 'reject') => {
    if (reason.trim().length === 0) {
      setError(new Error('A decision reason is required.'));
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      await api.decideApproval(workspaceId, approval.id, decision, reason.trim(), idempotencyKey);
      onDecided();
    } catch (value) {
      setError(value instanceof Error ? value : new Error('Decision failed.'));
    } finally {
      setBusy(false);
    }
  };

  if (approval.status !== 'pending') {
    return <p className="muted text-sm">This approval is {approval.status}.</p>;
  }
  return (
    <div className="flex flex-col gap-3">
      <ErrorBanner error={error} />
      <label className="label" htmlFor="approval-reason">
        Decision reason
      </label>
      <textarea
        id="approval-reason"
        className="input min-h-24"
        value={reason}
        onChange={(event) => setReason(event.target.value)}
        maxLength={2000}
        placeholder="Explain the human decision. This is recorded permanently."
      />
      <div className="flex flex-wrap gap-2">
        <button className="btn btn-primary" disabled={busy} onClick={() => void submit('approve')}>
          Approve
        </button>
        <button className="btn btn-danger" disabled={busy} onClick={() => void submit('reject')}>
          Reject
        </button>
      </div>
    </div>
  );
}
