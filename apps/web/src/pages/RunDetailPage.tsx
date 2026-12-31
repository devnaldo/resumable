import { useSubmissionKey } from '../hooks/useSubmissionKey';
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import {
  resolveNodeInputs,
  validateRunInput,
  validateWorkflowDefinition,
  type JsonValue,
} from '@resumable/engine/browser';
import { api } from '../api/client';
import type {
  RunSnapshot,
  RunHistory,
  RunSummary,
  TaskSummary,
  WorkflowDefinition,
} from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { useApiQuery } from '../hooks/useApiQuery';
import { useRunStream } from '../hooks/useRunStream';
import { ApprovalDecisionForm } from '../components/ApprovalDecisionForm';
import { BudgetPanel } from '../components/BudgetPanel';
import { DagView } from '../components/DagView';
import {
  EmptyState,
  ErrorBanner,
  JsonBlock,
  Loading,
  PageHeader,
  Panel,
  Time,
} from '../components/Common';
import { ReplayPanel } from '../components/ReplayPanel';
import { StatusBadge } from '../components/StatusBadge';
import { Timeline } from '../components/Timeline';

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled', 'needs_attention']);

function ResolutionPanel({
  workspaceId,
  runId,
  tasks,
  onResolved,
}: {
  workspaceId: string;
  runId: string;
  tasks: TaskSummary[];
  onResolved: () => void;
}) {
  const [action, setAction] = useState<
    'terminate' | 'confirm_failure' | 'attest_task_outcome' | 'resume_safe'
  >('terminate');
  const [taskId, setTaskId] = useState('');
  const [outcome, setOutcome] = useState<'succeeded' | 'failed'>('succeeded');
  const keyFor = useSubmissionKey();
  const [outputs, setOutputs] = useState('{}');
  const [reason, setReason] = useState('');
  const [evidence, setEvidence] = useState('{}');
  const [error, setError] = useState<Error | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const unknownTasks = tasks.filter((task) => task.status === 'unknown_outcome');

  const submit = async () => {
    setError(undefined);
    if (!reason.trim()) {
      setError(new Error('An operator reason is required.'));
      return;
    }
    setBusy(true);
    try {
      const payload = {
        action,
        ...(action === 'attest_task_outcome' ? { taskId, outcome } : {}),
        ...(action === 'attest_task_outcome' && outcome === 'succeeded'
          ? { outputs: JSON.parse(outputs) }
          : {}),
        reason: reason.trim(),
        ...(evidence.trim() ? { evidence: JSON.parse(evidence) } : {}),
      };
      await api.resolveRun(workspaceId, runId, {
        ...payload,
        idempotencyKey: keyFor(workspaceId, runId, payload),
      });
      onResolved();
    } catch (value) {
      setError(value instanceof Error ? value : new Error('Operator resolution failed.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel
      title="Restricted operator resolution"
      description="Only workspace owners can record an attested outcome or terminate an unresolved run. Unknown attempts are never overwritten."
    >
      <ErrorBanner error={error} />
      <div className="grid gap-3 md:grid-cols-2">
        <div>
          <label className="label" htmlFor="resolution-action">
            Action
          </label>
          <select
            id="resolution-action"
            className="input"
            value={action}
            onChange={(event) => setAction(event.target.value as typeof action)}
          >
            <option value="terminate">Terminate unresolved run</option>
            <option value="confirm_failure">Confirm failure</option>
            <option value="attest_task_outcome">Attest task outcome</option>
            <option value="resume_safe">Resume safe pure/idempotent tasks</option>
          </select>
        </div>
        {action === 'attest_task_outcome' ? (
          <div>
            <label className="label" htmlFor="resolution-task">
              Unknown task
            </label>
            <select
              id="resolution-task"
              className="input"
              value={taskId}
              onChange={(event) => setTaskId(event.target.value)}
            >
              <option value="">Select task</option>
              {unknownTasks.map((task) => (
                <option key={task.id} value={task.id}>
                  {task.nodeId} ({task.effectSafety})
                </option>
              ))}
            </select>
          </div>
        ) : null}
        {action === 'attest_task_outcome' ? (
          <>
            <div>
              <label className="label" htmlFor="resolution-outcome">
                Attested outcome
              </label>
              <select
                id="resolution-outcome"
                className="input"
                value={outcome}
                onChange={(event) => setOutcome(event.target.value as 'succeeded' | 'failed')}
              >
                <option value="succeeded">Succeeded</option>
                <option value="failed">Failed</option>
              </select>
            </div>
            {outcome === 'succeeded' ? (
              <div>
                <label className="label" htmlFor="resolution-outputs">
                  Attested outputs JSON
                </label>
                <textarea
                  id="resolution-outputs"
                  className="input mono min-h-20"
                  value={outputs}
                  onChange={(event) => setOutputs(event.target.value)}
                />
              </div>
            ) : null}
          </>
        ) : null}
      </div>
      <div className="mt-3 grid gap-3">
        <div>
          <label className="label" htmlFor="resolution-reason">
            Reason
          </label>
          <textarea
            id="resolution-reason"
            className="input min-h-20"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            maxLength={2000}
          />
        </div>
        <div>
          <label className="label" htmlFor="resolution-evidence">
            Evidence JSON (optional, recorded verbatim)
          </label>
          <textarea
            id="resolution-evidence"
            className="input mono min-h-20"
            value={evidence}
            onChange={(event) => setEvidence(event.target.value)}
          />
        </div>
        <button className="btn btn-danger w-fit" disabled={busy} onClick={() => void submit()}>
          {busy ? 'Recording…' : 'Record resolution'}
        </button>
      </div>
    </Panel>
  );
}

function inspectInputs(
  definition: WorkflowDefinition,
  run: RunSummary,
  tasks: TaskSummary[],
  nodeId: string,
) {
  const workflow = validateWorkflowDefinition(definition);
  if (!workflow.valid) return undefined;
  const node = workflow.definition.nodes.find(({ id }) => id === nodeId);
  if (!node) return undefined;
  const input = validateRunInput(workflow.definition, run.input);
  if (!input.valid) return undefined;
  const upstream = new Map(
    tasks.flatMap(({ nodeId, outputs, status }) =>
      status === 'succeeded' && outputs && typeof outputs === 'object' && !Array.isArray(outputs)
        ? [[nodeId, outputs as Record<string, JsonValue>]]
        : [],
    ),
  );
  const resolved = resolveNodeInputs(node, input.input, upstream);
  return resolved.valid ? resolved.inputs : undefined;
}

function TaskInspection({
  workspaceId,
  run,
  task,
  tasks,
  definition,
  history,
}: {
  workspaceId: string;
  run: RunSummary;
  task: TaskSummary;
  tasks: TaskSummary[];
  definition: WorkflowDefinition;
  history: RunHistory | undefined;
}) {
  const detail = useApiQuery(
    () => api.task(workspaceId, run.id, task.id),
    [workspaceId, run.id, task.id, task.status, task.attemptCount],
  );
  const inputs = inspectInputs(definition, run, tasks, task.nodeId);
  const executions = new Set(
    history?.agentExecutions.filter((item) => item['taskId'] === task.id).map((item) => item['id']),
  );
  const modelCalls = history?.modelCalls.filter((item) => item['taskId'] === task.id) ?? [];
  const toolCalls =
    history?.toolCalls.filter((item) => executions.has(item['agentExecutionId'])) ?? [];
  return (
    <Panel
      title={`Node inspection · ${task.nodeId}`}
      actions={<StatusBadge status={task.status} />}
    >
      <div className="grid min-w-0 gap-2">
        <ErrorBanner error={detail.error} />
        {inputs === undefined ? (
          <p className="muted text-sm">
            Node inputs cannot yet be reconstructed from persisted outputs.
          </p>
        ) : (
          <JsonBlock value={inputs} label="Reconstructed node inputs" sensitive />
        )}
        <JsonBlock value={task.outputs} label="Node output" sensitive />
        {task.error != null && <JsonBlock value={task.error} label="Node error" sensitive />}
        {detail.data?.id === task.id ? (
          <JsonBlock value={detail.data.attempts} label="Attempts" sensitive />
        ) : (
          detail.loading && <Loading label="Loading attempts…" />
        )}
        {history && (
          <>
            <JsonBlock value={modelCalls} label="Recorded model calls" sensitive />
            <JsonBlock value={toolCalls} label="Recorded agent tool calls" sensitive />
            {history.bounded.truncated && (
              <p className="muted text-sm">Recorded history is bounded or redacted.</p>
            )}
          </>
        )}
      </div>
    </Panel>
  );
}

export function RunDetailPage() {
  const { workspaceId = '', runId = '' } = useParams();
  const { workspaces } = useAuth();
  const role = workspaces.find((workspace) => workspace.id === workspaceId)?.role;
  const [snapshotState, setSnapshotState] = useState<RunSnapshot | undefined>(undefined);
  const snapshot =
    snapshotState?.run.workspaceId === workspaceId && snapshotState.run.id === runId
      ? snapshotState
      : undefined;
  const [eventCount, setEventCount] = useState(0);
  const [selection, setSelection] = useState<{ runId: string; nodeId: string }>();
  const runQuery = useApiQuery(() => api.run(workspaceId, runId), [workspaceId, runId]);
  const tasksQuery = useApiQuery(() => api.tasks(workspaceId, runId), [workspaceId, runId]);
  const budgetQuery = useApiQuery(() => api.budget(workspaceId, runId), [workspaceId, runId]);
  const historyQuery = useApiQuery(
    () => api.history(workspaceId, runId, 100),
    [workspaceId, runId],
  );
  const run = snapshot?.run ?? (runQuery.data?.id === runId ? runQuery.data : undefined);
  const tasks =
    snapshot?.tasks ??
    (tasksQuery.data?.every((task) => task.runId === runId) ? tasksQuery.data : []);
  const selected =
    selection?.runId === runId ? tasks.find((task) => task.nodeId === selection.nodeId) : undefined;
  const selectNode = (nodeId: string) => setSelection({ runId, nodeId });
  const budget =
    snapshot?.budget ?? (budgetQuery.data?.runId === runId ? budgetQuery.data : undefined);
  const history = historyQuery.data?.run.id === runId ? historyQuery.data : undefined;
  const pendingApproval = (snapshot?.approvals ?? []).find((entry) => entry.status === 'pending');
  const terminal = run ? TERMINAL.has(run.status) : false;
  const version = useApiQuery(
    () =>
      run
        ? api.version(workspaceId, run.workflowId, run.workflowVersion)
        : Promise.resolve(undefined),
    [workspaceId, run?.workflowId, run?.workflowVersion],
  );
  const versionDetail = version.data;
  const definition =
    versionDetail &&
    versionDetail.workflowId === run?.workflowId &&
    versionDetail.version === run?.workflowVersion
      ? versionDetail
      : undefined;

  useRunStream({
    workspaceId,
    runId,
    enabled: Boolean(run) && !terminal,
    onSnapshot: (value) => setSnapshotState(value),
    onEvent: () => setEventCount((count) => count + 1),
    onAuthorizationRevoked: () => runQuery.refresh(),
  });

  useEffect(() => {
    if (eventCount === 0) return;
    const timer = setTimeout(() => historyQuery.refresh(), 500);
    return () => clearTimeout(timer);
  }, [eventCount]);

  const refresh = () => {
    setSnapshotState(undefined);
    runQuery.refresh();
    tasksQuery.refresh();
    budgetQuery.refresh();
    historyQuery.refresh();
  };

  if (runQuery.loading && !run) return <Loading label="Loading execution…" />;
  return (
    <>
      <PageHeader
        title="Execution detail"
        description={run ? `Run ${run.id}` : 'Run not found'}
        actions={
          run ? (
            <>
              <StatusBadge status={run.status} />
              {!terminal ? (
                <button
                  className="btn"
                  onClick={() => void api.cancelRun(workspaceId, runId).then(refresh)}
                >
                  Cancel run
                </button>
              ) : null}
              <Link className="btn" to={`/w/${workspaceId}/workflows/${run.workflowId}`}>
                Workflow
              </Link>
            </>
          ) : undefined
        }
      />
      <ErrorBanner error={runQuery.error ?? version.error ?? historyQuery.error} />
      {run ? (
        <div className="flex flex-col gap-5">
          <div className="grid gap-3 md:grid-cols-4">
            <div className="panel p-3">
              <div className="muted text-[10px] uppercase">Status</div>
              <StatusBadge status={run.status} />
            </div>
            <div className="panel p-3">
              <div className="muted text-[10px] uppercase">Version</div>
              <div className="mono mt-1 text-sm">v{run.workflowVersion}</div>
            </div>
            <div className="panel p-3">
              <div className="muted text-[10px] uppercase">Started</div>
              <Time value={run.startedAt} />
            </div>
            <div className="panel p-3">
              <div className="muted text-[10px] uppercase">Finished</div>
              <Time value={run.finishedAt} />
            </div>
          </div>
          {pendingApproval ? (
            <Panel
              title="Approval required"
              description={
                pendingApproval.instructions ??
                pendingApproval.reason ??
                'A human decision is required.'
              }
            >
              <div className="grid gap-4 lg:grid-cols-2">
                <div>
                  <div className="muted text-xs">Request context</div>
                  <JsonBlock value={pendingApproval.context} label="Approval context" sensitive />
                  <div className="mt-2">
                    <Link className="btn" to={`/w/${workspaceId}/approvals`}>
                      Open approval inbox
                    </Link>
                  </div>
                </div>
                <ApprovalDecisionForm
                  key={pendingApproval.id}
                  workspaceId={workspaceId}
                  approval={pendingApproval}
                  onDecided={refresh}
                />
              </div>
            </Panel>
          ) : null}
          {definition ? (
            <Panel
              title="Live DAG"
              description="Current task states are streamed from durable PostgreSQL execution events."
            >
              <DagView
                definition={definition.definition}
                layout={definition.layout}
                tasks={tasks}
                selectedId={selected?.nodeId}
                onSelect={selectNode}
              />
            </Panel>
          ) : null}
          {selected && definition && (
            <TaskInspection
              key={selected.id}
              workspaceId={workspaceId}
              run={run}
              task={selected}
              tasks={tasks}
              definition={definition.definition}
              history={history}
            />
          )}
          {budget ? <BudgetPanel budget={budget} /> : null}
          <div className="grid gap-5 xl:grid-cols-[1.2fr_1fr]">
            <Panel
              title="Tasks"
              description="Attempts, retry-wait, approval pauses, and unknown outcomes."
            >
              {tasks.length === 0 ? (
                <EmptyState
                  title="No tasks"
                  description="The run has not materialized tasks yet."
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Node</th>
                        <th>Type</th>
                        <th>Status</th>
                        <th>Attempts</th>
                        <th>Effect</th>
                      </tr>
                    </thead>
                    <tbody>
                      {tasks.map((task) => (
                        <tr key={task.id}>
                          <td className="mono text-xs">
                            <button
                              type="button"
                              className="btn"
                              onClick={() => selectNode(task.nodeId)}
                            >
                              {task.nodeId}
                            </button>
                          </td>
                          <td>{task.nodeType}</td>
                          <td>
                            <StatusBadge status={task.status} />
                          </td>
                          <td className="mono">
                            {task.attemptCount}/
                            {task.maxAttempts + (task.operatorAttemptAllowance ?? 0)}
                          </td>
                          <td className="mono text-xs">{task.effectSafety}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {run.status === 'needs_attention' && role === 'owner' ? (
                <div className="mt-4">
                  <ResolutionPanel
                    key={`${workspaceId}:${runId}`}
                    workspaceId={workspaceId}
                    runId={runId}
                    tasks={tasks}
                    onResolved={refresh}
                  />
                </div>
              ) : null}
            </Panel>
            <Panel
              title="Run input / output"
              description="Task outputs and model content may be sensitive."
            >
              <JsonBlock value={run.input} label="Input" sensitive defaultOpen />
              <div className="mt-2">
                <JsonBlock value={run.output} label="Output" sensitive />
              </div>
              {run.error ? (
                <div className="mt-2">
                  <JsonBlock value={run.error} label="Error" sensitive />
                </div>
              ) : null}
            </Panel>
          </div>
          <Panel
            title="Flight recorder"
            description="Chronological model calls, tool calls, checkpoints, events, and state transitions."
            actions={
              <button className="btn" onClick={() => historyQuery.refresh()}>
                Refresh
              </button>
            }
          >
            {history ? (
              <Timeline history={history} />
            ) : (
              <Loading label="Loading recorded history…" />
            )}
          </Panel>
          <ReplayPanel workspaceId={workspaceId} runId={runId} terminal={terminal} />
        </div>
      ) : (
        <EmptyState
          title="Run unavailable"
          description="The run does not exist in this workspace."
        />
      )}
    </>
  );
}
