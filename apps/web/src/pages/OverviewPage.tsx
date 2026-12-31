import { Link, useParams } from 'react-router';
import { api } from '../api/client';
import { useApiQuery } from '../hooks/useApiQuery';
import { ErrorBanner, PageHeader, Panel, Time } from '../components/Common';
import { StatusBadge } from '../components/StatusBadge';

export function OverviewPage() {
  const { workspaceId = '' } = useParams();
  const workflows = useApiQuery(() => api.workflows(workspaceId), [workspaceId]);
  const runs = useApiQuery(() => api.runs(workspaceId, 8), [workspaceId]);
  const approvals = useApiQuery(() => api.approvals(workspaceId, 'pending', 8), [workspaceId]);

  return (
    <>
      <PageHeader
        title="Execution overview"
        description="Durable workflows, live runs, approvals, and recorded evidence for this workspace."
      />
      <section className="stage mb-5 flex flex-wrap items-center justify-between gap-5 p-6">
        <div>
          <p className="mono accent mb-2 text-xs tracking-widest">GUIDED DEMO</p>
          <h2 className="display text-3xl">What happens if a step fails?</h2>
          <p className="muted mt-2 text-sm">
            Try a retry, an approval or a lost response. No provider key required.
          </p>
        </div>
        <Link className="btn btn-primary" to={`/w/${workspaceId}/playground`}>
          Explore scenarios →
        </Link>
      </section>
      <ErrorBanner error={workflows.error ?? runs.error ?? approvals.error} />
      <div className="grid gap-4 md:grid-cols-3">
        <Link to={`/w/${workspaceId}/workflows`} className="panel p-5 hover:border-[var(--accent)]">
          <div className="muted text-[10px] uppercase tracking-wider">Workflows</div>
          <div className="mono mt-2 text-3xl">{workflows.data?.length ?? '—'}</div>
          <div className="muted mt-2 text-sm">Validated declarative definitions</div>
        </Link>
        <Link to={`/w/${workspaceId}/runs`} className="panel p-5 hover:border-[var(--accent)]">
          <div className="muted text-[10px] uppercase tracking-wider">Recent runs</div>
          <div className="mono mt-2 text-3xl">{runs.data?.length ?? '—'}</div>
          <div className="muted mt-2 text-sm">Latest 8 executions</div>
        </Link>
        <Link to={`/w/${workspaceId}/approvals`} className="panel p-5 hover:border-[var(--accent)]">
          <div className="muted text-[10px] uppercase tracking-wider">Pending approvals</div>
          <div className="mono mt-2 text-3xl">{approvals.data?.length ?? '—'}</div>
          <div className="muted mt-2 text-sm">Up to 8 awaiting review</div>
        </Link>
      </div>
      <div className="mt-5 grid gap-5 lg:grid-cols-2">
        <Panel
          title="Recent runs"
          actions={
            <Link className="btn btn-ghost" to={`/w/${workspaceId}/runs`}>
              View all
            </Link>
          }
        >
          {runs.data?.length ? (
            <table className="table">
              <thead>
                <tr>
                  <th>Run</th>
                  <th>Status</th>
                  <th>Created</th>
                </tr>
              </thead>
              <tbody>
                {runs.data.map((run) => (
                  <tr key={run.id}>
                    <td>
                      <Link className="mono accent" to={`/w/${workspaceId}/runs/${run.id}`}>
                        {run.id.slice(0, 8)}
                      </Link>
                    </td>
                    <td>
                      <StatusBadge status={run.status} />
                    </td>
                    <td>
                      <Time value={run.createdAt} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="muted text-sm">No runs yet.</p>
          )}
        </Panel>
        <Panel
          title="Getting started"
          description="Resumable is code-first. Publish a validated definition, start a run, then inspect the live DAG and flight recorder."
        >
          <ol className="muted flex list-decimal flex-col gap-2 pl-5 text-sm">
            <li>Create a workflow and publish an immutable version.</li>
            <li>Start a run with optional token/cost/call budgets.</li>
            <li>Watch tasks, approvals, retries, and recovery in real time.</li>
            <li>Inspect recorded evidence and create a recorded-output replay.</li>
          </ol>
          <div className="mt-4 flex gap-2">
            <Link className="btn btn-primary" to={`/w/${workspaceId}/workflows`}>
              Open workflows
            </Link>
            <Link className="btn" to={`/w/${workspaceId}/pr-risk`}>
              PR risk demo
            </Link>
          </div>
        </Panel>
      </div>
    </>
  );
}
