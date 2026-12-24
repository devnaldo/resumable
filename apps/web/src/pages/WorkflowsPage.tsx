import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api } from '../api/client';
import { useApiQuery } from '../hooks/useApiQuery';
import { EmptyState, ErrorBanner, PageHeader, Panel, Time } from '../components/Common';

export function WorkflowsPage() {
  const { workspaceId = '' } = useParams();
  const navigate = useNavigate();
  const workflows = useApiQuery(() => api.workflows(workspaceId), [workspaceId]);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<Error | undefined>(undefined);
  const [busy, setBusy] = useState(false);

  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError(undefined);
    try {
      const workflow = await api.createWorkflow(
        workspaceId,
        name.trim(),
        description.trim() || undefined,
      );
      workflows.refresh();
      navigate(`/w/${workspaceId}/workflows/${workflow.id}`);
    } catch (reason) {
      setError(reason instanceof Error ? reason : new Error('Workflow creation failed.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader
        title="Workflow library"
        description="Immutable, validated definitions. Resumable is code-first; paste a declarative definition to publish a version."
      />
      <ErrorBanner error={workflows.error ?? error} />
      <div className="grid gap-5 lg:grid-cols-[1.5fr_1fr]">
        <Panel title="Definitions">
          {workflows.loading ? <p className="muted text-sm">Loading workflows…</p> : null}
          {workflows.data?.length === 0 ? (
            <EmptyState
              title="No workflows"
              description="Create a workflow, then publish its first validated version."
            />
          ) : (
            <div className="grid gap-3">
              {workflows.data?.map((workflow) => (
                <Link
                  key={workflow.id}
                  to={`/w/${workspaceId}/workflows/${workflow.id}`}
                  className="panel-2 block p-4 hover:border-[var(--accent)]"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-semibold">{workflow.name}</div>
                    <span className="badge">v{workflow.latestVersion ?? '—'}</span>
                  </div>
                  <div className="muted mt-1 text-sm">
                    {workflow.description || 'No description'}
                  </div>
                  <div className="faint mt-2 text-xs">
                    {workflow.versionCount} version(s) · updated <Time value={workflow.updatedAt} />
                  </div>
                </Link>
              ))}
            </div>
          )}
        </Panel>
        <Panel
          title="Create workflow"
          description="Metadata only. Publish a validated definition on the workflow page."
        >
          <form className="flex flex-col gap-3" onSubmit={(event) => void create(event)}>
            <div>
              <label className="label" htmlFor="workflow-name">
                Name
              </label>
              <input
                id="workflow-name"
                className="input"
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={100}
                required
              />
            </div>
            <div>
              <label className="label" htmlFor="workflow-description">
                Description
              </label>
              <textarea
                id="workflow-description"
                className="input min-h-20"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                maxLength={2000}
              />
            </div>
            <button className="btn btn-primary" disabled={busy} type="submit">
              {busy ? 'Creating…' : 'Create workflow'}
            </button>
          </form>
        </Panel>
      </div>
    </>
  );
}
