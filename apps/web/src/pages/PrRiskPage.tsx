import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { api } from '../api/client';
import { ErrorBanner, PageHeader, Panel } from '../components/Common';
import { PR_RISK_WORKFLOW } from '../lib/examples';

export function PrRiskPage() {
  const { workspaceId = '' } = useParams();
  const navigate = useNavigate();
  const [repository, setRepository] = useState('resumable/demo');
  const [pullNumber, setPullNumber] = useState('42');
  const [error, setError] = useState<Error | undefined>(undefined);
  const [busy, setBusy] = useState(false);

  const createDemo = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const workflow = await api.createWorkflow(
        workspaceId,
        `GitHub PR risk ${new Date().toLocaleString()}`,
        'Deterministic fixture-based pull-request risk analyzer with human approval.',
      );
      await api.createVersion(workspaceId, workflow.id, PR_RISK_WORKFLOW);
      const run = await api.startRun(workspaceId, workflow.id, {
        repository,
        pullNumber: Number(pullNumber),
        useFixture: true,
      });
      navigate(`/w/${workspaceId}/runs/${run.run.id}`);
    } catch (reason) {
      setError(reason instanceof Error ? reason : new Error('Demo workflow could not be started.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader
        title="GitHub PR risk analyzer"
        description="A practical demonstration workflow: authorized PR metadata, bounded diffs, deterministic analysis, and a durable human review pause."
      />
      <ErrorBanner error={error} />
      <div className="grid gap-5 lg:grid-cols-[1.2fr_1fr]">
        <Panel
          title="Deterministic fixture demo"
          description="No GitHub token or paid LLM credential is required. Repository content is treated as untrusted data."
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="pr-repository">
                Repository
              </label>
              <input
                id="pr-repository"
                className="input mono"
                value={repository}
                onChange={(event) => setRepository(event.target.value)}
              />
            </div>
            <div>
              <label className="label" htmlFor="pr-number">
                Pull request
              </label>
              <input
                id="pr-number"
                className="input mono"
                inputMode="numeric"
                value={pullNumber}
                onChange={(event) => setPullNumber(event.target.value)}
              />
            </div>
          </div>
          <button
            className="btn btn-primary mt-4"
            disabled={busy}
            onClick={() => void createDemo()}
          >
            {busy ? 'Starting…' : 'Create and run demo'}
          </button>
          <p className="muted mt-3 text-xs">
            The demo fetches a deterministic fixture with instruction-like repository text and risky
            code. The analyzer reports the injection attempt as untrusted data and produces
            structured findings. It never posts comments, approves, merges, or modifies a
            repository.
          </p>
        </Panel>
        <Panel
          title="Read a real pull request"
          description="Configure a least-privilege credential in the worker environment."
        >
          <ol className="muted flex list-decimal flex-col gap-2 pl-5 text-sm">
            <li>Create a fine-grained GitHub token with Pull requests: Read and Contents: Read.</li>
            <li>
              Set <span className="mono">GITHUB_TOKEN</span> and map the workspace ID to the exact
              repository in <span className="mono">GITHUB_TOKEN_REPOSITORIES</span>.
            </li>
            <li>
              Edit the workflow tool parameters to <span className="mono">fixture: false</span>.
            </li>
            <li>
              Keep private-repository access scoped to selected repositories; 404 may mean
              unauthorized.
            </li>
            <li>
              Review bounded/truncated diffs and the human approval before accepting the final
              assessment.
            </li>
          </ol>
          <div className="panel-2 mt-4 p-3 text-xs">
            Prompt-injection boundary: system prompts declare repository title, body, filenames, and
            diffs untrusted. Model output cannot grant tools or permissions; the workflow cannot
            execute repository content.
          </div>
        </Panel>
      </div>
    </>
  );
}
