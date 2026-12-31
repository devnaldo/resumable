import { useSubmissionKey } from '../hooks/useSubmissionKey';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, checkRunConnections } from '../api/client';
import type { WorkflowDefinition } from '../api/types';
import { useApiQuery } from '../hooks/useApiQuery';
import { DagView } from '../components/DagView';
import { EmptyState, ErrorBanner, JsonBlock, PageHeader, Panel } from '../components/Common';
import { APPROVAL_WORKFLOW, PR_RISK_WORKFLOW, SIMPLE_WORKFLOW } from '../lib/examples';

const TEMPLATES = [
  ['Simple transform', SIMPLE_WORKFLOW],
  ['Approval workflow', APPROVAL_WORKFLOW],
  ['GitHub PR risk', PR_RISK_WORKFLOW],
] as const;

export function WorkflowDetailPage() {
  const { workspaceId = '', workflowId = '' } = useParams();
  const navigate = useNavigate();
  const workflow = useApiQuery(
    () => api.workflow(workspaceId, workflowId),
    [workspaceId, workflowId],
  );
  const versions = useApiQuery(
    () => api.versions(workspaceId, workflowId),
    [workspaceId, workflowId],
  );
  const [selectedVersion, setSelectedVersion] = useState<number | undefined>(undefined);
  const versionDetail = useApiQuery(
    () =>
      selectedVersion === undefined
        ? Promise.resolve(undefined)
        : api.version(workspaceId, workflowId, selectedVersion),
    [workspaceId, workflowId, selectedVersion],
  );
  const [definitionText, setDefinitionText] = useState(() =>
    JSON.stringify(SIMPLE_WORKFLOW, null, 2),
  );
  const [publishError, setPublishError] = useState<Error | undefined>(undefined);
  const [publishBusy, setPublishBusy] = useState(false);
  const [runInput, setRunInput] = useState('{}');
  const [runError, setRunError] = useState<Error | undefined>(undefined);
  const [runBusy, setRunBusy] = useState(false);
  const [tokenLimit, setTokenLimit] = useState('');
  const [costLimit, setCostLimit] = useState('');

  useEffect(() => {
    setSelectedVersion(undefined);
    setPublishError(undefined);
    setRunError(undefined);
  }, [workspaceId, workflowId]);

  useEffect(() => {
    if (versions.data && versions.data.length > 0 && selectedVersion === undefined) {
      setSelectedVersion(versions.data[0]!.version);
    }
  }, [versions.data, selectedVersion]);

  const definition = versionDetail.data?.definition as WorkflowDefinition | undefined;
  const definitionSummary = useMemo(
    () => (definition ? `${definition.nodes.length} nodes` : 'No version selected'),
    [definition],
  );

  const publish = async () => {
    setPublishError(undefined);
    let parsed: WorkflowDefinition;
    try {
      parsed = JSON.parse(definitionText) as WorkflowDefinition;
    } catch {
      setPublishError(new Error('Definition must be valid JSON.'));
      return;
    }
    setPublishBusy(true);
    try {
      const result = await api.createVersion(workspaceId, workflowId, parsed);
      versions.refresh();
      setSelectedVersion(result.version.version);
    } catch (reason) {
      setPublishError(reason instanceof Error ? reason : new Error('Version publication failed.'));
    } finally {
      setPublishBusy(false);
    }
  };

  const keyFor = useSubmissionKey();
  const startRun = async () => {
    setRunError(undefined);
    let input: unknown;
    try {
      input = JSON.parse(runInput);
    } catch {
      setRunError(new Error('Run input must be valid JSON.'));
      return;
    }
    const budget: { tokenLimit?: number; costLimitMicros?: number } = {};
    if (tokenLimit.trim()) budget.tokenLimit = Number(tokenLimit);
    if (costLimit.trim()) budget.costLimitMicros = Number(costLimit);
    if (Object.values(budget).some((value) => !Number.isSafeInteger(value) || value < 0)) {
      setRunError(new Error('Budget values must be non-negative integers.'));
      return;
    }
    setRunBusy(true);
    try {
      if (selectedVersion === undefined || !versionDetail.data)
        throw new Error('Wait for the selected version to load before starting a run.');
      await checkRunConnections(workspaceId, versionDetail.data.definition);
      const result = await api.startRun(
        workspaceId,
        workflowId,
        input,
        Object.keys(budget).length > 0 ? budget : undefined,
        {
          version: selectedVersion,
          idempotencyKey: keyFor(workspaceId, workflowId, selectedVersion, input, budget),
        },
      );
      navigate(`/w/${workspaceId}/runs/${result.run.id}`);
    } catch (reason) {
      setRunError(reason instanceof Error ? reason : new Error('Run creation failed.'));
    } finally {
      setRunBusy(false);
    }
  };

  return (
    <>
      <PageHeader
        title={workflow.data?.name ?? 'Workflow'}
        description={workflow.data?.description ?? 'Immutable workflow versions and validated DAG.'}
        actions={
          <div className="flex gap-2">
            <Link className="btn btn-primary" to={`edit`}>
              Open visual editor
            </Link>
            <Link className="btn" to={`/w/${workspaceId}/runs`}>
              Run history
            </Link>
          </div>
        }
      />
      <ErrorBanner error={workflow.error ?? versions.error ?? versionDetail.error} />
      <div className="grid gap-5 xl:grid-cols-[1.35fr_1fr]">
        <div className="flex flex-col gap-5">
          <Panel title="Read-only DAG" description={definitionSummary}>
            {definition ? (
              <DagView definition={definition} layout={versionDetail.data?.layout} />
            ) : (
              <p className="muted text-sm">Publish a version to visualize the DAG.</p>
            )}
          </Panel>
          <Panel title="Versions">
            {versions.data?.length ? (
              <div className="flex flex-wrap gap-2">
                {versions.data.map((version) => (
                  <button
                    key={version.id}
                    className={`btn ${selectedVersion === version.version ? 'btn-primary' : ''}`}
                    onClick={() => setSelectedVersion(version.version)}
                  >
                    v{version.version}
                  </button>
                ))}
              </div>
            ) : (
              <p className="muted text-sm">No versions published.</p>
            )}
            {versionDetail.data ? (
              <div className="mt-3">
                <Link className="btn mb-2" to={`edit?version=${versionDetail.data.version}`}>
                  Edit from version {versionDetail.data.version}
                </Link>
                <JsonBlock value={versionDetail.data.definition} label="Definition JSON" />
              </div>
            ) : null}
          </Panel>
        </div>
        <div className="flex flex-col gap-5">
          <Panel
            title="Start a run"
            description="Optional budgets are enforced atomically before model/tool calls."
          >
            <ErrorBanner error={runError} />
            <div className="flex flex-col gap-3">
              <div>
                <label className="label" htmlFor="run-input">
                  Input JSON
                </label>
                <textarea
                  id="run-input"
                  className="input mono min-h-32"
                  value={runInput}
                  onChange={(event) => setRunInput(event.target.value)}
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="label" htmlFor="token-limit">
                    Token limit
                  </label>
                  <input
                    id="token-limit"
                    className="input"
                    inputMode="numeric"
                    value={tokenLimit}
                    onChange={(event) => setTokenLimit(event.target.value)}
                    placeholder="unlimited"
                  />
                </div>
                <div>
                  <label className="label" htmlFor="cost-limit">
                    Cost limit (micros)
                  </label>
                  <input
                    id="cost-limit"
                    className="input"
                    inputMode="numeric"
                    value={costLimit}
                    onChange={(event) => setCostLimit(event.target.value)}
                    placeholder="unlimited"
                  />
                </div>
              </div>
              <button
                className="btn btn-primary"
                disabled={runBusy || !selectedVersion}
                onClick={() => void startRun()}
              >
                {runBusy ? 'Starting…' : 'Start run'}
              </button>
            </div>
          </Panel>
          <Panel
            title="Publish a version"
            description="Definitions are validated and immutable once published."
          >
            <ErrorBanner error={publishError} />
            <div className="mb-3 flex flex-wrap gap-2">
              {TEMPLATES.map(([label, definitionTemplate]) => (
                <button
                  key={label}
                  className="btn"
                  onClick={() => setDefinitionText(JSON.stringify(definitionTemplate, null, 2))}
                >
                  {label}
                </button>
              ))}
            </div>
            <label className="label" htmlFor="definition-json">
              Definition JSON
            </label>
            <textarea
              id="definition-json"
              className="input mono min-h-72"
              value={definitionText}
              onChange={(event) => setDefinitionText(event.target.value)}
              spellCheck={false}
            />
            <button
              className="btn btn-primary mt-3"
              disabled={publishBusy}
              onClick={() => void publish()}
            >
              {publishBusy ? 'Publishing…' : 'Publish version'}
            </button>
          </Panel>
          {!versions.data?.length ? (
            <EmptyState
              title="No versions"
              description="Publish the selected definition to make this workflow runnable."
            />
          ) : null}
        </div>
      </div>
    </>
  );
}
