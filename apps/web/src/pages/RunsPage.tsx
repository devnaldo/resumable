import { Link, useParams } from 'react-router';
import { api } from '../api/client';
import { useApiQuery } from '../hooks/useApiQuery';
import { EmptyState, ErrorBanner, PageHeader, Panel, Time } from '../components/Common';
import { StatusBadge } from '../components/StatusBadge';

export function RunsPage() {
  const { workspaceId = '' } = useParams();
  const runs = useApiQuery(() => api.runs(workspaceId, 100, 0), [workspaceId]);
  return (
    <>
      <PageHeader
        title="Run history"
        description="Durable runs, statuses, and links to the live DAG, budget ledger, flight recorder, and replay."
      />
      <ErrorBanner error={runs.error} />
      <Panel>
        {runs.data?.length === 0 ? (
          <EmptyState
            title="No runs"
            description="Open a workflow and start a run. The worker will claim durable tasks from PostgreSQL."
            action={
              <Link className="btn" to={`/w/${workspaceId}/workflows`}>
                Open workflows
              </Link>
            }
          />
        ) : runs.data?.length ? (
          <div className="overflow-x-auto">
            <table className="table">
              <thead>
                <tr>
                  <th>Run</th>
                  <th>Status</th>
                  <th>Workflow version</th>
                  <th>Created</th>
                  <th>Finished</th>
                </tr>
              </thead>
              <tbody>
                {runs.data.map((run) => (
                  <tr key={run.id}>
                    <td>
                      <Link className="mono accent" to={`/w/${workspaceId}/runs/${run.id}`}>
                        {run.id}
                      </Link>
                    </td>
                    <td>
                      <StatusBadge status={run.status} />
                    </td>
                    <td className="mono text-xs">v{run.workflowVersion}</td>
                    <td>
                      <Time value={run.createdAt} />
                    </td>
                    <td>
                      <Time value={run.finishedAt} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </Panel>
    </>
  );
}
